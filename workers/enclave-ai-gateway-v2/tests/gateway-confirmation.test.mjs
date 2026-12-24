import test from "node:test";
import assert from "node:assert/strict";
import worker, { EnclaveConversationStore } from "../worker.js";

function makeStorage() {
  const values = new Map();
  return {
    async get(key) { return values.get(key); },
    async put(key, value) { values.set(key, structuredClone(value)); },
    async delete(key) { values.delete(key); },
    async deleteAll() { values.clear(); },
    async transaction(callback) {
      return callback({
        get: async (key) => values.get(key),
        put: async (key, value) => values.set(key, structuredClone(value)),
        delete: async (key) => values.delete(key),
      });
    },
  };
}

function makeNamespace() {
  const instances = new Map();
  return {
    idFromName(name) { return name; },
    get(id) {
      if (!instances.has(id)) {
        const storage = makeStorage();
        const instance = new EnclaveConversationStore({ storage }, {});
        instances.set(id, instance);
      }
      const instance = instances.get(id);
      return {
        fetch(input, init) {
          const request = input instanceof Request ? input : new Request(input, init);
          return instance.fetch(request);
        },
      };
    },
  };
}

test("authenticated approval consumes a frozen plan and forwards it once to Core", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("identitytoolkit.googleapis.com")) {
      return new Response(JSON.stringify({
        users: [{ localId: "uid-1", email: "test@example.com", emailVerified: true }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes(":runQuery")) {
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("Unexpected external fetch: " + url);
  };

  try {
    const conversations = makeNamespace();
    const permissions = conversations.get(conversations.idFromName("uid-1:permissions"));
    const permissionGrant = await permissions.fetch("https://permissions.internal/permissions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permission: "messages.send", consent: true }),
    });
    assert.equal(permissionGrant.status, 200);

    const conversation = conversations.get(
      conversations.idFromName("conversation:uid-1:conv-1"),
    );
    const confirmationId = "123e4567-e89b-42d3-a456-426614174000";
    const frozenSteps = [{
      tool: "send_message",
      arguments: {
        recipient_name: "Luca Rossi",
        recipient_uid: "uid-luca",
        message: "Arrivo.",
      },
      reason: "Inviare il messaggio richiesto.",
    }];
    const created = await conversation.fetch("https://conversation.internal/confirmations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        confirmation_id: confirmationId,
        steps: frozenSteps,
        content: "Invia un messaggio a Luca Rossi.",
        mode: "future",
        expires_at: Date.now() + 60_000,
      }),
    });
    assert.equal(created.status, 201);

    const coreCalls = [];
    const env = {
      FIREBASE_API_KEY: "test-api-key",
      FIREBASE_PROJECT_ID: "enclave-v2",
      GATEWAY_SHARED_SECRET: "test-shared-secret",
      ALLOWED_ORIGINS: "https://greg-moiola.github.io",
      ENCLAVE_AI_CONVERSATIONS: conversations,
      ENCLAVE_AI_LIMITER: { async limit() { return { success: true }; } },
      ENCLAVE_AI_ENGINE: {
        async fetch(url, init) {
          coreCalls.push({ url, init, body: JSON.parse(init.body) });
          return new Response(JSON.stringify({
            status: "plan_ready",
            answer: "Piano approvato. In attesa degli adattatori di esecuzione.",
            plan: { kind: "action_plan", steps: frozenSteps },
            actions: [],
            engine: { tools_executed: 0 },
          }), { status: 200, headers: { "content-type": "application/json" } });
        },
      },
    };
    const makeApprovalRequest = () => new Request("https://gateway.test/v1/confirmations/approve", {
      method: "POST",
      headers: {
        origin: "https://greg-moiola.github.io",
        authorization: "Bearer firebase-test-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        confirmation_id: confirmationId,
        conversation_id: "conv-1",
        approved: true,
      }),
    });

    const response = await worker.fetch(makeApprovalRequest(), env);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.status, "plan_ready");
    assert.equal(coreCalls.length, 1);
    assert.equal(coreCalls[0].body.content, "Invia un messaggio a Luca Rossi.");
    assert.equal(coreCalls[0].body.mode, "future");
    assert.deepEqual(coreCalls[0].body.approved_plan, frozenSteps);
    assert.deepEqual(coreCalls[0].body.confirmed_step_ids, ["0"]);
    assert.deepEqual(coreCalls[0].body.granted_permissions, ["messages.send"]);
    assert.equal(coreCalls[0].init.headers["x-enclave-gateway-secret"], "test-shared-secret");

    const replay = await worker.fetch(makeApprovalRequest(), env);
    assert.equal(replay.status, 409);
    assert.equal(coreCalls.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
