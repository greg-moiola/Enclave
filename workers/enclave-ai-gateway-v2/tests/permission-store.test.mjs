import test from "node:test";
import assert from "node:assert/strict";
import { EnclaveConversationStore } from "../conversation-store.js";

function makeStore(seed = {}) {
  const values = new Map(Object.entries(seed));
  const storage = {
    async get(key) { return values.get(key); },
    async put(key, value) { values.set(key, structuredClone(value)); },
    async deleteAll() { values.clear(); },
    async transaction(callback) { return callback({
      get: async (key) => values.get(key),
      put: async (key, value) => values.set(key, structuredClone(value)),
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
