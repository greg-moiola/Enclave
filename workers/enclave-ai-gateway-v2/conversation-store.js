const MAX_MESSAGES = 8;
const MAX_MESSAGE_CHARS = 8_000;
const MAX_TOTAL_CHARS = 16_000;
const MAX_REQUEST_IDS = 64;
const HISTORY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PERMISSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ALLOWED_PERMISSIONS = new Set([
  "users.read", "chats.open", "messages.draft",
  "messages.send", "reminders.write", "conversations.delete",
]);

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function validItems(items) {
  return Array.isArray(items) && items.length >= 1 && items.length <= 2 &&
    items.every((item) => item && typeof item === "object" &&
      ["user", "assistant"].includes(item.role) &&
      typeof item.content === "string" && item.content.trim().length > 0 &&
      item.content.length <= MAX_MESSAGE_CHARS &&
      Object.keys(item).every((key) => ["role", "content"].includes(key)));
}

export class EnclaveConversationStore {
  constructor(state, env) { this.state = state; this.env = env; }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/permissions" && request.method === "GET") {
      const now = Date.now();
      const stored = await this.state.storage.get("permission_grants") || {};
      const active = {};
      let changed = false;
      for (const [permission, grant] of Object.entries(stored)) {
        if (!ALLOWED_PERMISSIONS.has(permission) || !grant || typeof grant.expires_at !== "number" || grant.expires_at <= now) {
          changed = true;
          continue;
        }
        active[permission] = { granted_at: grant.granted_at, expires_at: grant.expires_at };
      }
      if (changed) await this.state.storage.put("permission_grants", active);
      return json({ permissions: active });
    }

    if (url.pathname === "/permissions" && request.method === "POST") {
      let payload;
      try { payload = await request.json(); }
      catch { return json({ error: { code: "INVALID_JSON" } }, 400); }
      if (!payload || payload.consent !== true || typeof payload.permission !== "string" ||
          !ALLOWED_PERMISSIONS.has(payload.permission) ||
          Object.keys(payload).some((key) => !["permission", "consent"].includes(key))) {
        return json({ error: { code: "EXPLICIT_PERMISSION_CONSENT_REQUIRED" } }, 400);
      }
      const now = Date.now();
      const grants = await this.state.storage.get("permission_grants") || {};
      grants[payload.permission] = { granted_at: now, expires_at: now + PERMISSION_TTL_MS };
      await this.state.storage.put("permission_grants", grants);
      return json({ ok: true, permission: payload.permission, expires_at: now + PERMISSION_TTL_MS });
    }

    if (url.pathname === "/permissions" && request.method === "DELETE") {
      const permission = url.searchParams.get("permission");
      if (typeof permission !== "string" || !ALLOWED_PERMISSIONS.has(permission)) {
        return json({ error: { code: "INVALID_PERMISSION" } }, 400);
      }
      const grants = await this.state.storage.get("permission_grants") || {};
      delete grants[permission];
      await this.state.storage.put("permission_grants", grants);
      return json({ ok: true, revoked: permission });
    }

    if (request.method === "GET" && url.pathname === "/history") {
      const expiresAt = await this.state.storage.get("expires_at");
      if (typeof expiresAt === "number" && expiresAt <= Date.now()) {
        await this.state.storage.deleteAll();
        return json({ messages: [] });
      }
      const messages = await this.state.storage.get("messages") || [];
      return json({ messages: messages.slice(-MAX_MESSAGES) });
    }
    if (request.method !== "POST" || url.pathname !== "/append") {
      return json({ error: { code: "NOT_FOUND" } }, 404);
    }
    let payload;
    try { payload = await request.json(); }
    catch { return json({ error: { code: "INVALID_JSON" } }, 400); }
    if (!payload || typeof payload.request_id !== "string" ||
        payload.request_id.length > 128 || !validItems(payload.items)) {
      return json({ error: { code: "INVALID_APPEND_REQUEST" } }, 400);
    }

    const result = await this.state.storage.transaction(async (txn) => {
      const recentIds = await txn.get("request_ids") || [];
      if (recentIds.includes(payload.request_id)) return { duplicate: true };
      const previous = await txn.get("messages") || [];
      let next = [...previous, ...payload.items.map((item) => ({
        role: item.role, content: item.content.trim(),
      }))].slice(-MAX_MESSAGES);
      while (next.length > 1 &&
        next.reduce((sum, item) => sum + item.content.length, 0) > MAX_TOTAL_CHARS) {
        next.shift();
      }
      await txn.put("messages", next);
      await txn.put("expires_at", Date.now() + HISTORY_TTL_MS);
      await txn.put("request_ids", [...recentIds, payload.request_id].slice(-MAX_REQUEST_IDS));
      return { duplicate: false };
    });
    return json({ ok: true, duplicate: result.duplicate });
  }
}
