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
    assert.equal(result.client_execution.status, "tickets_issued");
    assert.equal(result.client_actions.length, 1);
    assert.equal(result.client_actions[0].tool, "send_message");
    assert.equal(coreCalls.length, 1);
    assert.equal(coreCalls[0].body.content, "Invia un messaggio a Luca Rossi.");
    assert.equal(coreCalls[0].body.mode, "future");
    assert.deepEqual(coreCalls[0].body.approved_plan, frozenSteps);
    assert.deepEqual(coreCalls[0].body.confirmed_step_ids, ["0"]);
    assert.deepEqual(coreCalls[0].body.granted_permissions, ["messages.send"]);
    assert.equal(coreCalls[0].init.headers["x-enclave-gateway-secret"], "test-shared-secret");

    const claim = await worker.fetch(new Request("https://gateway.test/v1/actions/claim", {
      method: "POST",
      headers: { origin: "https://greg-moiola.github.io", authorization: "Bearer firebase-test-token", "content-type": "application/json" },
      body: JSON.stringify({ ticket_id: result.client_actions[0].ticket_id, conversation_id: "conv-1" }),
    }), env);
    assert.equal(claim.status, 200);
    const claimedTicket = await claim.json();
    assert.equal(claimedTicket.tool, "send_message");
    assert.equal(claimedTicket.arguments.message, "Arrivo.");
    assert.equal(claimedTicket.arguments.recipient_uid, "uid-luca");
    assert.ok(claimedTicket.idempotency_key);

    const replay = await worker.fetch(makeApprovalRequest(), env);
    assert.equal(replay.status, 409);
    assert.equal(coreCalls.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});







test("authenticated cancellation permanently blocks a pending confirmation", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    if (String(input).includes("identitytoolkit.googleapis.com")) {
      return new Response(JSON.stringify({ users: [{ localId: "uid-cancel", email: "test@example.com", emailVerified: true }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("Unexpected external fetch: " + input);
  };
  try {
    const conversations = makeNamespace();
    const conversation = conversations.get(conversations.idFromName("conversation:uid-cancel:conv-cancel"));
    const confirmationId = "523e4567-e89b-42d3-a456-426614174000";
    const created = await conversation.fetch("https://conversation.internal/confirmations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        confirmation_id: confirmationId,
        steps: [{ tool: "send_message", arguments: { recipient_name: "Luca", recipient_uid: "uid-luca", message: "Ciao." }, reason: "Inviare il messaggio." }],
        content: "Invia Ciao a Luca.",
        mode: "normal",
        expires_at: Date.now() + 60_000
      })
    });
    assert.equal(created.status, 201);
    const env = {
      FIREBASE_API_KEY: "test-api-key",
      ALLOWED_ORIGINS: "https://greg-moiola.github.io",
      ENCLAVE_AI_CONVERSATIONS: conversations,
      ENCLAVE_AI_LIMITER: { async limit() { return { success: true }; } }
    };
    const response = await worker.fetch(new Request("https://gateway.test/v1/confirmations/cancel", {
      method: "POST",
      headers: { origin: "https://greg-moiola.github.io", authorization: "Bearer firebase-test-token", "content-type": "application/json" },
      body: JSON.stringify({ confirmation_id: confirmationId, conversation_id: "conv-cancel" })
    }), env);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, "cancelled");
    const approval = await conversation.fetch("https://conversation.internal/confirmations/approve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmation_id: confirmationId, approved: true })
    });
    assert.equal(approval.status, 409);
  } finally { globalThis.fetch = originalFetch; }
});

test("plan_ready issues a one-time ticket for a calendar event", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("identitytoolkit.googleapis.com")) return new Response(JSON.stringify({ users: [{ localId: "uid-calendar", email: "test@example.com", emailVerified: true }] }), { status: 200, headers: { "content-type": "application/json" } });
    if (url.includes(":runQuery")) return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    throw new Error("Unexpected external fetch: " + url);
  };
  try {
    const conversations = makeNamespace();
    const event = {
      title: "Visita",
      start_at: "2026-12-26T11:00:00+01:00",
      end_at: "2026-12-26T12:00:00+01:00",
      details: "Controllo",
      location: "Verona"
    };
    const steps = [{ tool: "create_calendar_event", arguments: event, reason: "Aggiungere l'evento richiesto." }];
    const env = {
      FIREBASE_API_KEY: "test-api-key", FIREBASE_PROJECT_ID: "enclave-v2", GATEWAY_SHARED_SECRET: "test-shared-secret",
      ALLOWED_ORIGINS: "https://greg-moiola.github.io", ENCLAVE_AI_CONVERSATIONS: conversations,
      ENCLAVE_AI_LIMITER: { async limit() { return { success: true }; } },
      ENCLAVE_AI_ENGINE: { async fetch() { return new Response(JSON.stringify({ status: "plan_ready", answer: "Evento pronto.", plan: { kind: "action_plan", steps }, actions: [], engine: { tools_executed: 0 } }), { status: 200, headers: { "content-type": "application/json" } }); } },
    };
    const headers = { origin: "https://greg-moiola.github.io", authorization: "Bearer firebase-test-token", "content-type": "application/json" };
    const response = await worker.fetch(new Request("https://gateway.test/v1/chat", {
      method: "POST", headers,
      body: JSON.stringify({ content: "Aggiungi una visita domani alle 11", conversation_id: "conv-calendar", mode: "normal" })
    }), env);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.client_execution.status, "tickets_issued");
    assert.equal(result.client_actions[0].tool, "create_calendar_event");
    const claim = await worker.fetch(new Request("https://gateway.test/v1/actions/claim", {
      method: "POST", headers,
      body: JSON.stringify({ ticket_id: result.client_actions[0].ticket_id, conversation_id: "conv-calendar" })
    }), env);
    assert.equal(claim.status, 200);
    const ticket = await claim.json();
    assert.deepEqual(ticket.arguments, event);
    assert.ok(ticket.idempotency_key);
  } finally { globalThis.fetch = originalFetch; }
});

test("plan_ready issues a one-time ticket for a scheduled reminder", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("identitytoolkit.googleapis.com")) return new Response(JSON.stringify({ users: [{ localId: "uid-reminder", email: "test@example.com", emailVerified: true }] }), { status: 200, headers: { "content-type": "application/json" } });
    if (url.includes(":runQuery")) return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    throw new Error("Unexpected external fetch: " + url);
  };
  try {
    const conversations = makeNamespace();
    const when = "2026-12-26T09:00:00+01:00";
    const steps = [{
      tool: "create_reminder",
      arguments: { title: "Chiama mamma", when, details: "Dopo pranzo" },
      reason: "Creare il promemoria richiesto."
    }];
    const env = {
      FIREBASE_API_KEY: "test-api-key", FIREBASE_PROJECT_ID: "enclave-v2", GATEWAY_SHARED_SECRET: "test-shared-secret",
      ALLOWED_ORIGINS: "https://greg-moiola.github.io", ENCLAVE_AI_CONVERSATIONS: conversations,
      ENCLAVE_AI_LIMITER: { async limit() { return { success: true }; } },
      ENCLAVE_AI_ENGINE: { async fetch() { return new Response(JSON.stringify({ status: "plan_ready", answer: "Promemoria pronto.", plan: { kind: "action_plan", steps }, actions: [], engine: { tools_executed: 0 } }), { status: 200, headers: { "content-type": "application/json" } }); } },
    };
    const headers = { origin: "https://greg-moiola.github.io", authorization: "Bearer firebase-test-token", "content-type": "application/json" };
    const response = await worker.fetch(new Request("https://gateway.test/v1/chat", {
      method: "POST", headers,
      body: JSON.stringify({ content: "Ricordami di chiamare mamma domani alle 9", conversation_id: "conv-reminder", mode: "normal" })
    }), env);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.client_execution.status, "tickets_issued");
    assert.equal(result.client_actions[0].tool, "create_reminder");
    const claim = await worker.fetch(new Request("https://gateway.test/v1/actions/claim", {
      method: "POST", headers,
      body: JSON.stringify({ ticket_id: result.client_actions[0].ticket_id, conversation_id: "conv-reminder" })
    }), env);
    assert.equal(claim.status, 200);
    const ticket = await claim.json();
    assert.deepEqual(ticket.arguments, { title: "Chiama mamma", when, details: "Dopo pranzo" });
    assert.ok(ticket.idempotency_key);
  } finally { globalThis.fetch = originalFetch; }
});

test("plan_ready issues authenticated one-time client tickets for safe UI actions", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("identitytoolkit.googleapis.com")) return new Response(JSON.stringify({ users: [{ localId: "uid-1", email: "test@example.com", emailVerified: true }] }), { status: 200, headers: { "content-type": "application/json" } });
    if (url.includes(":runQuery")) return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    throw new Error("Unexpected external fetch: " + url);
  };
  try {
    const conversations = makeNamespace();
    const steps = [
      { tool: "open_chat", arguments: { recipient_name: "Luca Rossi", recipient_uid: "uid-luca" }, reason: "Aprire la conversazione richiesta." },
      { tool: "prepare_message", arguments: { recipient_name: "Luca Rossi", recipient_uid: "uid-luca", message: "Arrivo tra dieci minuti." }, reason: "Preparare il testo richiesto senza inviarlo." },
    ];
    const env = {
      FIREBASE_API_KEY: "test-api-key", FIREBASE_PROJECT_ID: "enclave-v2", GATEWAY_SHARED_SECRET: "test-shared-secret",
      ALLOWED_ORIGINS: "https://greg-moiola.github.io", ENCLAVE_AI_CONVERSATIONS: conversations,
      ENCLAVE_AI_LIMITER: { async limit() { return { success: true }; } },
      ENCLAVE_AI_ENGINE: { async fetch() { return new Response(JSON.stringify({ status: "plan_ready", answer: "Ho preparato il piano.", plan: { kind: "action_plan", steps }, actions: [], engine: { tools_executed: 0 } }), { status: 200, headers: { "content-type": "application/json" } }); } },
    };
    const headers = { origin: "https://greg-moiola.github.io", authorization: "Bearer firebase-test-token", "content-type": "application/json" };
    const response = await worker.fetch(new Request("https://gateway.test/v1/chat", { method: "POST", headers, body: JSON.stringify({ content: "Apri la chat con Luca e prepara un messaggio", conversation_id: "conv-actions", mode: "future" }) }), env);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.client_execution.status, "tickets_issued");
    assert.equal(result.client_actions.length, 2);
    assert.equal(result.client_actions[0].step_index, 0);
    assert.equal(result.client_actions[1].step_index, 1);

    const claim = async (ticketId, conversationId = "conv-actions") => worker.fetch(new Request("https://gateway.test/v1/actions/claim", { method: "POST", headers, body: JSON.stringify({ ticket_id: ticketId, conversation_id: conversationId }) }), env);
    const first = await claim(result.client_actions[0].ticket_id);
    assert.equal(first.status, 200);
    assert.equal((await first.json()).tool, "open_chat");
    const second = await claim(result.client_actions[1].ticket_id);
    assert.equal(second.status, 200);
    const secondBody = await second.json();
    assert.equal(secondBody.tool, "prepare_message");
    assert.equal(secondBody.arguments.message, "Arrivo tra dieci minuti.");
    assert.equal(secondBody.arguments.recipient_uid, "uid-luca");
    assert.equal((await claim(result.client_actions[1].ticket_id)).status, 409);

    const report = await worker.fetch(new Request("https://gateway.test/v1/actions/report", { method: "POST", headers, body: JSON.stringify({ ticket_id: result.client_actions[1].ticket_id, conversation_id: "conv-actions", outcome: "succeeded", verified: true, verification_ref: "draft:conv-actions" }) }), env);
    assert.equal(report.status, 200);
    assert.equal((await report.json()).status, "completed");
    const replay = await worker.fetch(new Request("https://gateway.test/v1/actions/report", { method: "POST", headers, body: JSON.stringify({ ticket_id: result.client_actions[1].ticket_id, conversation_id: "conv-actions", outcome: "failed", verified: false }) }), env);
    assert.equal(replay.status, 409);
    const wrongConversation = await claim(result.client_actions[0].ticket_id, "other-conversation");
    assert.equal(wrongConversation.status, 404);
  } finally { globalThis.fetch = originalFetch; }
});
