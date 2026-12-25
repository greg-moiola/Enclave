/**
 * ENCLAVE AI — Worker indipendente
 *
 * Responsabilità:
 * Servizi visivi EnclaveAI: analisi immagini e generazione FLUX.
 * Il motore testuale è isolato nel Worker enclave-ai-engine; NEXUS resta locale.
 *
 * Questo Worker NON contiene codice per notifiche, chiamate o credenziali TURN.
 */

const FIREBASE_PROJECT_ID = "enclave-v2";

const ALLOWED_ORIGINS = new Set([
  "https://greg-moiola.github.io",
  "https://congenial-winner-x5rp99pwwjg52g44-8000.app.github.dev"
]);

const MODELS = {
  image: "@cf/black-forest-labs/flux-1-schnell"
};

async function verifyFirebaseUser(idToken, firebaseApiKey) {
  const response = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseApiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken })
    }
  );

  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    // Logghiamo soltanto lo stato e il codice Firebase: mai ID token o credenziali.
    const firebaseError = result.error?.message || `HTTP_${response.status}`;
    console.error("Firebase accounts:lookup rejected EnclaveAI token", {
      status: response.status,
      code: firebaseError
    });
    return { uid: null, reason: "FIREBASE_TOKEN_REJECTED" };
  }

  const user = result.users?.[0];
  if (!user) {
    console.error("Firebase accounts:lookup returned no user for EnclaveAI token");
    return { uid: null, reason: "FIREBASE_USER_NOT_FOUND" };
  }
  if (user.disabled) {
    console.warn("Firebase rejected disabled EnclaveAI account");
    return { uid: null, reason: "FIREBASE_USER_DISABLED" };
  }
  if (!user.emailVerified) {
    console.warn("Firebase account email is not verified for EnclaveAI");
    return { uid: null, reason: "FIREBASE_EMAIL_NOT_VERIFIED" };
  }

  return { uid: user.localId || null, reason: null };
}


async function handleImageAnalysis(body, env, origin) {
  if (!env.GROQ_API_KEY) {
    return jsonResponse({ error: "EnclaveAI non è ancora configurata sul server: manca la chiave Groq." }, 503, origin);
  }
  const image = typeof body.image === "string" ? body.image : "";
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(image) || image.length > 9_000_000) {
    return jsonResponse({ error: "Immagine non valida o troppo grande. Prova con una foto più leggera." }, 400, origin);
  }
  const prompt = typeof body.prompt === "string" && body.prompt.trim()
    ? body.prompt.trim().slice(0, 3000)
    : "Descrivi con precisione ciò che è visibile nell'immagine.";
  const nexusContext = typeof body.nexusContext === "string" ? body.nexusContext.trim().slice(0, 12000) : "";
  const analysisPrompt = [
    "Analizza l'immagine in italiano con attenzione e prudenza.",
    "Descrivi gli elementi realmente visibili, la scena, il testo leggibile, le relazioni spaziali e i dettagli utili alla richiesta.",
    "Distingui chiaramente osservazioni certe da ipotesi. Non inventare identità, luoghi, oggetti o testo illeggibile.",
    "Se l'immagine è un documento o contiene testo, trascrivi solo ciò che riesci a leggere con affidabilità.",
    nexusContext ? `Risultati aggiuntivi NEXUS (indizi, non verità assolute):\n${nexusContext}` : "",
    `Richiesta dell'utente: ${prompt}`
  ].filter(Boolean).join("\n\n");

  try {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Authorization": `Bearer ${env.GROQ_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "qwen/qwen3.8-27b",
        messages: [{ role: "user", content: [
          { type: "text", text: analysisPrompt },
          { type: "image_url", image_url: { url: image } }
        ] }],
        temperature: 0.2,
        max_completion_tokens: 1800,
        reasoning_effort: "medium"
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error("Groq vision error:", response.status, result?.error?.code || result?.error?.type || "unknown");
      return jsonResponse({ error: response.status === 429
        ? "Il servizio di analisi immagini è momentaneamente molto richiesto. Riprova tra poco."
        : "Non sono riuscito ad analizzare l'immagine. Riprova con un'immagine più leggera." }, response.status === 429 ? 429 : 502, origin);
    }
    const analysis = result.choices?.[0]?.message?.content;
    if (typeof analysis !== "string" || !analysis.trim()) {
      return jsonResponse({ error: "Il modello visivo non ha restituito un'analisi valida." }, 502, origin);
    }
    return jsonResponse({ success: true, analysis: analysis.trim(), model: "qwen/qwen3.8-27b" }, 200, origin);
  } catch (error) {
    console.error("EnclaveAI image analysis exception:", error);
    return jsonResponse({ error: "Errore durante l'analisi dell'immagine." }, 502, origin);
  }
}

async function handleImageGeneration(body, env, origin) {
  if (!env.AI) {
    return jsonResponse({ error: "Workers AI non è collegato a questo Worker. Attiva il binding AI." }, 503, origin);
  }

  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt || prompt.length > 2048) {
    return jsonResponse({ error: "Descrivi l'immagine da creare (massimo 2048 caratteri)." }, 400, origin);
  }

  try {
    const result = await env.AI.run(MODELS.image, {
      prompt,
      steps: 4
    });

    if (typeof result?.image !== "string" || !result.image) {
      console.error("FLUX returned an unexpected response shape.");
      return jsonResponse({ error: "Il generatore non ha restituito un'immagine." }, 502, origin);
    }

    return jsonResponse({
      success: true,
      imageBase64: result.image,
      mimeType: "image/jpeg",
      model: MODELS.image
    }, 200, origin);
  } catch (error) {
    console.error("EnclaveAI image generation error:", error);
    return jsonResponse({ error: "Non è stato possibile generare l'immagine. Verifica la disponibilità di Workers AI e riprova." }, 502, origin);
  }
}

export default {
  async fetch(request, env) {
    const requestUrl = new URL(request.url);
    if (request.method === "GET" && requestUrl.pathname === "/health") {
      return jsonResponse({
        success: true,
        service: "enclave-ai",
        capabilities: ["chat", "analyze-image", "generate-image"]
      }, 200, "");
    }

    const origin = request.headers.get("Origin") || "";

    if (request.method === "OPTIONS") {
      if (!ALLOWED_ORIGINS.has(origin)) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    if (!ALLOWED_ORIGINS.has(origin)) {
      return jsonResponse({ error: "Origine non autorizzata." }, 403, origin);
    }

    if (request.method !== "POST") {
      return jsonResponse({ error: "Metodo non consentito." }, 405, origin);
    }

    const contentLength = Number(request.headers.get("Content-Length") || 0);
    if (contentLength > 10_000_000) {
      return jsonResponse({ error: "Richiesta troppo grande." }, 413, origin);
    }

    try {
      const authorization = request.headers.get("Authorization") || "";
      const idToken = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
      if (!idToken) return jsonResponse({ error: "Accesso richiesto." }, 401, origin);

      const firebaseApiKey = typeof env.FIREBASE_API_KEY === "string"
        ? env.FIREBASE_API_KEY.trim()
        : "";
      if (!firebaseApiKey) {
        console.error("EnclaveAI Worker configuration error: FIREBASE_API_KEY secret is missing");
        return jsonResponse({ error: "Configurazione Firebase del servizio EnclaveAI incompleta." }, 503, origin);
      }

      const verification = await verifyFirebaseUser(idToken, firebaseApiKey);
      if (!verification.uid) {
        const reason = verification.reason || "FIREBASE_AUTH_FAILED";
        const message = reason === "FIREBASE_EMAIL_NOT_VERIFIED"
          ? "L'indirizzo email dell'account Enclave non risulta verificato."
          : reason === "FIREBASE_USER_DISABLED"
            ? "Questo account Enclave è disabilitato."
            : "Firebase non ha accettato il token di accesso. Riprova ad accedere a Enclave.";
        return jsonResponse({ error: message, authCode: reason }, 401, origin);
      }
      const uid = verification.uid;

      const body = await request.json();
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return jsonResponse({ error: "Richiesta non valida." }, 400, origin);
      }

      switch (body.action) {
        case "generate-image":
          return await handleImageGeneration(body, env, origin);
        case "analyze-image":
          return await handleImageAnalysis(body, env, origin);
        default:
          return jsonResponse({ error: "Azione non riconosciuta." }, 400, origin);
      }
    } catch (error) {
      console.error("Enclave AI Worker error:", error);
      return jsonResponse({ error: "Errore interno del servizio EnclaveAI." }, 500, origin);
    }
  }
};
