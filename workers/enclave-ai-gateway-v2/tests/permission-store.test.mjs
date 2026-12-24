import test from "node:test";
import assert from "node:assert/strict";
import { EnclaveConversationStore } from "../conversation-store.js";

function makeStore(seed = {}) {
  const values = new Map(Object.entries(seed));
  const storage = {
    async get(key) { return values.get(key); },
    async put(key, value) { values.set(key, structuredClone(value)); },
    async deleteAll() { values.clear(); },
    async delete(key) { values.delete(key); },
    async transaction(callback) { return callback({
      get: async (key) => values.get(key),
      put: async (key, value) => values.set(key, structuredClone(value)),
      delete: async (key) => values.delete(key),
    }); },
  };
  return { instance: new EnclaveConversationStore({ storage }, {}), values };
}

async function call(instance, method, body, suffix = "") {
  return instance.fetch(new Request("https://unit.test/permissions" + suffix, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
}

test("permission store starts with no grants", async () => {
  const { instance } = makeStore();
  const response = await call(instance, "GET");
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).permissions, {});
});

test("permission grant requires explicit consent and an allowlisted permission", async () => {
  const { instance } = makeStore();
  const denied = await call(instance, "POST", { permission: "users.read", consent: false });
  assert.equal(denied.status, 400);
  const unknown = await call(instance, "POST", { permission: "system.admin", consent: true });
  assert.equal(unknown.status, 400);
});

test("explicit grant is stored with a 30-day expiry and can be revoked", async () => {
  const { instance } = makeStore();
  const granted = await call(instance, "POST", { permission: "users.read", consent: true });
  assert.equal(granted.status, 200);
  const grantBody = await granted.json();
  assert.equal(grantBody.permission, "users.read");
  assert.ok(grantBody.expires_at > Date.now());
  const listed = await call(instance, "GET");
  assert.ok((await listed.json()).permissions["users.read"]);
  const revoked = await call(instance, "DELETE", undefined, "?permission=users.read");
  assert.equal(revoked.status, 200);
  assert.deepEqual((await (await call(instance, "GET")).json()).permissions, {});
});

test("expired and unknown persisted grants are removed on read", async () => {
  const { instance, values } = makeStore({
    permission_grants: {
      "users.read": { granted_at: 1, expires_at: 2 },
      "not.registered": { granted_at: Date.now(), expires_at: Date.now() + 60_000 },
    },
  });
  const response = await call(instance, "GET");
  assert.deepEqual((await response.json()).permissions, {});
  assert.deepEqual(values.get("permission_grants"), {});
});

async function callPath(instance, path, method, body) {
  return instance.fetch(new Request("https://unit.test" + path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
}

const confirmationId = "123e4567-e89b-42d3-a456-426614174000";
const sampleSteps = [{
  tool: "create_reminder",
  arguments: { title: "Test", when: "2026-12-25T10:00:00Z" },
  reason: "Richiesto dall'utente",
}];

test("confirmation record requires a bounded, allowlisted plan", async () => {
  const { instance } = makeStore();
  const invalid = await callPath(instance, "/confirmations", "POST", {
    confirmation_id: confirmationId,
    steps: [{ tool: "system.exec", arguments: {}, reason: "bad" }],
    content: "Invia il messaggio a Luca.",
    mode: "future",
    expires_at: Date.now() + 60_000,
  });
  assert.equal(invalid.status, 400);
  const created = await callPath(instance, "/confirmations", "POST", {
    confirmation_id: confirmationId,
    steps: sampleSteps,
    content: "Invia il messaggio a Luca.",
    mode: "future",
    expires_at: Date.now() + 60_000,
  });
  assert.equal(created.status, 201);
});

test("confirmation must be explicitly approved and can be consumed only once", async () => {
  const { instance } = makeStore();
  const created = await callPath(instance, "/confirmations", "POST", {
    confirmation_id: confirmationId,
    steps: sampleSteps,
    content: "Invia il messaggio a Luca.",
    mode: "future",
    expires_at: Date.now() + 60_000,
  });
  assert.equal(created.status, 201);

  const unapproved = await callPath(instance, "/confirmations/consume", "POST", {
    confirmation_id: confirmationId,
  });
  assert.equal(unapproved.status, 409);

  const approved = await callPath(instance, "/confirmations/approve", "POST", {
    confirmation_id: confirmationId,
    approved: true,
  });
  assert.equal(approved.status, 200);

  const consumed = await callPath(instance, "/confirmations/consume", "POST", {
    confirmation_id: confirmationId,
  });
  assert.equal(consumed.status, 200);
  const consumedBody = await consumed.json();
  assert.deepEqual(consumedBody.steps, sampleSteps);
  assert.equal(consumedBody.content, "Invia il messaggio a Luca.");
  assert.equal(consumedBody.mode, "future");

  const replay = await callPath(instance, "/confirmations/consume", "POST", {
    confirmation_id: confirmationId,
  });
  assert.equal(replay.status, 409);
});

test("confirmation cannot be approved after expiry or with implicit consent", async () => {
  const { instance } = makeStore();
  const expiredId = "123e4567-e89b-42d3-a456-426614174001";
  const created = await callPath(instance, "/confirmations", "POST", {
    confirmation_id: expiredId,
    steps: sampleSteps,
    content: "Invia il messaggio a Luca.",
    mode: "future",
    expires_at: Date.now() + 60_000,
  });
  assert.equal(created.status, 201);
  const implicit = await callPath(instance, "/confirmations/approve", "POST", {
    confirmation_id: expiredId,
    approved: false,
  });
  assert.equal(implicit.status, 400);
  const key = "confirmation:" + expiredId;
  const record = instance.state.storage;
  // Simulate expiry without relying on wall-clock delays.
  await record.put(key, { steps: sampleSteps, expires_at: Date.now() - 1, status: "pending" });
  const approve = await callPath(instance, "/confirmations/approve", "POST", {
    confirmation_id: expiredId,
    approved: true,
  });
  assert.equal(approve.status, 404);
});

const actionTicketId = "223e4567-e89b-42d3-a456-426614174000";
const actionTicket = {
  ticket_id: actionTicketId,
  tool: "prepare_message",
  conversation_id: "conversation-1",
  request_id: "request-1",
  step_index: 0,
  idempotency_key: "idem-key-123456789",
  expires_at: Date.now() + 60_000,
  arguments: { recipient_uid: "trusted-uid-1", recipient_name: "Luca", message: "Ciao" },
};

test("client action ticket stores immutable allowlisted arguments and can be claimed once", async () => {
  const { instance } = makeStore();
  const created = await callPath(instance, "/actions", "POST", actionTicket);
  assert.equal(created.status, 201);
  const invalidTool = await callPath(instance, "/actions", "POST", {
    ...actionTicket, ticket_id: "223e4567-e89b-42d3-a456-426614174001", tool: "system.exec",
  });
  assert.equal(invalidTool.status, 400);

  const claimed = await callPath(instance, "/actions/claim", "POST", {
    ticket_id: actionTicketId, arguments: { message: "override" },
  });
  assert.equal(claimed.status, 400);
  const firstClaim = await callPath(instance, "/actions/claim", "POST", { ticket_id: actionTicketId });
  assert.equal(firstClaim.status, 200);
  const body = await firstClaim.json();
  assert.deepEqual(body.arguments, actionTicket.arguments);
  assert.equal(body.idempotency_key, actionTicket.idempotency_key);

  const replay = await callPath(instance, "/actions/claim", "POST", { ticket_id: actionTicketId });
  assert.equal(replay.status, 409);
});

test("client action ticket requires verified terminal report and rejects replay", async () => {
  const { instance } = makeStore();
  assert.equal((await callPath(instance, "/actions", "POST", actionTicket)).status, 201);
  const beforeClaim = await callPath(instance, "/actions/report", "POST", {
    ticket_id: actionTicketId, outcome: "succeeded", verified: true, verification_ref: "draft:test",
  });
  assert.equal(beforeClaim.status, 409);
  assert.equal((await callPath(instance, "/actions/claim", "POST", { ticket_id: actionTicketId })).status, 200);

  const unverified = await callPath(instance, "/actions/report", "POST", {
    ticket_id: actionTicketId, outcome: "succeeded", verified: false,
  });
  assert.equal(unverified.status, 400);
  const missingEvidence = await callPath(instance, "/actions/report", "POST", {
    ticket_id: actionTicketId, outcome: "succeeded", verified: true,
  });
  assert.equal(missingEvidence.status, 400);
  const reported = await callPath(instance, "/actions/report", "POST", {
    ticket_id: actionTicketId, outcome: "succeeded", verified: true, verification_ref: "chat:conversation-1",
  });
  assert.equal(reported.status, 200);
  assert.equal((await reported.json()).status, "completed");
  const replay = await callPath(instance, "/actions/report", "POST", {
    ticket_id: actionTicketId, outcome: "failed", verified: false,
  });
  assert.equal(replay.status, 409);
});

test("client action tickets expire and reject duplicate IDs", async () => {
  const { instance } = makeStore();
  assert.equal((await callPath(instance, "/actions", "POST", actionTicket)).status, 201);
  assert.equal((await callPath(instance, "/actions", "POST", actionTicket)).status, 409);
  const expiredId = "223e4567-e89b-42d3-a456-426614174001";
  const expired = await callPath(instance, "/actions", "POST", {
    ...actionTicket, ticket_id: expiredId, expires_at: Date.now() - 1,
  });
  assert.equal(expired.status, 400);
});
