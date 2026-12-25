// Enclave Voice STT Preview — trascrizione soltanto; nessun TTS o chat legacy.
const FIREBASE_API_KEY = "AIzaSyB-FHlUxlmUcWMVUU0k3KflAem2bycTJbI";
const ALLOWED_ORIGINS = new Set([
  "https://greg-moiola.github.io",
  "https://congenial-winner-x5rp99pwwjg52g44-8000.app.github.dev"
]);

function json(data, status, origin) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Vary": "Origin"
  };
  if (ALLOWED_ORIGINS.has(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return new Response(JSON.stringify(data), { status, headers });
}

function cors(origin) {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS, GET",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin"
    }
  });
}

const tokenCache = new Map();

async function verifyFirebaseUser(idToken) {
  const cached = tokenCache.get(idToken);
  if (cached && cached.expires > Date.now()) return cached.uid;

  const response = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken })
    }
  );
  if (!response.ok) return null;
  const result = await response.json().catch(() => ({}));
  const user = result.users?.[0];
  if (!user || !user.emailVerified || user.disabled) return null;
  const uid = user.localId || null;
  if (uid) {
    if (tokenCache.size > 200) tokenCache.clear();
    tokenCache.set(idToken, { uid, expires: Date.now() + 3 * 60 * 1000 });
  }
  return uid;
}

const WHISPER_HALLUCINATIONS = /amara\.org|sottotitoli (?:creati|a cura|e revisione)|iscriviti al (?:canale|nostro)|grazie (?:per la visione|per aver guardato|a tutti per)|alla prossima puntata|musica di sottofondo|\[musica\]/i;

async function transcribeAudio(request, env, origin) {
  if (!env.AI) {
    return json({ code: "CLOUDFLARE_AI_BINDING_MISSING", error: "Worker Voice: il binding Workers AI (AI) non è ancora collegato." }, 503, origin);
  }

  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "Il file audio multipart non è leggibile." }, 400, origin);
  }

  const audio = form.get("audio");
  if (!(audio instanceof File)) {
    return json({ error: "Campo audio mancante o non valido." }, 400, origin);
  }
  if (audio.size < 256) return json({ error: `Audio troppo piccolo (${audio.size} byte).` }, 400, origin);
  if (audio.size > 8 * 1024 * 1024) {
    return json({ error: "Audio superiore al limite di 8 MB. Prova con una registrazione più breve." }, 413, origin);
  }

  const mime = String(audio.type || "").toLowerCase().split(";")[0].trim();
  const allowedMime = new Set([
    "audio/mp4", "audio/m4a", "audio/x-m4a", "audio/webm",
    "audio/ogg", "audio/wav", "audio/x-wav", "audio/mpeg",
    "audio/mp3", "application/octet-stream", ""
  ]);
  if (!allowedMime.has(mime)) return json({ error: `Formato audio non supportato: ${mime}.` }, 415, origin);

  const clientPrompt = String(form.get("prompt") || "").replace(/[\\u0000-\\u001f]/g, " ").trim().slice(0, 450);
  const basePrompt = "Conversazione in italiano con l'assistente vocale Enclave. Il nome del prodotto si scrive Enclave (Ehi Enclave, EnclaveAI).";
  const initialPrompt = clientPrompt ? `${basePrompt} ${clientPrompt}` : basePrompt;

  try {
    const bytes = new Uint8Array(await audio.arrayBuffer());
    let binary = "";
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    const audioBase64 = btoa(binary);
    const result = await env.AI.run("@cf/openai/whisper-large-v3-turbo", {
      audio: audioBase64,
      task: "transcribe",
      language: "it",
      vad_filter: true,
      initial_prompt: initialPrompt,
      condition_on_previous_text: false,
      no_speech_threshold: 0.6
    });

    const transcript = typeof result?.text === "string" ? result.text.trim() : "";
    const segments = Array.isArray(result?.segments) ? result.segments : [];
    const allSilent = segments.length > 0 && segments.every(segment =>
      segment.no_speech_prob > 0.6 || (segment.avg_logprob < -1.3 && segment.compression_ratio > 2.2)
    );
    if (!transcript || allSilent || WHISPER_HALLUCINATIONS.test(transcript)) {
      return json({ error: "La trascrizione è vuota: non sono state riconosciute parole." }, 422, origin);
    }
    return json({ success: true, transcript, provider: "cloudflare-workers-ai", model: "@cf/openai/whisper-large-v3-turbo" }, 200, origin);
  } catch (error) {
    const message = String(error?.message || error || "unknown");
    console.error("[ENCLAVE VOICE][CLOUDFLARE_WHISPER]", { message: message.slice(0, 350) });
    const quotaOrCapacity = /quota|limit|capacity|429|3040|neurons/i.test(message);
    return json({
      code: quotaOrCapacity ? "CLOUDFLARE_AI_QUOTA_OR_CAPACITY" : "CLOUDFLARE_WHISPER_FAILED",
      error: quotaOrCapacity
        ? "La quota gratuita o la capacità temporanea di Workers AI è stata raggiunta. Riprova dopo il ripristino della quota."
        : "Workers AI non è riuscito a trascrivere l'audio. Riprova."
    }, quotaOrCapacity ? 429 : 502, origin);
  }
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, service: "enclave-voice-stt-preview", version: "1.0.0", capabilities: ["transcription"] }, 200, origin);
    }
    if (request.method === "OPTIONS") {
      if (!ALLOWED_ORIGINS.has(origin)) return new Response(null, { status: 403 });
      return cors(origin);
    }
    if (!ALLOWED_ORIGINS.has(origin)) return json({ error: "Origine non autorizzata." }, 403, origin);
    if (request.method !== "POST") return json({ error: "Metodo non consentito." }, 405, origin);
    const authorization = request.headers.get("Authorization") || "";
    const idToken = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!idToken) return json({ error: "Accesso richiesto." }, 401, origin);
    let uid;
    try { uid = await verifyFirebaseUser(idToken); }
    catch (error) {
      console.error("VOICE_FIREBASE_VERIFY", { name: error?.name || "Error" });
      return json({ error: "Verifica Firebase temporaneamente non disponibile." }, 502, origin);
    }
    if (!uid) return json({ error: "Sessione Firebase non valida o email non verificata." }, 401, origin);
    if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("multipart/form-data")) {
      return json({ code: "VOICE_ACTION_UNSUPPORTED", error: "Questo servizio supporta soltanto la trascrizione audio." }, 404, origin);
    }
    return transcribeAudio(request, env, origin);
  }
};
