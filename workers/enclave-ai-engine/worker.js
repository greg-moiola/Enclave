// EnclaveAI engine: one authenticated endpoint for text reasoning and FLUX generation.
// Public /health route is smoke-tested by the development CI workflow.
const FIREBASE_PROJECT_ID = "enclave-v2";
const IMAGE_MODEL_ID = "@cf/black-forest-labs/flux-1-schnell";
const ALLOWED_ORIGINS = new Set([
  "https://greg-moiola.github.io",
  "https://congenial-winner-x5rp99pwwjg52g44-8000.app.github.dev"
]);
const ALLOWED_ACTIONS = new Set([
  "set_bubble_color", "set_future_mode", "open_chat", "prepare_message",
  "send_message", "delete_last_message", "set_nickname", "set_chat_wallpaper",
  "create_calendar_event", "update_calendar_event", "delete_calendar_event",
  "schedule_reminder", "update_reminder", "delete_reminder", "schedule_message",
  "list_calendar_events", "list_reminders", "list_groups", "open_group", "list_group_messages",
  "create_group", "add_group_member", "remove_group_member", "leave_group", "send_group_message",
  "get_group_info", "list_private_messages"
]);

function corsHeaders(origin) {
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

function jsonResponse(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

let cachedFirebaseJwks = null;
let cachedFirebaseJwksExpiresAt = 0;

function decodeBase64Url(value) {
  const base64 = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function decodeJwtJsonPart(value) {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value)));
}

async function getFirebaseJwks(forceRefresh = false) {
  if (!forceRefresh && cachedFirebaseJwks && Date.now() < cachedFirebaseJwksExpiresAt) {
    return cachedFirebaseJwks;
  }
  const response = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com", {
    headers: { "Accept": "application/json" }
  });
  if (!response.ok) throw new Error("FIREBASE_PUBLIC_KEYS_UNAVAILABLE");
  const jwks = await response.json();
  if (!Array.isArray(jwks?.keys) || !jwks.keys.length) throw new Error("FIREBASE_PUBLIC_KEYS_INVALID");
  const cacheControl = response.headers.get("Cache-Control") || "";
  const maxAge = Number(cacheControl.match(/max-age=(\d+)/i)?.[1] || 3600);
  cachedFirebaseJwks = jwks;
  cachedFirebaseJwksExpiresAt = Date.now() + Math.max(60, Math.min(maxAge, 86400)) * 1000;
  return jwks;
}

async function verifyFirebaseUser(idToken) {
  try {
    if (typeof idToken !== "string" || idToken.length > 8192) {
      return { uid: null, reason: "FIREBASE_TOKEN_INVALID" };
    }
    const parts = idToken.split(".");
    if (parts.length !== 3) return { uid: null, reason: "FIREBASE_TOKEN_INVALID" };
    const header = decodeJwtJsonPart(parts[0]);
    const claims = decodeJwtJsonPart(parts[1]);
    if (header?.alg !== "RS256" || typeof header?.kid !== "string") {
      return { uid: null, reason: "FIREBASE_TOKEN_ALGORITHM_INVALID" };
    }

    let jwks = await getFirebaseJwks();
    let jwk = jwks.keys.find(key => key.kid === header.kid);
    if (!jwk) {
      jwks = await getFirebaseJwks(true);
      jwk = jwks.keys.find(key => key.kid === header.kid);
    }
    if (!jwk) return { uid: null, reason: "FIREBASE_SIGNING_KEY_UNKNOWN" };

    const publicKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const signatureValid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      publicKey,
      decodeBase64Url(parts[2]),
      new TextEncoder().encode(parts[0] + "." + parts[1])
    );
    if (!signatureValid) return { uid: null, reason: "FIREBASE_SIGNATURE_INVALID" };

    const now = Math.floor(Date.now() / 1000);
    const uid = typeof claims.sub === "string" ? claims.sub : "";
    if (!uid || uid.length > 128 ||
        claims.aud !== FIREBASE_PROJECT_ID ||
        claims.iss !== "https://securetoken.google.com/" + FIREBASE_PROJECT_ID ||
        !Number.isFinite(claims.exp) || claims.exp <= now ||
        !Number.isFinite(claims.iat) || claims.iat > now + 60 ||
        !Number.isFinite(claims.auth_time) || claims.auth_time > now + 60 ||
        claims.email_verified !== true) {
      return { uid: null, reason: claims.email_verified !== true ? "FIREBASE_EMAIL_NOT_VERIFIED" : "FIREBASE_CLAIMS_INVALID" };
    }
    return { uid, reason: null };
  } catch (error) {
    console.error("Firebase token verification failed", {
      reason: String(error?.message || "FIREBASE_TOKEN_INVALID").slice(0, 100)
    });
    return { uid: null, reason: "FIREBASE_TOKEN_VERIFICATION_FAILED" };
  }
}


async function handleChat(body, env, origin, onActivity = () => {}) {
  if (!env.AGENT_ENGINE || typeof env.AGENT_ENGINE.fetch !== "function") {
    return jsonResponse({ error: "Il motore conversazionale Python di EnclaveAI non è disponibile.", code: "AGENT_ENGINE_BINDING_MISSING" }, 503, origin);
  }
  const inputMessages = Array.isArray(body.messages) ? body.messages : [];
  if (!inputMessages.length || inputMessages.length > 12) {
    return jsonResponse({ error: "Cronologia della conversazione non valida." }, 400, origin);
  }
  const messages = [];
  for (const item of inputMessages) {
    if (!item || !["user", "assistant"].includes(item.role) ||
        typeof item.content !== "string" || !item.content.trim() || item.content.length > 8000) {
      return jsonResponse({ error: "Un messaggio della conversazione non è valido." }, 400, origin);
    }
    messages.push({ role: item.role, content: item.content });
  }
  const context = body.context && typeof body.context === "object" && !Array.isArray(body.context) ? body.context : {};
  // externalResearch is server-generated only; ignore any client-supplied value.
  const { externalResearch: _untrustedResearch, ...safeClientContext } = context;
  try {
    const callAgent = async agentContext => {
      const response = await env.AGENT_ENGINE.fetch(new Request("https://enclave-ai-agent.internal/v1/infer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages, context: agentContext })
      }));
      const payload = await response.json().catch(() => ({}));
      return { response, payload };
    };

    let { response: agentResponse, payload: result } = await callAgent(safeClientContext);
    if (!agentResponse.ok) {
      return jsonResponse({
        error: typeof result.error === "string" ? result.error : "Il motore conversazionale non è disponibile.",
        code: result.code || "AGENT_ENGINE_ERROR"
      }, agentResponse.status === 429 ? 429 : 502, origin);
    }

    let calls = Array.isArray(result.tool_calls) ? result.tool_calls : [];
    let researchPerformed = false;
    if (calls.length > 4) return jsonResponse({ error: "Il piano contiene troppe azioni." }, 502, origin);

    const searchCalls = calls.filter(call => (call?.name || call?.function?.name) === "web_search");
    if (searchCalls.length) {
      const plannedAppActions = calls.filter(call => (call?.name || call?.function?.name) !== "web_search");
      if (searchCalls.length !== 1) {
        return jsonResponse({ error: "Il piano contiene più ricerche web non supportate nella stessa richiesta." }, 502, origin);
      }
      for (const call of plannedAppActions) {
        const name = call?.name || call?.function?.name;
        if (ALLOWED_ACTIONS.has(name)) onActivity({ id: name, status: "queued" });
      }
      onActivity({ id: "web_search", status: "running" });
      // If the first model pass already produced a useful answer alongside
      // the search request, show it immediately while Tavily is still working.
      const preliminaryAnswer = typeof result.response === "string" ? result.response.trim() : "";
      if (preliminaryAnswer) onActivity({ type: "partial-answer", text: preliminaryAnswer });
      let searchArgs = searchCalls[0]?.arguments ?? searchCalls[0]?.function?.arguments ?? {};
      if (typeof searchArgs === "string") {
        try { searchArgs = JSON.parse(searchArgs); }
        catch { return jsonResponse({ error: "La richiesta di ricerca non è valida." }, 502, origin); }
      }
      const query = typeof searchArgs?.query === "string" ? searchArgs.query.trim().slice(0, 300) : "";
      if (query.length < 3) return jsonResponse({ error: "La ricerca richiesta non è valida." }, 502, origin);

      researchPerformed = true;
      const research = await runTavilySearch(query, env);
      onActivity({ id: "web_search", status: "completed" });
      const secondPass = await callAgent({ ...safeClientContext, externalResearch: research });
      if (!secondPass.response.ok) {
        return jsonResponse({
          error: typeof secondPass.payload.error === "string" ? secondPass.payload.error : "Non è stato possibile elaborare i risultati della ricerca.",
          code: secondPass.payload.code || "AGENT_ENGINE_ERROR"
        }, secondPass.response.status === 429 ? 429 : 502, origin);
      }
      result = secondPass.payload;
      const secondPassCalls = Array.isArray(result.tool_calls) ? result.tool_calls : [];
      const combinedCalls = [...plannedAppActions];
      const seenCalls = new Set(combinedCalls.map(call => {
        const name = call?.name || call?.function?.name;
        const args = call?.arguments ?? call?.function?.arguments ?? {};
        return name + ":" + JSON.stringify(args);
      }));
      for (const call of secondPassCalls) {
        const name = call?.name || call?.function?.name;
        const args = call?.arguments ?? call?.function?.arguments ?? {};
        const signature = name + ":" + JSON.stringify(args);
        if (!seenCalls.has(signature)) {
          seenCalls.add(signature);
          combinedCalls.push(call);
        }
      }
      calls = combinedCalls;
      if (calls.some(call => (call?.name || call?.function?.name) === "web_search")) {
        return jsonResponse({ error: "La ricerca web non può essere ripetuta nella stessa richiesta." }, 502, origin);
      }
    }

    if (calls.length > 4) return jsonResponse({ error: "Il piano contiene troppe azioni." }, 502, origin);
    const actions = [];
    for (const call of calls) {
      const name = call?.name || call?.function?.name;
      if (!ALLOWED_ACTIONS.has(name)) {
        return jsonResponse({ error: "Il modello ha proposto un'azione non consentita." }, 502, origin);
      }
      let args = call?.arguments ?? call?.function?.arguments ?? {};
      if (typeof args === "string") {
        try { args = JSON.parse(args); }
        catch { return jsonResponse({ error: "Gli argomenti dell'azione non sono validi." }, 502, origin); }
      }
      if (!args || typeof args !== "object" || Array.isArray(args)) {
        return jsonResponse({ error: "Gli argomenti dell'azione non sono validi." }, 502, origin);
      }
      actions.push({ name, args });
    }
    const answer = typeof result.response === "string" ? result.response.trim() : "";
    if (!answer && !actions.length) {
      return jsonResponse({ error: "Il motore conversazionale non ha restituito una risposta valida." }, 502, origin);
    }
    if (answer) onActivity({ type: "partial-answer", text: answer });
    return jsonResponse({ success: true, answer, actions, researchPerformed }, 200, origin);
  } catch (error) {
    console.error("EnclaveAI request failed", {
      name: error?.name || "Error",
      message: String(error?.message || "unknown").slice(0, 180)
    });
    return jsonResponse({ error: "EnclaveAI non è riuscito a completare la richiesta.", code: "AGENT_ENGINE_UNAVAILABLE" }, 502, origin);
  }
}

async function runTavilySearch(query, env) {
  if (typeof env.TAVILY_API_KEY !== "string" || !env.TAVILY_API_KEY.trim()) {
    return { status: "unavailable", reason: "missing_configuration", results: [] };
  }
  if (!env.SEARCH_QUOTA || typeof env.SEARCH_QUOTA.idFromName !== "function") {
    return { status: "unavailable", reason: "quota_guard_unavailable", results: [] };
  }

  let quota;
  try {
    const id = env.SEARCH_QUOTA.idFromName("enclaveai-web-search-monthly");
    quota = await env.SEARCH_QUOTA.get(id).fetch("https://search-quota.internal/consume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ month: new Date().toISOString().slice(0, 7) })
    });
  } catch (error) {
    console.error("EnclaveAI search quota guard failed", {
      message: String(error?.message || "unknown").slice(0, 120)
    });
    return { status: "unavailable", reason: "quota_guard_unavailable", results: [] };
  }
  if (!quota?.ok) return { status: "unavailable", reason: "quota_guard_unavailable", results: [] };
  const quotaState = await quota.json().catch(() => ({}));
  if (quotaState.allowed !== true) {
    return { status: "unavailable", reason: "monthly_limit", results: [] };
  }

  try {
    const response = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + env.TAVILY_API_KEY,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        query,
        topic: "general",
        search_depth: "basic",
        max_results: 5,
        include_answer: false,
        include_raw_content: false,
        include_images: false,
        include_usage: true,
        safe_search: true
      })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const reason = response.status === 429 || response.status === 432
        ? "provider_limit"
        : response.status === 401 || response.status === 403
          ? "provider_authentication"
          : "provider_error";
      return { status: "unavailable", reason, results: [] };
    }
    const results = Array.isArray(payload.results) ? payload.results.slice(0, 5).map(item => {
      let url = "";
      try {
        const parsed = new URL(item?.url || "");
        if (parsed.protocol === "https:" || parsed.protocol === "http:") url = parsed.href;
      } catch {}
      return {
        title: typeof item?.title === "string" ? item.title.slice(0, 240) : "",
        url,
        content: typeof item?.content === "string" ? item.content.slice(0, 1600) : "",
        published_date: typeof item?.published_date === "string" ? item.published_date.slice(0, 40) : ""
      };
    }).filter(item => item.url && item.content) : [];
    return { status: "ok", query, results };
  } catch (error) {
    console.error("Tavily search request failed", {
      message: String(error?.message || "unknown").slice(0, 120)
    });
    return { status: "unavailable", reason: "provider_unreachable", results: [] };
  }
}

async function handleImageGeneration(body, env, origin) {
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt || prompt.length > 2048) {
    return jsonResponse({ error: "Descrivi l'immagine da creare (massimo 2048 caratteri)." }, 400, origin);
  }
  try {
    const result = await env.AI.run(IMAGE_MODEL_ID, { prompt, steps: 4 });
    if (typeof result?.image !== "string" || !result.image) {
      console.error("Workers AI image model returned an unexpected response shape.");
      return jsonResponse({ error: "Il generatore non ha restituito un'immagine." }, 502, origin);
    }
    return jsonResponse({
      success: true,
      imageBase64: result.image,
      mimeType: "image/jpeg",
      model: IMAGE_MODEL_ID
    }, 200, origin);
  } catch (error) {
    console.error("EnclaveAI image generation failed", {
      name: error?.name || "Error",
      message: String(error?.message || "unknown").slice(0, 180)
    });
    return jsonResponse({ error: "Non è stato possibile generare l'immagine. Riprova tra poco.", code: "IMAGE_GENERATION_FAILED" }, 502, origin);
  }
}


function handleChatStream(body, env, origin) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      const send = payload => controller.enqueue(encoder.encode("data: " + JSON.stringify(payload) + "\n\n"));
      send({ type: "activity", id: "reasoning", status: "running" });
      Promise.resolve(handleChat(body, env, origin, activity => send({ type: "activity", ...activity })))
        .then(async response => {
          const payload = await response.json().catch(() => ({ error: "Risposta EnclaveAI non valida." }));
          send({ type: "activity", id: "reasoning", status: "completed" });
          send({ type: "final", payload, httpStatus: response.status });
          controller.close();
        })
        .catch(() => {
          send({ type: "final", payload: { error: "EnclaveAI non è riuscito a completare la richiesta.", code: "ENCLAVE_AI_STREAM_FAILED" }, httpStatus: 502 });
          controller.close();
        });
    }
  });
  return new Response(stream, {
    status: 200,
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no"
    }
  });
}

export class SearchQuota {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS monthly_usage (month TEXT PRIMARY KEY, credits INTEGER NOT NULL)"
    );
  }

  async fetch(request) {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/consume") {
      return new Response("Not found", { status: 404 });
    }
    let body;
    try { body = await request.json(); }
    catch { return new Response("Invalid JSON", { status: 400 }); }
    const month = typeof body?.month === "string" ? body.month : "";
    if (!/^\d{4}-\d{2}$/.test(month) || month !== new Date().toISOString().slice(0, 7)) {
      return new Response("Invalid month", { status: 400 });
    }

    // One atomic SQLite statement reserves one basic-search credit. Concurrent
    // requests cannot push the monthly total above the hard 1,000-credit cap.
    const reserved = this.ctx.storage.sql.exec(
      `INSERT INTO monthly_usage (month, credits) VALUES (?, 1)
       ON CONFLICT(month) DO UPDATE SET credits = monthly_usage.credits + 1
       WHERE monthly_usage.credits < 1000
       RETURNING credits`,
      month
    ).toArray();
    if (reserved.length) {
      return Response.json({ allowed: true, used: reserved[0].credits, limit: 1000 });
    }
    const current = this.ctx.storage.sql.exec(
      "SELECT credits FROM monthly_usage WHERE month = ?",
      month
    ).toArray();
    return Response.json({
      allowed: false,
      used: current.length ? current[0].credits : 1000,
      limit: 1000
    });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      return jsonResponse({ error: "Origine non autorizzata." }, 403, "");
    }
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }
    if (request.method === "GET" && url.pathname === "/health") {
      return jsonResponse({ ok: true, service: "enclave-ai-engine", capabilities: ["chat", "generate-image", "web-search", "calendar", "reminders", "scheduled-messages", "groups"], model: "@cf/google/gemma-4-26b-a4b-it", imageModel: IMAGE_MODEL_ID }, 200, origin);
    }
    if (request.method !== "POST") {
      return jsonResponse({ error: "Metodo non supportato." }, 405, origin);
    }
    const contentLength = Number(request.headers.get("Content-Length") || 0);
    if (contentLength > 160000) return jsonResponse({ error: "Richiesta troppo grande." }, 413, origin);

    const authorization = request.headers.get("Authorization") || "";
    const tokenMatch = authorization.match(/^Bearer\s+(.+)$/i);
    if (!tokenMatch) return jsonResponse({ error: "Autenticazione richiesta." }, 401, origin);
    const identity = await verifyFirebaseUser(tokenMatch[1]);
    if (!identity.uid) return jsonResponse({ error: "Sessione Enclave non valida o non verificata.", code: identity.reason }, 401, origin);

    let body;
    try { body = await request.json(); }
    catch { return jsonResponse({ error: "Corpo JSON non valido." }, 400, origin); }
    if (body?.action === "chat") {
      const wantsStream = (request.headers.get("Accept") || "").includes("text/event-stream");
      return wantsStream ? handleChatStream(body, env, origin) : handleChat(body, env, origin);
    }
    if (body?.action === "generate-image") return handleImageGeneration(body, env, origin);
    return jsonResponse({ error: "Azione non supportata." }, 404, origin);
  }
};
