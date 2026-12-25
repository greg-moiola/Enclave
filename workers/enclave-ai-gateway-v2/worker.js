import { EnclaveConversationStore } from "./conversation-store.js";
export { EnclaveConversationStore };

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

function allowedOrigins(env) {
  return new Set(
    String(env.ALLOWED_ORIGINS || "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
}

function corsHeaders(origin, env) {
  if (!origin || !allowedOrigins(env).has(origin)) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "POST, GET, DELETE, OPTIONS",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-max-age": "600",
    "vary": "Origin",
  };
}

async function verifyFirebaseToken(idToken, apiKey) {
  const response = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idToken }),
    },
  );

  if (!response.ok) return null;
  const payload = await response.json();
  const user = payload?.users?.[0];
  if (!user || user.disabled === true || user.emailVerified !== true || !user.localId) {
    return null;
  }
  return {
    uid: user.localId,
    email: typeof user.email === "string" ? user.email : null,
  };
}

async function fetchTrustedDirectoryCandidates(idToken, userUid, projectId) {
  if (!projectId || typeof idToken !== "string" || !idToken) return [];
  const base = "https://firestore.googleapis.com/v1/projects/" + encodeURIComponent(projectId) + "/databases/(default)/documents";
  try {
    const response = await fetch(base + ":runQuery", {
      method: "POST",
      headers: { authorization: "Bearer " + idToken, "content-type": "application/json" },
      body: JSON.stringify({ structuredQuery: {
        from: [{ collectionId: "chats" }],
        where: { fieldFilter: { field: { fieldPath: "participants" }, op: "ARRAY_CONTAINS", value: { stringValue: userUid } } },
        limit: 20
      }})
    });
    if (!response.ok) return [];
    const rows = await response.json();
    if (!Array.isArray(rows)) return [];
    const contactUids = new Set();
    for (const row of rows) {
      const fields = row && row.document && row.document.fields;
      if (!fields || (fields.type && fields.type.stringValue === "group")) continue;
      const participants = fields.participants && fields.participants.arrayValue && fields.participants.arrayValue.values;
      if (!Array.isArray(participants)) continue;
      for (const participant of participants) {
        const uid = participant && participant.stringValue;
        if (typeof uid === "string" && uid && uid !== userUid) contactUids.add(uid);
      }
    }
    const candidates = [];
    for (const uid of [...contactUids].slice(0, 20)) {
      try {
        const profileResponse = await fetch(base + "/publicUsers/" + encodeURIComponent(uid), { headers: { authorization: "Bearer " + idToken } });
        if (!profileResponse.ok) continue;
        const profile = await profileResponse.json();
        const fields = profile && profile.fields || {};
        const nickname = fields.nickname && fields.nickname.stringValue;
        if (typeof nickname !== "string" || !nickname.trim()) continue;
        candidates.push({ uid, nickname: nickname.trim().slice(0, 120), enclave_id: fields.enclaveId && typeof fields.enclaveId.stringValue === "string" ? fields.enclaveId.stringValue.slice(0, 32) : "" });
      } catch { /* A single unreadable profile must not block the agent. */ }
    }
    return candidates;
  } catch { return []; }
}

async function handlePermissionRoute(request, env, cors) {
  if (!env.FIREBASE_API_KEY || !env.ENCLAVE_AI_CONVERSATIONS || !env.ENCLAVE_AI_LIMITER) {
    return json({ error: { code: "PERMISSION_STORE_NOT_CONFIGURED" } }, 503, cors);
  }
  const token = bearerToken(request);
  if (!token || token.length > 8_192) return json({ error: { code: "AUTH_REQUIRED" } }, 401, cors);

  let identity;
  try { identity = await verifyFirebaseToken(token, env.FIREBASE_API_KEY); }
  catch { identity = null; }
  if (!identity) return json({ error: { code: "FIREBASE_TOKEN_REJECTED" } }, 401, cors);

  try {
    const limit = await env.ENCLAVE_AI_LIMITER.limit({ key: `uid:${identity.uid}` });
    if (!limit.success) return json({ error: { code: "RATE_LIMITED" } }, 429, cors);
  } catch {
    return json({ error: { code: "RATE_LIMITER_UNAVAILABLE" } }, 503, cors);
  }

  const objectId = env.ENCLAVE_AI_CONVERSATIONS.idFromName(`permissions:${identity.uid}`);
  const stub = env.ENCLAVE_AI_CONVERSATIONS.get(objectId);
  let body;
  if (request.method === "POST") {
    let raw;
    try { raw = await readBoundedBody(request, 2_048); }
    catch { return json({ error: { code: "INVALID_BODY" } }, 400, cors); }
    try { body = JSON.parse(raw); }
    catch { return json({ error: { code: "INVALID_JSON" } }, 400, cors); }
  }

  const target = new URL(request.url);
  const internalUrl = new URL("https://permissions.internal/permissions");
  if (request.method === "DELETE") {
    const permission = target.searchParams.get("permission");
    if (permission) internalUrl.searchParams.set("permission", permission);
  }

  try {
    const response = await stub.fetch(internalUrl.toString(), {
      method: request.method,
      headers: request.method === "POST" ? { "content-type": "application/json" } : {},
      body: request.method === "POST" ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let result;
    try { result = JSON.parse(text); }
    catch { return json({ error: { code: "PERMISSION_STORE_INVALID_RESPONSE" } }, 502, cors); }
    return json(result, response.status, cors);
  } catch {
    return json({ error: { code: "PERMISSION_STORE_UNAVAILABLE" } }, 503, cors);
  }
}

async function handleConfirmationApproval(request, env, cors) {
  if (!env.FIREBASE_API_KEY || !env.GATEWAY_SHARED_SECRET || !env.ENCLAVE_AI_ENGINE ||
      !env.ENCLAVE_AI_CONVERSATIONS || !env.ENCLAVE_AI_LIMITER) {
    return json({ error: { code: "CONFIRMATION_SERVICE_NOT_CONFIGURED" } }, 503, cors);
  }
  const token = bearerToken(request);
  if (!token || token.length > 8_192) return json({ error: { code: "AUTH_REQUIRED" } }, 401, cors);

  let body;
  try { body = JSON.parse(await readBoundedBody(request, 2_048)); }
  catch { return json({ error: { code: "INVALID_CONFIRMATION_REQUEST" } }, 400, cors); }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      typeof body.confirmation_id !== "string" || !/^[a-f0-9-]{36}$/i.test(body.confirmation_id) ||
      typeof body.conversation_id !== "string" || !body.conversation_id.trim() ||
      body.conversation_id.length > 128 || body.approved !== true ||
      Object.keys(body).some((key) => !["confirmation_id", "conversation_id", "approved"].includes(key))) {
    return json({ error: { code: "EXPLICIT_CONFIRMATION_REQUIRED" } }, 400, cors);
  }

  let identity;
  try { identity = await verifyFirebaseToken(token, env.FIREBASE_API_KEY); }
  catch { identity = null; }
  if (!identity) return json({ error: { code: "FIREBASE_TOKEN_REJECTED" } }, 401, cors);
  try {
    const limit = await env.ENCLAVE_AI_LIMITER.limit({ key: `uid:${identity.uid}` });
    if (!limit.success) return json({ error: { code: "RATE_LIMITED" } }, 429, cors);
  } catch {
    return json({ error: { code: "RATE_LIMITER_UNAVAILABLE" } }, 503, cors);
  }

  const objectId = env.ENCLAVE_AI_CONVERSATIONS.idFromName(
    `conversation:${identity.uid}:${body.conversation_id}`,
  );
  const conversationStub = env.ENCLAVE_AI_CONVERSATIONS.get(objectId);
  let consumed;
  try {
    const approved = await conversationStub.fetch("https://conversation.internal/confirmations/approve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmation_id: body.confirmation_id, approved: true }),
    });
    if (!approved.ok) {
      const detail = await approved.json().catch(() => ({}));
      return json(detail, approved.status, cors);
    }
    const response = await conversationStub.fetch("https://conversation.internal/confirmations/consume", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmation_id: body.confirmation_id }),
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      return json(detail, response.status, cors);
    }
    consumed = await response.json();
  } catch {
    return json({ error: { code: "CONFIRMATION_STORE_UNAVAILABLE" } }, 503, cors);
  }
  if (!consumed || !Array.isArray(consumed.steps) || typeof consumed.content !== "string") {
    return json({ error: { code: "CONFIRMATION_RECORD_INVALID" } }, 502, cors);
  }

  const permissionId = env.ENCLAVE_AI_CONVERSATIONS.idFromName(`${identity.uid}:permissions`);
  const permissionStub = env.ENCLAVE_AI_CONVERSATIONS.get(permissionId);
  let grantedPermissions = [];
  try {
    const response = await permissionStub.fetch("https://permissions.internal/permissions");
    if (!response.ok) throw new Error("PERMISSION_READ_FAILED");
    const data = await response.json();
    if (!data.permissions || typeof data.permissions !== "object") throw new Error("PERMISSION_DATA_INVALID");
    grantedPermissions = Object.keys(data.permissions);
  } catch {
    return json({ error: { code: "PERMISSION_STORE_UNAVAILABLE" } }, 503, cors);
  }

  const historyResponse = await conversationStub.fetch("https://conversation.internal/history");
  if (!historyResponse.ok) return json({ error: { code: "CONVERSATION_STORAGE_UNAVAILABLE" } }, 503, cors);
  const history = await historyResponse.json();
  if (!Array.isArray(history.messages)) return json({ error: { code: "CONVERSATION_HISTORY_INVALID" } }, 502, cors);

  const corePayload = {
    request_id: crypto.randomUUID(),
    conversation_id: body.conversation_id,
    user_id: identity.uid,
    input_type: "text",
    content: consumed.content,
    mode: consumed.mode,
    context: history.messages,
    granted_permissions: grantedPermissions,
    confirmed_step_ids: consumed.steps.map((_, index) => String(index)),
    approved_plan: consumed.steps,
    directory_candidates: await fetchTrustedDirectoryCandidates(token, identity.uid, env.FIREBASE_PROJECT_ID),
  };

  let coreResponse;
  try {
    coreResponse = await env.ENCLAVE_AI_ENGINE.fetch(
      "https://enclave-ai-engine.internal/internal/v1/agent",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-enclave-gateway-secret": env.GATEWAY_SHARED_SECRET,
        },
        body: JSON.stringify(corePayload),
      },
    );
  } catch {
    return json({ error: { code: "AGENT_ENGINE_UNAVAILABLE" } }, 502, cors);
  }
  let result;
  try { result = await coreResponse.json(); }
  catch { return json({ error: { code: "INVALID_ENGINE_RESPONSE" } }, 502, cors); }
  if (!coreResponse.ok) return json(result, coreResponse.status, cors);

  if (coreResponse.ok && result.status === "plan_ready") {
    try { await issueClientActionTickets(conversationStub, corePayload.conversation_id, corePayload.request_id, result); }
    catch { return json({ error: { code: "CLIENT_ACTION_TICKET_STORE_UNAVAILABLE" } }, 503, cors); }
  }

  try {
    await conversationStub.fetch("https://conversation.internal/append", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        request_id: corePayload.request_id,
        items: [{ role: "assistant", content: typeof result.answer === "string" ? result.answer : "Conferma ricevuta." }],
      }),
    });
  } catch { /* The consumed confirmation remains one-time even if history append fails. */ }

  return json(result, coreResponse.status, cors);
}

async function handleConfirmationCancellation(request, env, cors) {
  if (!env.FIREBASE_API_KEY || !env.ENCLAVE_AI_CONVERSATIONS || !env.ENCLAVE_AI_LIMITER) {
    return json({ error: { code: "CONFIRMATION_SERVICE_NOT_CONFIGURED" } }, 503, cors);
  }
  const token = bearerToken(request);
  if (!token || token.length > 8_192) return json({ error: { code: "AUTH_REQUIRED" } }, 401, cors);
  let body;
  try { body = JSON.parse(await readBoundedBody(request, 2_048)); }
  catch { return json({ error: { code: "INVALID_CONFIRMATION_REQUEST" } }, 400, cors); }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      typeof body.confirmation_id !== "string" || !/^[a-f0-9-]{36}$/i.test(body.confirmation_id) ||
      typeof body.conversation_id !== "string" || !body.conversation_id.trim() ||
      body.conversation_id.length > 128 ||
      Object.keys(body).some((key) => !["confirmation_id", "conversation_id"].includes(key))) {
    return json({ error: { code: "INVALID_CONFIRMATION_CANCELLATION" } }, 400, cors);
  }
  let identity;
  try { identity = await verifyFirebaseToken(token, env.FIREBASE_API_KEY); }
  catch { identity = null; }
  if (!identity) return json({ error: { code: "FIREBASE_TOKEN_REJECTED" } }, 401, cors);
  try {
    const limit = await env.ENCLAVE_AI_LIMITER.limit({ key: "uid:" + identity.uid });
    if (!limit.success) return json({ error: { code: "RATE_LIMITED" } }, 429, cors);
  } catch {
    return json({ error: { code: "RATE_LIMITER_UNAVAILABLE" } }, 503, cors);
  }
  const objectId = env.ENCLAVE_AI_CONVERSATIONS.idFromName(
    "conversation:" + identity.uid + ":" + body.conversation_id,
  );
  const stub = env.ENCLAVE_AI_CONVERSATIONS.get(objectId);
  try {
    const response = await stub.fetch("https://conversation.internal/confirmations/cancel", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmation_id: body.confirmation_id }),
    });
    const result = await response.json().catch(() => ({}));
    return json(result, response.status, cors);
  } catch {
    return json({ error: { code: "CONFIRMATION_STORE_UNAVAILABLE" } }, 503, cors);
  }
}

async function issueClientActionTickets(conversationStub, conversationId, requestId, result) {
  if (result?.status !== "plan_ready" || !Array.isArray(result.plan?.steps) || !result.plan.steps.length) return;
  const allowedTools = new Set(["open_chat", "prepare_message", "send_message", "create_reminder", "create_calendar_event"]);
  const steps = result.plan.steps;
  const valid = steps.every((step) => {
    if (!step || !allowedTools.has(step.tool) || !step.arguments || typeof step.arguments !== "object" || Array.isArray(step.arguments)) return false;
    if (["open_chat", "prepare_message", "send_message"].includes(step.tool)) {
      if (typeof step.arguments.recipient_uid !== "string" || !step.arguments.recipient_uid.trim() ||
          typeof step.arguments.recipient_name !== "string" || !step.arguments.recipient_name.trim()) return false;
    }
    if (["prepare_message", "send_message"].includes(step.tool) &&
        (typeof step.arguments.message !== "string" || !step.arguments.message.trim())) return false;
    if (step.tool === "create_reminder" &&
        (typeof step.arguments.title !== "string" || !step.arguments.title.trim() ||
         typeof step.arguments.when !== "string" || !step.arguments.when.trim() ||
         (step.arguments.details !== undefined && typeof step.arguments.details !== "string"))) return false;
    if (step.tool === "create_calendar_event" &&
        (typeof step.arguments.title !== "string" || !step.arguments.title.trim() ||
         typeof step.arguments.start_at !== "string" || !step.arguments.start_at.trim() ||
         ["end_at", "details", "location"].some((key) => step.arguments[key] !== undefined && typeof step.arguments[key] !== "string"))) return false;
    return true;
  });
  if (!valid) {
    result.client_execution = { status: "unsupported_plan", message: "Il piano contiene passaggi non ancora collegati a un adattatore client sicuro." };
    return;
  }
  const issued = [];
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    const args = ["open_chat", "prepare_message", "send_message"].includes(step.tool)
      ? { recipient_uid: step.arguments.recipient_uid, recipient_name: step.arguments.recipient_name }
      : {};
    if (step.tool === "prepare_message" || step.tool === "send_message") args.message = step.arguments.message;
    if (step.tool === "create_reminder") {
      args.title = step.arguments.title;
      args.when = step.arguments.when;
      if (typeof step.arguments.details === "string") args.details = step.arguments.details;
    }
    if (step.tool === "create_calendar_event") {
      args.title = step.arguments.title;
      args.start_at = step.arguments.start_at;
      for (const key of ["end_at", "details", "location"]) {
        if (typeof step.arguments[key] === "string") args[key] = step.arguments[key];
      }
    }
    const ticketId = crypto.randomUUID();
    const expiresAt = Date.now() + 2 * 60 * 1000;
    const stored = await conversationStub.fetch("https://conversation.internal/actions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket_id: ticketId, tool: step.tool, conversation_id: conversationId, request_id: requestId, step_index: index, idempotency_key: crypto.randomUUID(), expires_at: expiresAt, arguments: args }),
    });
    if (!stored.ok) throw new Error("ACTION_TICKET_WRITE_FAILED");
    issued.push({ ticket_id: ticketId, step_index: index, tool: step.tool, recipient_name: step.arguments.recipient_name, reason: step.reason, expires_at: expiresAt });
  }
  result.client_actions = issued;
  result.client_execution = { status: "tickets_issued", count: issued.length, expires_at: Math.min(...issued.map((item) => item.expires_at)) };
}

async function handleClientActionRoute(request, env, cors, action) {
  if (!env.FIREBASE_API_KEY || !env.ENCLAVE_AI_CONVERSATIONS || !env.ENCLAVE_AI_LIMITER) return json({ error: { code: "CLIENT_ACTION_SERVICE_NOT_CONFIGURED" } }, 503, cors);
  const token = bearerToken(request);
  if (!token || token.length > 8_192) return json({ error: { code: "AUTH_REQUIRED" } }, 401, cors);
  let body;
  try { body = JSON.parse(await readBoundedBody(request, 2_048)); }
  catch { return json({ error: { code: "INVALID_CLIENT_ACTION_REQUEST" } }, 400, cors); }
  if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.ticket_id !== "string" || !/^[a-f0-9-]{36}$/i.test(body.ticket_id) || typeof body.conversation_id !== "string" || !body.conversation_id.trim() || body.conversation_id.length > 128) return json({ error: { code: "INVALID_CLIENT_ACTION_REQUEST" } }, 400, cors);
  const allowedKeys = action === "claim" ? ["ticket_id", "conversation_id"] : ["ticket_id", "conversation_id", "outcome", "verified", "verification_ref"];
  if (Object.keys(body).some((key) => !allowedKeys.includes(key)) || (action === "claim" && Object.keys(body).length !== 2) || (action === "report" && (!["succeeded", "failed", "uncertain"].includes(body.outcome) || typeof body.verified !== "boolean" || (body.outcome === "succeeded" && (body.verified !== true || typeof body.verification_ref !== "string" || !body.verification_ref.trim())) || (body.verification_ref !== undefined && (typeof body.verification_ref !== "string" || body.verification_ref.length > 256))))) return json({ error: { code: "INVALID_CLIENT_ACTION_REQUEST" } }, 400, cors);
  let identity;
  try { identity = await verifyFirebaseToken(token, env.FIREBASE_API_KEY); } catch { identity = null; }
  if (!identity) return json({ error: { code: "FIREBASE_TOKEN_REJECTED" } }, 401, cors);
  try { const limit = await env.ENCLAVE_AI_LIMITER.limit({ key: "uid:" + identity.uid }); if (!limit.success) return json({ error: { code: "RATE_LIMITED" } }, 429, cors); }
  catch { return json({ error: { code: "RATE_LIMITER_UNAVAILABLE" } }, 503, cors); }
  const objectId = env.ENCLAVE_AI_CONVERSATIONS.idFromName("conversation:" + identity.uid + ":" + body.conversation_id);
  const stub = env.ENCLAVE_AI_CONVERSATIONS.get(objectId);
  const payload = action === "claim" ? { ticket_id: body.ticket_id } : { ticket_id: body.ticket_id, outcome: body.outcome, verified: body.verified, ...(body.verification_ref ? { verification_ref: body.verification_ref } : {}) };
  try {
    const response = await stub.fetch("https://conversation.internal/actions/" + action, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    const raw = await response.text();
    let result;
    try { result = JSON.parse(raw); } catch { return json({ error: { code: "CLIENT_ACTION_STORE_INVALID_RESPONSE" } }, 502, cors); }
    return json(result, response.status, cors);
  } catch { return json({ error: { code: "CLIENT_ACTION_STORE_UNAVAILABLE" } }, 503, cors); }
}
async function readBoundedBody(request, maxBytes) {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      const error = new Error("PAYLOAD_TOO_LARGE");
      error.code = "PAYLOAD_TOO_LARGE";
      throw error;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function bearerToken(request) {
  const value = request.headers.get("authorization") || "";
  const match = value.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("origin");
    const cors = corsHeaders(origin, env);

    if (request.method === "OPTIONS") {
      if (!origin || !allowedOrigins(env).has(origin)) {
        return new Response(null, { status: 403 });
      }
      return new Response(null, { status: 204, headers: cors });
    }

    if (url.pathname === "/health" && request.method === "GET") {
      return json({ ok: true, service: "enclave-ai-gateway-v2" }, 200, cors);
    }

    const isChatRoute = url.pathname === "/v1/chat" && request.method === "POST";
    const isPermissionRoute = url.pathname === "/v1/permissions" &&
      ["GET", "POST", "DELETE"].includes(request.method);
    const isConfirmationRoute = url.pathname === "/v1/confirmations/approve" && request.method === "POST";
    const isConfirmationCancelRoute = url.pathname === "/v1/confirmations/cancel" && request.method === "POST";
    const isActionClaimRoute = url.pathname === "/v1/actions/claim" && request.method === "POST";
    const isActionReportRoute = url.pathname === "/v1/actions/report" && request.method === "POST";
    if (!isChatRoute && !isPermissionRoute && !isConfirmationRoute && !isConfirmationCancelRoute && !isActionClaimRoute && !isActionReportRoute) {
      return json({ error: { code: "NOT_FOUND" } }, 404, cors);
    }

    if (!origin || !allowedOrigins(env).has(origin)) {
      return json({ error: { code: "ORIGIN_NOT_ALLOWED" } }, 403);
    }

    if (isPermissionRoute) return handlePermissionRoute(request, env, cors);
    if (isConfirmationRoute) return handleConfirmationApproval(request, env, cors);
    if (isConfirmationCancelRoute) return handleConfirmationCancellation(request, env, cors);
    if (isActionClaimRoute) return handleClientActionRoute(request, env, cors, "claim");
    if (isActionReportRoute) return handleClientActionRoute(request, env, cors, "report");

    if (!env.FIREBASE_API_KEY || !env.GATEWAY_SHARED_SECRET || !env.ENCLAVE_AI_ENGINE) {
      return json({ error: { code: "GATEWAY_NOT_CONFIGURED" } }, 503, cors);
    }

    if (!env.ENCLAVE_AI_LIMITER || !env.ENCLAVE_AI_CONVERSATIONS) {
      return json({ error: { code: "GATEWAY_STATE_NOT_CONFIGURED" } }, 503, cors);
    }
    const clientIp = request.headers.get("cf-connecting-ip") || "unknown";
    try {
      const ipLimit = await env.ENCLAVE_AI_LIMITER.limit({ key: `ip:${clientIp}` });
      if (!ipLimit.success) {
        return json({ error: { code: "RATE_LIMITED" } }, 429, cors);
      }
    } catch {
      return json({ error: { code: "RATE_LIMITER_UNAVAILABLE" } }, 503, cors);
    }

    const token = bearerToken(request);
    if (!token || token.length > 8_192) {
      return json({ error: { code: "AUTH_REQUIRED" } }, 401, cors);
    }

    let rawBody;
    try {
      rawBody = await readBoundedBody(request, 32_000);
    } catch (error) {
      if (error?.code === "PAYLOAD_TOO_LARGE") {
        return json({ error: { code: "PAYLOAD_TOO_LARGE" } }, 413, cors);
      }
      return json({ error: { code: "INVALID_BODY" } }, 400, cors);
    }

    let body;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return json({ error: { code: "INVALID_JSON" } }, 400, cors);
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json({ error: { code: "INVALID_REQUEST" } }, 400, cors);
    }
    if (typeof body.content !== "string" || !body.content.trim() || body.content.length > 8_000) {
      return json({ error: { code: "INVALID_CONTENT" } }, 400, cors);
    }

    let identity;
    try {
      identity = await verifyFirebaseToken(token, env.FIREBASE_API_KEY);
    } catch {
      identity = null;
    }
    if (!identity) {
      return json({ error: { code: "FIREBASE_TOKEN_REJECTED" } }, 401, cors);
    }

    try {
      const userLimit = await env.ENCLAVE_AI_LIMITER.limit({ key: `uid:${identity.uid}` });
      if (!userLimit.success) {
        return json({ error: { code: "RATE_LIMITED" } }, 429, cors);
      }
    } catch {
      return json({ error: { code: "RATE_LIMITER_UNAVAILABLE" } }, 503, cors);
    }

    if (body.mode !== undefined && !["normal", "future"].includes(body.mode)) {
      return json({ error: { code: "INVALID_MODE" } }, 400, cors);
    }
    if (body.conversation_id !== undefined &&
        (typeof body.conversation_id !== "string" || body.conversation_id.length > 128)) {
      return json({ error: { code: "INVALID_CONVERSATION_ID" } }, 400, cors);
    }

    const permissionObjectId = env.ENCLAVE_AI_CONVERSATIONS.idFromName(`${identity.uid}:permissions`);
    const permissionStub = env.ENCLAVE_AI_CONVERSATIONS.get(permissionObjectId);
    let grantedPermissions = [];
    try {
      const permissionResponse = await permissionStub.fetch("https://permissions.internal/permissions");
      if (!permissionResponse.ok) throw new Error("PERMISSION_READ_FAILED");
      const permissionData = await permissionResponse.json();
      if (!permissionData || !permissionData.permissions || typeof permissionData.permissions !== "object") {
        throw new Error("PERMISSION_DATA_INVALID");
      }
      grantedPermissions = Object.keys(permissionData.permissions);
    } catch {
      return json({ error: { code: "PERMISSION_STORE_UNAVAILABLE" } }, 503, cors);
    }

    const corePayload = {
      request_id: crypto.randomUUID(),
      conversation_id: body.conversation_id || "default",
      user_id: identity.uid,
      input_type: "text",
      content: body.content,
      mode: body.mode || "normal",
      // Client-supplied history is not trusted as assistant context.
      // History is loaded from the per-user Durable Object above.
      context: [],
      // Permission grants come only from the authenticated user's Durable Object.
      // Browser-supplied permission fields are deliberately ignored.
      granted_permissions: grantedPermissions,
      confirmed_step_ids: [],
      directory_candidates: await fetchTrustedDirectoryCandidates(token, identity.uid, env.FIREBASE_PROJECT_ID),
    };

    const conversationObjectId = env.ENCLAVE_AI_CONVERSATIONS.idFromName(
      `conversation:${identity.uid}:${corePayload.conversation_id}`,
    );
    const conversationStub = env.ENCLAVE_AI_CONVERSATIONS.get(conversationObjectId);
    try {
      const historyResponse = await conversationStub.fetch("https://conversation.internal/history");
      if (!historyResponse.ok) throw new Error("HISTORY_READ_FAILED");
      const history = await historyResponse.json();
      if (!Array.isArray(history.messages)) throw new Error("HISTORY_INVALID");
      corePayload.context = history.messages;
    } catch {
      return json({ error: { code: "CONVERSATION_STORAGE_UNAVAILABLE" } }, 503, cors);
    }

    let coreResponse;
    try {
      coreResponse = await env.ENCLAVE_AI_ENGINE.fetch(
        "https://enclave-ai-engine.internal/internal/v1/agent",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-enclave-gateway-secret": env.GATEWAY_SHARED_SECRET,
          },
          body: JSON.stringify(corePayload),
        },
      );
    } catch {
      return json({ error: { code: "AGENT_ENGINE_UNAVAILABLE" } }, 502, cors);
    }

    const responseText = await coreResponse.text();
    let result;
    try {
      result = JSON.parse(responseText);
    } catch {
      return json({ error: { code: "INVALID_ENGINE_RESPONSE" } }, 502, cors);
    }

    if (coreResponse.ok && result.status === "plan_ready") {
      try { await issueClientActionTickets(conversationStub, corePayload.conversation_id, corePayload.request_id, result); }
      catch { return json({ error: { code: "CLIENT_ACTION_TICKET_STORE_UNAVAILABLE" } }, 503, cors); }
    }

    if (coreResponse.ok && result.status === "awaiting_confirmation" &&
        result.plan && Array.isArray(result.plan.steps) && result.plan.steps.length > 0) {
      const confirmationId = crypto.randomUUID();
      const expiresAt = Date.now() + 5 * 60 * 1000;
      try {
        const storedConfirmation = await conversationStub.fetch("https://conversation.internal/confirmations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            confirmation_id: confirmationId,
            steps: result.plan.steps,
            content: body.content,
            mode: body.mode || "normal",
            expires_at: expiresAt,
          }),
        });
        if (!storedConfirmation.ok) throw new Error("CONFIRMATION_WRITE_FAILED");
        result.confirmation = {
          id: confirmationId,
          expires_at: expiresAt,
          steps: result.plan.steps.map((step) => ({
            tool: step.tool,
            arguments: step.arguments,
            reason: step.reason,
          })),
        };
      } catch {
        return json({ error: { code: "CONFIRMATION_STORE_UNAVAILABLE" } }, 503, cors);
      }
    }

    if (coreResponse.ok && typeof result.answer === "string" && result.answer.trim()) {
      try {
        const stored = await conversationStub.fetch("https://conversation.internal/append", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            request_id: corePayload.request_id,
            items: [
              { role: "user", content: body.content },
              { role: "assistant", content: result.answer },
            ],
          }),
        });
        if (!stored.ok) throw new Error("HISTORY_WRITE_FAILED");
      } catch {
        return json({ error: { code: "CONVERSATION_STORAGE_UNAVAILABLE" } }, 503, cors);
      }
    }

    return json(result, coreResponse.status, cors);
  },
};
