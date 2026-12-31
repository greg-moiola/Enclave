// EnclaveVoice transcription Worker.
// Authenticates Firebase users and transcribes audio through Cloudflare Workers AI.
const FIREBASE_PROJECT_ID = "enclave-v2";
const MODEL_ID = "@cf/openai/whisper-large-v3-turbo";
const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
const ALLOWED_ORIGINS = new Set(["https://greg-moiola.github.io"]);

function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  try {
    const url = new URL(origin);
    return url.protocol === "https:" && url.hostname.endsWith(".app.github.dev");
  } catch {
    return false;
  }
}

function corsHeaders(origin) {
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
  if (isAllowedOrigin(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

function json(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}


// Privacy-safe operational telemetry. Never records audio, transcript, email, or Firebase UID.
function recordVoiceEvent(env, event) {
  try {
    env.VOICE_EVENTS?.writeDataPoint({
      blobs: [
        event.type, event.status, MODEL_ID, event.component || "enclave-voice",
        event.stage || "voice", event.code || "",
        event.platform || "unknown", event.browser || "unknown", event.displayMode || "unknown"
      ],
      doubles: [
        Math.max(0, Number(event.durationMs) || 0),
        Math.max(0, Number(event.audioBytes) || 0),
        Math.max(0, Number(event.transcriptChars) || 0)
      ]
    });
  } catch (error) {
    // Monitoring must never break the transcription service.
    console.warn("Voice telemetry write failed", {
      message: String(error?.message || "TELEMETRY_WRITE_FAILED").slice(0, 120)
    });
  }
}

let cachedJwks = null;
let cachedJwksExpiresAt = 0;

function decodeBase64Url(value) {
  const base64 = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function decodeJwtPart(value) {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value)));
}

async function getFirebaseJwks(forceRefresh = false) {
  if (!forceRefresh && cachedJwks && Date.now() < cachedJwksExpiresAt) return cachedJwks;
  const response = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com", {
    headers: { "Accept": "application/json" }
  });
  if (!response.ok) throw new Error("FIREBASE_PUBLIC_KEYS_UNAVAILABLE");
  const jwks = await response.json();
  if (!Array.isArray(jwks?.keys) || !jwks.keys.length) throw new Error("FIREBASE_PUBLIC_KEYS_INVALID");
  const maxAge = Number((response.headers.get("Cache-Control") || "").match(/max-age=([0-9]+)/i)?.[1] || 3600);
  cachedJwks = jwks;
  cachedJwksExpiresAt = Date.now() + Math.max(60, Math.min(maxAge, 86400)) * 1000;
  return jwks;
}

async function verifyFirebaseUser(token) {
  try {
    if (typeof token !== "string" || token.length > 8192) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const header = decodeJwtPart(parts[0]);
    const claims = decodeJwtPart(parts[1]);
    if (header?.alg !== "RS256" || typeof header?.kid !== "string") return null;

    let jwks = await getFirebaseJwks();
    let jwk = jwks.keys.find(key => key.kid === header.kid);
    if (!jwk) {
      jwks = await getFirebaseJwks(true);
      jwk = jwks.keys.find(key => key.kid === header.kid);
    }
    if (!jwk) return null;

    const publicKey = await crypto.subtle.importKey(
      "jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]
    );
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5", publicKey, decodeBase64Url(parts[2]),
      new TextEncoder().encode(parts[0] + "." + parts[1])
    );
    const now = Math.floor(Date.now() / 1000);
    const uid = typeof claims.sub === "string" ? claims.sub : "";
    if (!valid || !uid || uid.length > 128 ||
        claims.aud !== FIREBASE_PROJECT_ID ||
        claims.iss !== "https://securetoken.google.com/" + FIREBASE_PROJECT_ID ||
        !Number.isFinite(claims.exp) || claims.exp <= now ||
        !Number.isFinite(claims.iat) || claims.iat > now + 60 ||
        !Number.isFinite(claims.auth_time) || claims.auth_time > now + 60 ||
        claims.email_verified !== true) return null;
    return uid;
  } catch (error) {
    console.error("Firebase token verification failed", {
      reason: String(error?.message || "FIREBASE_TOKEN_INVALID").slice(0, 100)
    });
    return null;
  }
}

function toBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
  }
  return btoa(binary);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      if (origin && !isAllowedOrigin(origin)) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, service: "enclave-voice", model: MODEL_ID }, 200, origin);
    }

    if (request.method !== "POST" || !["/", "/transcribe", "/events"].includes(url.pathname)) {
      return json({ error: "Endpoint non trovato.", code: "NOT_FOUND" }, 404, origin);
    }

    if (origin && !isAllowedOrigin(origin)) {
      return json({ error: "Origine non autorizzata.", code: "ORIGIN_NOT_ALLOWED" }, 403, origin);
    }

    const authorization = request.headers.get("Authorization") || "";
    const token = authorization.toLowerCase().startsWith("bearer ") ? authorization.slice(7).trim() : "";
    if (!token) return json({ error: "Autenticazione richiesta.", code: "AUTH_REQUIRED" }, 401, origin);

    const verifiedUser = await verifyFirebaseUser(token);
    if (!verifiedUser) return json({ error: "Sessione Enclave non valida o non verificata.", code: "AUTH_INVALID" }, 401, origin);

    if (url.pathname === "/events") {
      let eventBody;
      try { eventBody = await request.text(); }
      catch { return json({ error: "Evento non valido.", code: "EVENT_INVALID" }, 400, origin); }
      if (eventBody.length > 4096) return json({ error: "Evento troppo grande.", code: "EVENT_TOO_LARGE" }, 413, origin);
      let event;
      try { event = JSON.parse(eventBody); }
      catch { return json({ error: "Evento non valido.", code: "EVENT_INVALID" }, 400, origin); }
      const allowed = {
        voice_session: ["started", "closed"],
        wake_phrase: ["detected"],
        speech_output: ["started", "completed", "error", "blocked"],
        ai_request: ["started", "completed", "error", "timeout", "interrupted"],
        transcription_client: ["started", "completed", "error"],
        client_error: ["error", "timeout"]
      };
      const type = String(event?.type || "");
      const status = String(event?.status || "");
      if (!allowed[type]?.includes(status)) {
        return json({ error: "Tipo di evento non consentito.", code: "EVENT_NOT_ALLOWED" }, 400, origin);
      }
      const durationMs = Number(event?.durationMs || 0);
      if (!Number.isFinite(durationMs) || durationMs < 0 || durationMs > 86400000) {
        return json({ error: "Durata evento non valida.", code: "EVENT_DURATION_INVALID" }, 400, origin);
      }
      const component = ["enclave", "enclave-ai", "nexus", "enclave-voice"].includes(event?.component)
        ? event.component : "enclave-voice";
      const safe = value => String(value || "").replace(/[^a-zA-Z0-9_.:-]/g, "").slice(0, 96);
      const platform = ["ios", "android", "desktop"].includes(event?.platform) ? event.platform : "unknown";
      const browser = ["safari", "chrome", "firefox", "edge", "other"].includes(event?.browser) ? event.browser : "unknown";
      const displayMode = ["pwa", "browser"].includes(event?.displayMode) ? event.displayMode : "unknown";
      recordVoiceEvent(env, {
        type, status, durationMs, component, stage: safe(event?.stage), code: safe(event?.code),
        platform, browser, displayMode
      });
      return json({ ok: true }, 202, origin);
    }

    const contentLength = Number(request.headers.get("Content-Length") || 0);
    if (contentLength > MAX_AUDIO_BYTES + 128 * 1024) {
      return json({ error: "Registrazione troppo grande. Riprova con una frase più breve.", code: "AUDIO_TOO_LARGE" }, 413, origin);
    }

    let form;
    try {
      form = await request.formData();
    } catch {
      return json({ error: "Formato audio non valido.", code: "INVALID_MULTIPART" }, 400, origin);
    }

    const audio = form.get("audio");
    if (!(audio instanceof File) || !audio.size) {
      return json({ error: "Nessun audio ricevuto.", code: "AUDIO_MISSING" }, 400, origin);
    }
    if (audio.size > MAX_AUDIO_BYTES) {
      return json({ error: "Registrazione troppo grande. Riprova con una frase più breve.", code: "AUDIO_TOO_LARGE" }, 413, origin);
    }
    const mime = (audio.type || "").toLowerCase();
    if (mime && !mime.startsWith("audio/") && mime !== "application/octet-stream") {
      return json({ error: "Il file ricevuto non è un formato audio supportato.", code: "AUDIO_TYPE_INVALID" }, 415, origin);
    }
    if (!env.AI || typeof env.AI.run !== "function") {
      return json({ error: "Il servizio di trascrizione non è configurato.", code: "AI_BINDING_MISSING" }, 503, origin);
    }

    const startedAt = Date.now();
    try {
      const bytes = new Uint8Array(await audio.arrayBuffer());
      const language = String(form.get("language") || "it").slice(0, 12);
      const prompt = String(form.get("prompt") || "Conversazione in italiano con EnclaveVoice ed EnclaveAI. Frase di attivazione: Ehi Enclave. Varianti fonetiche: Ehi Enclav, Hey Enclave.").slice(0, 800);
      console.log("Transcription started", { bytes: audio.size, mime: mime || "unknown", model: MODEL_ID });

      const result = await env.AI.run(MODEL_ID, {
        audio: toBase64(bytes),
        task: "transcribe",
        language,
        initial_prompt: prompt,
        vad_filter: true
      });

      const transcript = String(result?.text || result?.transcription_info?.text || "").trim();
      if (!transcript) {
        recordVoiceEvent(env, { type: "transcription", status: "empty", durationMs: Date.now() - startedAt, audioBytes: audio.size });
        console.log("Transcription completed without text");
        return json({ transcript: "" }, 200, origin);
      }
      recordVoiceEvent(env, { type: "transcription", status: "success", durationMs: Date.now() - startedAt, audioBytes: audio.size, transcriptChars: transcript.length });
      console.log("Transcription completed", { characters: transcript.length });
      return json({ transcript }, 200, origin);
    } catch (error) {
      recordVoiceEvent(env, { type: "transcription", status: "error", durationMs: Date.now() - startedAt, audioBytes: audio.size });
      console.error("Transcription failed", {
        name: String(error?.name || "Error"),
        message: String(error?.message || "WORKERS_AI_TRANSCRIPTION_FAILED").slice(0, 240)
      });
      return json({ error: "Non sono riuscito a trascrivere l'audio. Riprova tra poco.", code: "TRANSCRIPTION_FAILED" }, 502, origin);
    }
  }
};
