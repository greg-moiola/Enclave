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

  const objectId = env.ENCLAVE_AI_CONVERSATIONS.idFromName(`${identity.uid}:permissions`);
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
    if (!isChatRoute && !isPermissionRoute) {
      return json({ error: { code: "NOT_FOUND" } }, 404, cors);
    }

    if (!origin || !allowedOrigins(env).has(origin)) {
      return json({ error: { code: "ORIGIN_NOT_ALLOWED" } }, 403);
    }

    if (isPermissionRoute) return handlePermissionRoute(request, env, cors);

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
      // Permission grants are server-owned. Until the consent store is connected,
      // all actions fail closed rather than inheriting client-supplied privileges.
      granted_permissions: grantedPermissions,
      confirmed_step_ids: [],
      directory_candidates: await fetchTrustedDirectoryCandidates(token, identity.uid, env.FIREBASE_PROJECT_ID),
    };

    const conversationObjectId = env.ENCLAVE_AI_CONVERSATIONS.idFromName(
      `${identity.uid}:${corePayload.conversation_id}`,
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
