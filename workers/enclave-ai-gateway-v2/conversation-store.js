const MAX_MESSAGES = 8;
const MAX_MESSAGE_CHARS = 8_000;
const MAX_TOTAL_CHARS = 16_000;
const MAX_REQUEST_IDS = 64;
const HISTORY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PERMISSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ALLOWED_PERMISSIONS = new Set([
  "users.read", "chats.open", "messages.draft",
  "messages.send", "reminders.write", "calendar.write", "conversations.delete",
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

    // Confirmation records are private to this per-user/per-conversation Durable Object.
    // The Gateway is the only caller: the browser never supplies a tool plan or step arguments.
    if (url.pathname === "/confirmations" && request.method === "POST") {
      let payload;
      try { payload = await request.json(); }
      catch { return json({ error: { code: "INVALID_JSON" } }, 400); }
      if (!payload || typeof payload.confirmation_id !== "string" ||
          !/^[a-f0-9-]{36}$/i.test(payload.confirmation_id) ||
          !Array.isArray(payload.steps) || payload.steps.length < 1 || payload.steps.length > 8 ||
          typeof payload.content !== "string" || !payload.content.trim() || payload.content.length > 8_000 ||
          !["normal", "future"].includes(payload.mode) ||
          typeof payload.expires_at !== "number" || payload.expires_at <= Date.now() ||
          payload.expires_at > Date.now() + 10 * 60 * 1000 ||
          Object.keys(payload).some((key) => !["confirmation_id", "steps", "content", "mode", "expires_at"].includes(key))) {
        return json({ error: { code: "INVALID_CONFIRMATION_RECORD" } }, 400);
      }
      const allowedTools = new Set(["search_users", "open_chat", "prepare_message", "send_message", "create_reminder", "create_calendar_event", "delete_conversation"]);
      const validSteps = JSON.stringify(payload.steps).length <= 16_000 && payload.steps.every((step) =>
        step && typeof step === "object" && allowedTools.has(step.tool) &&
        step.arguments && typeof step.arguments === "object" && !Array.isArray(step.arguments) &&
        Object.keys(step.arguments).length <= 8 &&
        Object.values(step.arguments).every((value) => typeof value === "string" && value.length <= 4_000) &&
        typeof step.reason === "string" && step.reason.length <= 500 &&
        Object.keys(step).every((key) => ["tool", "arguments", "reason"].includes(key))
      );
      if (!validSteps) return json({ error: { code: "INVALID_CONFIRMATION_PLAN" } }, 400);
      const key = "confirmation:" + payload.confirmation_id;
      const existing = await this.state.storage.get(key);
      if (existing) return json({ error: { code: "CONFIRMATION_ID_ALREADY_EXISTS" } }, 409);
      await this.state.storage.put(key, {
        steps: payload.steps,
        content: payload.content.trim(),
        mode: payload.mode,
        expires_at: payload.expires_at,
        status: "pending",
        created_at: Date.now(),
      });
      return json({ ok: true, confirmation_id: payload.confirmation_id, status: "pending" }, 201);
    }

    if (url.pathname === "/confirmations/approve" && request.method === "POST") {
      let payload;
      try { payload = await request.json(); }
      catch { return json({ error: { code: "INVALID_JSON" } }, 400); }
      if (!payload || typeof payload.confirmation_id !== "string" ||
          !/^[a-f0-9-]{36}$/i.test(payload.confirmation_id) || payload.approved !== true ||
          Object.keys(payload).some((key) => !["confirmation_id", "approved"].includes(key))) {
        return json({ error: { code: "EXPLICIT_CONFIRMATION_REQUIRED" } }, 400);
      }
      const key = "confirmation:" + payload.confirmation_id;
      const result = await this.state.storage.transaction(async (txn) => {
        const record = await txn.get(key);
        if (!record || record.expires_at <= Date.now()) {
          if (record) await txn.delete(key);
          return "not_found";
        }
        if (record.status !== "pending") return record.status;
        await txn.put(key, { ...record, status: "approved", approved_at: Date.now() });
        return "approved";
      });
      if (result === "not_found") return json({ error: { code: "CONFIRMATION_NOT_FOUND_OR_EXPIRED" } }, 404);
      if (result !== "approved") return json({ error: { code: "CONFIRMATION_NOT_PENDING" } }, 409);
      return json({ ok: true, status: "approved" });
    }

    if (url.pathname === "/confirmations/cancel" && request.method === "POST") {
      let payload;
      try { payload = await request.json(); }
      catch { return json({ error: { code: "INVALID_JSON" } }, 400); }
      if (!payload || typeof payload.confirmation_id !== "string" ||
          !/^[a-f0-9-]{36}$/i.test(payload.confirmation_id) ||
          Object.keys(payload).some((key) => key !== "confirmation_id")) {
        return json({ error: { code: "INVALID_CONFIRMATION_ID" } }, 400);
      }
      const key = "confirmation:" + payload.confirmation_id;
      const result = await this.state.storage.transaction(async (txn) => {
        const record = await txn.get(key);
        if (!record || record.expires_at <= Date.now()) {
          if (record) await txn.delete(key);
          return "not_found";
        }
        if (record.status === "cancelled") return "cancelled";
        if (record.status !== "pending") return "not_pending";
        await txn.put(key, { ...record, status: "cancelled", cancelled_at: Date.now() });
        return "cancelled";
      });
      if (result === "not_found") return json({ error: { code: "CONFIRMATION_NOT_FOUND_OR_EXPIRED" } }, 404);
      if (result === "not_pending") return json({ error: { code: "CONFIRMATION_NOT_PENDING" } }, 409);
      return json({ ok: true, status: "cancelled" });
    }

    if (url.pathname === "/confirmations/consume" && request.method === "POST") {
      let payload;
      try { payload = await request.json(); }
      catch { return json({ error: { code: "INVALID_JSON" } }, 400); }
      if (!payload || typeof payload.confirmation_id !== "string" ||
          !/^[a-f0-9-]{36}$/i.test(payload.confirmation_id) ||
          Object.keys(payload).some((key) => key !== "confirmation_id")) {
        return json({ error: { code: "INVALID_CONFIRMATION_ID" } }, 400);
      }
      const key = "confirmation:" + payload.confirmation_id;
      const result = await this.state.storage.transaction(async (txn) => {
        const record = await txn.get(key);
        if (!record || record.expires_at <= Date.now()) {
          if (record) await txn.delete(key);
          return { status: "not_found" };
        }
        if (record.status !== "approved") return { status: record.status === "consumed" ? "already_consumed" : record.status };
        await txn.put(key, { ...record, status: "consumed", consumed_at: Date.now() });
        return { status: "consumed", steps: record.steps, content: record.content, mode: record.mode };
      });
      if (result.status === "not_found") return json({ error: { code: "CONFIRMATION_NOT_FOUND_OR_EXPIRED" } }, 404);
      if (result.status !== "consumed") return json({ error: { code: "CONFIRMATION_NOT_APPROVED" } }, 409);
      return json({ ok: true, steps: result.steps, content: result.content, mode: result.mode });
    }

    // One-time client action tickets. The Gateway is the only issuer; the browser
    // can claim by opaque ID but cannot supply or alter the stored action.
    if (url.pathname === "/actions" && request.method === "POST") {
      let payload;
      try { payload = await request.json(); }
      catch { return json({ error: { code: "INVALID_JSON" } }, 400); }
      const allowedClientTools = new Set(["open_chat", "prepare_message", "send_message", "create_reminder", "create_calendar_event"]);
      if (!payload || typeof payload.ticket_id !== "string" ||
          !/^[a-f0-9-]{36}$/i.test(payload.ticket_id) ||
          !allowedClientTools.has(payload.tool) ||
          typeof payload.conversation_id !== "string" || !payload.conversation_id.trim() ||
          payload.conversation_id.length > 128 ||
          typeof payload.request_id !== "string" || !payload.request_id.trim() ||
          payload.request_id.length > 128 ||
          !Number.isInteger(payload.step_index) || payload.step_index < 0 || payload.step_index > 7 ||
          typeof payload.idempotency_key !== "string" || payload.idempotency_key.length < 16 || payload.idempotency_key.length > 128 ||
          typeof payload.expires_at !== "number" || payload.expires_at <= Date.now() ||
          payload.expires_at > Date.now() + 5 * 60 * 1000 ||
          !payload.arguments || typeof payload.arguments !== "object" || Array.isArray(payload.arguments) ||
          Object.keys(payload.arguments).length > 6 ||
          Object.values(payload.arguments).some((value) => typeof value !== "string" || value.length > 4_000) ||
          (["open_chat", "prepare_message", "send_message"].includes(payload.tool) &&
            (typeof payload.arguments.recipient_uid !== "string" || !payload.arguments.recipient_uid ||
             typeof payload.arguments.recipient_name !== "string" || !payload.arguments.recipient_name.trim())) ||
          (["prepare_message", "send_message"].includes(payload.tool) &&
            (typeof payload.arguments.message !== "string" || !payload.arguments.message.trim())) ||
          (payload.tool === "create_reminder" &&
            (typeof payload.arguments.title !== "string" || !payload.arguments.title.trim() ||
             typeof payload.arguments.when !== "string" || !payload.arguments.when.trim())) ||
          (payload.tool === "create_calendar_event" &&
            (typeof payload.arguments.title !== "string" || !payload.arguments.title.trim() ||
             typeof payload.arguments.start_at !== "string" || !payload.arguments.start_at.trim())) ||
          Object.keys(payload).some((key) => !["ticket_id", "tool", "conversation_id", "request_id", "step_index", "idempotency_key", "expires_at", "arguments"].includes(key))) {
        return json({ error: { code: "INVALID_ACTION_TICKET" } }, 400);
      }
      const key = "action:" + payload.ticket_id;
      if (await this.state.storage.get(key)) return json({ error: { code: "ACTION_TICKET_ALREADY_EXISTS" } }, 409);
      await this.state.storage.put(key, {
        tool: payload.tool,
        conversation_id: payload.conversation_id,
        request_id: payload.request_id,
        step_index: payload.step_index,
        idempotency_key: payload.idempotency_key,
        arguments: payload.arguments,
        expires_at: payload.expires_at,
        status: "issued",
        created_at: Date.now(),
      });
      return json({ ok: true, ticket_id: payload.ticket_id, status: "issued" }, 201);
    }

    if (url.pathname === "/actions/claim" && request.method === "POST") {
      let payload;
      try { payload = await request.json(); }
      catch { return json({ error: { code: "INVALID_JSON" } }, 400); }
      if (!payload || typeof payload.ticket_id !== "string" ||
          !/^[a-f0-9-]{36}$/i.test(payload.ticket_id) ||
          Object.keys(payload).some((key) => key !== "ticket_id")) {
        return json({ error: { code: "INVALID_ACTION_TICKET_ID" } }, 400);
      }
      const key = "action:" + payload.ticket_id;
      const claimed = await this.state.storage.transaction(async (txn) => {
        const record = await txn.get(key);
        if (!record || record.expires_at <= Date.now()) {
          if (record) await txn.delete(key);
          return null;
        }
        if (record.status !== "issued") return false;
        await txn.put(key, { ...record, status: "claimed", claimed_at: Date.now() });
        return record;
      });
      if (claimed === null) return json({ error: { code: "ACTION_TICKET_NOT_FOUND_OR_EXPIRED" } }, 404);
      if (claimed === false) return json({ error: { code: "ACTION_TICKET_NOT_CLAIMABLE" } }, 409);
      return json({
        ok: true,
        ticket_id: payload.ticket_id,
        tool: claimed.tool,
        conversation_id: claimed.conversation_id,
        request_id: claimed.request_id,
        step_index: claimed.step_index,
        idempotency_key: claimed.idempotency_key,
        arguments: claimed.arguments,
      });
    }

    if (url.pathname === "/actions/report" && request.method === "POST") {
      let payload;
      try { payload = await request.json(); }
      catch { return json({ error: { code: "INVALID_JSON" } }, 400); }
      if (!payload || typeof payload.ticket_id !== "string" ||
          !/^[a-f0-9-]{36}$/i.test(payload.ticket_id) ||
          !["succeeded", "failed", "uncertain"].includes(payload.outcome) ||
          typeof payload.verified !== "boolean" ||
          (payload.outcome === "succeeded" && (payload.verified !== true ||
            typeof payload.verification_ref !== "string" || !payload.verification_ref.trim())) ||
          (payload.verification_ref !== undefined &&
            (typeof payload.verification_ref !== "string" || payload.verification_ref.length > 256)) ||
          Object.keys(payload).some((key) => !["ticket_id", "outcome", "verified", "verification_ref"].includes(key))) {
        return json({ error: { code: "INVALID_ACTION_REPORT" } }, 400);
      }
      const key = "action:" + payload.ticket_id;
      const reported = await this.state.storage.transaction(async (txn) => {
        const record = await txn.get(key);
        if (!record || record.expires_at <= Date.now()) {
          if (record) await txn.delete(key);
          return "not_found";
        }
        if (record.status !== "claimed") return "not_claimed";
        const status = payload.outcome === "succeeded" && payload.verified
          ? "completed" : payload.outcome;
        await txn.put(key, {
          ...record,
          status,
          reported_at: Date.now(),
          verification_ref: payload.verification_ref || null,
        });
        return status;
      });
      if (reported === "not_found") return json({ error: { code: "ACTION_TICKET_NOT_FOUND_OR_EXPIRED" } }, 404);
      if (reported === "not_claimed") return json({ error: { code: "ACTION_TICKET_NOT_REPORTABLE" } }, 409);
      return json({ ok: true, status: reported });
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
