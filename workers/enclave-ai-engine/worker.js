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
  "send_message", "set_nickname", "set_chat_wallpaper",
  "create_calendar_event", "schedule_reminder", "schedule_message",
  "list_calendar_events", "list_reminders"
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


async function handleChat(body, env, origin) {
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
  try {
    const agentResponse = await env.AGENT_ENGINE.fetch(new Request("https://enclave-ai-agent.internal/v1/infer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages, context })
    }));
    const result = await agentResponse.json().catch(() => ({}));
    if (!agentResponse.ok) {
      return jsonResponse({
        error: typeof result.error === "string" ? result.error : "Il motore conversazionale non è disponibile.",
        code: result.code || "AGENT_ENGINE_ERROR"
      }, agentResponse.status === 429 ? 429 : 502, origin);
    }

    const calls = Array.isArray(result.tool_calls) ? result.tool_calls : [];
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
    return jsonResponse({ success: true, answer, actions }, 200, origin);
  } catch (error) {
    console.error("EnclaveAI Python Agent service binding failed", {
      name: error?.name || "Error",
      message: String(error?.message || "unknown").slice(0, 180)
    });
    return jsonResponse({ error: "Il motore conversazionale di EnclaveAI non è riuscito a completare la richiesta.", code: "AGENT_ENGINE_UNAVAILABLE" }, 502, origin);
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
      return jsonResponse({ ok: true, service: "enclave-ai-engine", capabilities: ["chat", "generate-image", "calendar", "reminders", "scheduled-messages"], model: "@cf/google/gemma-4-26b-a4b-it", imageModel: IMAGE_MODEL_ID }, 200, origin);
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
    if (body?.action === "chat") return handleChat(body, env, origin);
    if (body?.action === "generate-image") return handleImageGeneration(body, env, origin);
    return jsonResponse({ error: "Azione non supportata." }, 404, origin);
  }
};
