/*
 * ENCLAVE VOICE — cross-browser audio capture and authenticated transcription.
 * The orb is the only entry point. Audio is transcribed by the Enclave Worker;
 * every utterance captured after explicit activation is transcribed and sent to EnclaveAI.
 */
(() => {
  "use strict";

  // Future Mode creates the orb dynamically. Wait for it if this script is
  // evaluated first, otherwise the old early-return silently disabled Voice.
  function initializeEnclaveVoice() {
    const orbButton = document.getElementById("futureVoiceButton");
    // Enclave Voice normale non deve dipendere dalla creazione della schermata FUTURE.
    // In assenza dell'hub usiamo un contenitore neutro; quando FUTURE viene creato,
    // bindFutureHub() collega la stessa sessione al vero elemento senza riavviare Voice.
    let hub = document.getElementById("futureHub") || document.createElement("div");
    let boundFutureHub = null;

  const speechAvailable = "speechSynthesis" in window && !!window.SpeechSynthesisUtterance;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  const state = {
    enabled: false,
    starting: false,
    listening: false,
    speaking: false,
    inConversation: false,
    awaitingWakeWord: false,
    busy: false,
    stream: null,
    audioContext: null,
    analyser: null,
    source: null,
    raf: 0,
    recorder: null,
    chunks: [],
    recordingStartedAt: 0,
    speechStartedAt: 0,
    silenceStartedAt: 0,
    noiseFloor: 0.006,
    mimeType: "",
    pendingWakeTimer: null,
    pendingWakeAt: 0,
    pendingWakeLead: false,
    lastTranscript: "",
    lastAIAnswer: "",
    lastError: "",
    speechPrimed: false,
    speechStartTimer: null,
    speechToken: 0,
    audioSource: null,
    conversationIdleTimer: null,
    captureResumeTimer: null
  };

  // Allow natural pauses inside long sentences; the hard cap is a safety boundary.
  const SILENCE_MS = 1800;
  // In standby la frase di attivazione è breve: concediamo più margine
  // prima di chiudere la registrazione e inviarla alla trascrizione.
  const STANDBY_SILENCE_MS = 1400;
  const CONVERSATION_IDLE_MS = 25000;
  const POST_SPEECH_PAUSE_MS = 180;
  const MAX_UTTERANCE_MS = 30000;
  const MIN_UTTERANCE_MS = 350;
  // Quanto audio PRIMA del rilevamento della voce viene conservato: la soglia di volume scatta
  // dopo l'inizio della frase, e senza pre-roll Whisper riceveva «pri chat» invece di «apri chat».
  const PREROLL_MS = 900;
  const STOP = /^(?:stop|ferma|basta|termina|chiudi)(?:\s+(?:enclave voice|la voce|ascolto|conversazione))?$/i;

  // L'avvio AUTOMATICO dell'ascolto richiede il consenso esplicito salvato nel profilo
  // (schermata Condizioni/Privacy/Voice). Senza consenso Voice si attiva solo toccando l'orb.
  // Il consenso non sostituisce il permesso del microfono richiesto dal browser.
  function autoListenAllowed() {
    return window.EnclaveLegal?.voiceAutoListenAllowed === true;
  }

  // Avvio automatico solo a orb COMPLETATA (is-voice-ready) e con un piccolo ritardo:
  // permesso del microfono, AudioContext e MediaRecorder non devono bloccare o
  // rallentare l'animazione delle particelle (soprattutto su mobile).
  let autoStartTimer = null;
  function autoStartReady() {
    return autoListenAllowed() &&
      !document.hidden &&
      localStorage.getItem("enclaveFutureMode") === "true" &&
      hub.classList.contains("is-active") &&
      hub.classList.contains("is-voice-ready") &&
      !hub.classList.contains("is-opening") &&
      !callActive();
  }
  function scheduleAutoStart() {
    if (autoStartTimer || state.enabled) return;
    autoStartTimer = setTimeout(() => {
      autoStartTimer = null;
      if (autoStartReady() && !state.enabled) startVoice({ automatic: true });
    }, 400);
  }

  // ---- Interruzione a voce mentre Enclave parla («Enclave stop») ------------------
  // Durante la risposta il microfono resta in ascolto solo per la parola di stop: se
  // rileva una voce chiaramente più forte dell'eco della risposta, registra una breve
  // frase, la fa trascrivere e interrompe la voce solo se contiene stop/basta/ferma.
  const STOP_SPEECH = /\b(?:stop|ferma|fermati|basta|zitto|zitta|silenzio|taci|smettila|interrompi)\b/;
  let bargeTimer = null, bargeRecorder = null, bargeLoudSince = 0, bargeBaseline = 0, bargeAttempts = 0, bargeLastAt = 0;

  function stopBargeMonitor() {
    if (bargeTimer) clearInterval(bargeTimer);
    bargeTimer = null;
    bargeLoudSince = 0;
    if (bargeRecorder && bargeRecorder.state !== "inactive") { try { bargeRecorder.stop(); } catch (_) {} }
    bargeRecorder = null;
  }

  function interruptSpeech() {
    if (!state.speaking) return;
    state.speechToken += 1;
    if (state.speechStartTimer) clearTimeout(state.speechStartTimer);
    state.speechStartTimer = null;
    if (state.audioSource) { try { state.audioSource.stop(); } catch (_) {} state.audioSource = null; }
    if (speechAvailable) { try { window.speechSynthesis.cancel(); } catch (_) {} }
    state.speaking = false;
    stopBargeMonitor();
    setOrbState();
    emit("speaking", { active: false });
    diagnostic("Risposta interrotta", "Hai detto stop: puoi parlare di nuovo.");
    if (state.enabled) scheduleCaptureResume();
  }

  function startBargeMonitor() {
    stopBargeMonitor();
    if (!state.enabled || !state.analyser || !state.stream || !window.MediaRecorder) return;
    bargeAttempts = 0; bargeLastAt = 0; bargeBaseline = 0;
    const startedAt = performance.now();
    const data = new Uint8Array(state.analyser.fftSize);
    bargeTimer = setInterval(() => {
      if (!state.enabled) { stopBargeMonitor(); return; }
      if (!state.speaking || !state.analyser || bargeRecorder) return;
      state.analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; sum += v * v; }
      const rms = Math.sqrt(sum / data.length);
      const now = performance.now();
      // Primi 0,6 s: misura quanto la voce di Enclave rientra nel microfono.
      if (now - startedAt < 600) { bargeBaseline = Math.max(bargeBaseline, rms); return; }
      const threshold = Math.max(0.045, bargeBaseline * 2.4);
      if (rms <= threshold) { bargeLoudSince = 0; bargeBaseline = bargeBaseline * 0.98 + rms * 0.02; return; }
      if (!bargeLoudSince) bargeLoudSince = now;
      if (now - bargeLoudSince < 220 || bargeAttempts >= 4 || now - bargeLastAt < 2500) return;
      bargeAttempts += 1; bargeLastAt = now; bargeLoudSince = 0;
      recordBargePhrase();
    }, 70);
  }

  function recordBargePhrasePcm() {
    const pcm = state.pcm;
    if (!pcm || pcm.barge) return;
    pcm.barge = pcm.ring.slice();
    bargeRecorder = { state: "recording", stop() {} };
    setTimeout(async () => {
      const chunks = pcm.barge;
      pcm.barge = null;
      bargeRecorder = null;
      if (!chunks || !state.enabled || !state.speaking) return;
      try {
        const { blob } = encodeWav(chunks, pcm.rate, 0);
        const text = repairTranscript(await transcribe(blob, "audio/wav"));
        const words = normalize(text).split(" ").filter(Boolean);
        if (state.speaking && words.length <= 5 && STOP_SPEECH.test(normalize(text))) interruptSpeech();
      } catch (_) { /* la risposta continua */ }
    }, 1400);
  }

  function recordBargePhrase() {
    if (state.pcm) { recordBargePhrasePcm(); return; }
    try {
      const mimeType = chooseMimeType();
      const options = mimeType ? { mimeType, audioBitsPerSecond: 32000 } : { audioBitsPerSecond: 32000 };
      const recorder = new MediaRecorder(state.stream, options);
      const chunks = [];
      bargeRecorder = recorder;
      recorder.ondataavailable = event => { if (event.data && event.data.size) chunks.push(event.data); };
      recorder.onstop = async () => {
        if (bargeRecorder === recorder) bargeRecorder = null;
        const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || "audio/webm" });
        if (!state.enabled || !state.speaking || blob.size < 512) return;
        try {
          const text = repairTranscript(await transcribe(blob, blob.type || mimeType || "audio/webm"));
          const words = normalize(text).split(" ").filter(Boolean);
          if (state.speaking && words.length <= 5 && STOP_SPEECH.test(normalize(text))) interruptSpeech();
        } catch (_) { /* nessuna interruzione: la risposta continua */ }
      };
      recorder.start();
      setTimeout(() => { if (recorder.state !== "inactive") { try { recorder.stop(); } catch (_) {} } }, 2200);
    } catch (_) { bargeRecorder = null; }
  }

  // ---- Ascolto in modalità normale (standby) + bolla piccola -------------------------
  // Con il consenso vocale, in modalità normale il microfono resta in ascolto mentre
  // Enclave è aperto e visibile. Le frasi senza «Ehi Enclave» vengono scartate dopo la
  // trascrizione; con la parola di attivazione compare la bolla e la conversazione
  // prosegue come in Future Mode. La bolla sparisce dopo 10 secondi di inattività o al tocco.
  const MINI_IDLE_MS = 10000;
  let miniActive = false, miniTimer = null, standbyDenied = false, standbyRetryAt = 0;
  let wakeRecognition = null, wakeRecognitionActive = false, wakeRecognitionStarting = false;
  let wakeRecognitionDisabled = false, wakeRecognitionRestartTimer = null;

  // Riconoscimento della sola wake phrase tramite Web Speech API del browser.
  // Quando è attivo, lo standby NON registra né invia audio a Whisper.
  function stopWakeRecognition() {
    if (wakeRecognitionRestartTimer) clearTimeout(wakeRecognitionRestartTimer);
    wakeRecognitionRestartTimer = null;
    wakeRecognitionStarting = false;
    wakeRecognitionActive = false;
    const recognition = wakeRecognition;
    wakeRecognition = null;
    if (recognition) {
      recognition.onresult = recognition.onerror = recognition.onend = recognition.onstart = null;
      try { recognition.stop(); } catch (_) {}
    }
  }

  function startWakeRecognition() {
    if (!state.enabled || !state.standby || miniActive || wakeRecognitionActive || wakeRecognitionStarting || wakeRecognitionDisabled) return false;
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) return false;
    try {
      const recognition = new Recognition();
      wakeRecognition = recognition;
      recognition.lang = "it-IT";
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.maxAlternatives = 3;
      recognition.onstart = () => {
        if (wakeRecognition !== recognition) return;
        wakeRecognitionStarting = false;
        wakeRecognitionActive = true;
        diagnostic("Wake phrase locale attiva", "In attesa di «Ehi Enclave» · Whisper non viene chiamato.");
      };
      recognition.onresult = event => {
        if (wakeRecognition !== recognition || !state.enabled || !state.standby || miniActive) return;

        // Web Speech può consegnare «Ehi» ed «Enclave» in risultati distinti.
        // Valutiamo sia i singoli segmenti sia la frase cumulativa, mantenendo
        // l'ordine originale: la wake phrase non deve dipendere da un unico result.
        const candidates = [];
        const primaryParts = [];
        for (let i = 0; i < event.results.length; i++) {
          const result = event.results[i];
          const alternatives = Array.from(result || [])
            .map(item => String(item?.transcript || "").trim())
            .filter(Boolean);
          if (alternatives.length) primaryParts.push(alternatives[0]);
          candidates.push(...alternatives);
        }
        if (primaryParts.length > 1) candidates.unshift(primaryParts.join(" "));

        for (const phrase of candidates) {
          const normalized = normalize(repairTranscript(phrase));
          if (!normalized || !locateWake(normalized)) continue;
          diagnostic("Wake phrase riconosciuta", "Mini-orb attivata dal riconoscimento del browser.");
          showMini();
          state.inConversation = true;
          state.awaitingWakeWord = false;
          refreshConversationIdleTimer();
          return;
        }
      };
      recognition.onerror = event => {
        if (wakeRecognition !== recognition) return;
        wakeRecognitionActive = false;
        wakeRecognitionStarting = false;
        wakeRecognitionDisabled = true;
        diagnostic("Wake phrase browser non disponibile", event?.error || "fallback-Whisper");
        wakeRecognition = null;
        if (state.enabled && state.standby && !miniActive) startCaptureLoop();
      };
      recognition.onend = () => {
        if (wakeRecognition !== recognition) return;
        wakeRecognition = null;
        wakeRecognitionActive = false;
        wakeRecognitionStarting = false;
        if (state.enabled && state.standby && !miniActive && !wakeRecognitionDisabled) {
          wakeRecognitionRestartTimer = setTimeout(() => {
            wakeRecognitionRestartTimer = null;
            startWakeRecognition();
          }, 300);
        } else if (state.enabled && state.standby && !miniActive && wakeRecognitionDisabled) {
          startCaptureLoop();
        }
      };
      wakeRecognitionStarting = true;
      recognition.start();
      return true;
    } catch (error) {
      wakeRecognitionStarting = false;
      wakeRecognitionDisabled = true;
      wakeRecognition = null;
      diagnostic("Wake phrase browser non disponibile", error?.message || "fallback-Whisper");
      return false;
    }
  }

  function miniState() { return state.speaking ? "speaking" : (state.busy ? "thinking" : "listening"); }
  function miniSync() {
    document.dispatchEvent(new CustomEvent("enclave:mini-orb-state", { detail: { state: miniState() } }));
  }
  function miniTouch() {
    if (!miniActive) return;
    clearTimeout(miniTimer);
    miniTimer = setTimeout(() => {
      if (!miniActive) return;
      if (state.busy || state.speaking || state.recorder) { miniTouch(); return; }
      if (pendingMessage && Date.now() < pendingMessage.expiresAt) { miniTouch(); return; }
      if (pendingAction && Date.now() < pendingAction.expiresAt) { miniTouch(); return; }
      if (pendingSchedule && Date.now() < pendingSchedule.expiresAt) { miniTouch(); return; }
      hideMini();
    }, MINI_IDLE_MS);
  }
  function showMini() {
    if (miniActive) { miniTouch(); return; }
    stopWakeRecognition();
    miniActive = true;
    document.dispatchEvent(new CustomEvent("enclave:mini-orb", { detail: { show: true } }));
    miniSync();
    miniTouch();
  }
  function hideMini() {
    clearTimeout(miniTimer);
    miniTimer = null;
    pendingMessage = null;
    pendingAction = null;
    pendingSchedule = null;
    if (!miniActive) return;
    miniActive = false;
    state.inConversation = false;
    clearPendingWake();
    clearConversationIdleTimer();
    document.dispatchEvent(new CustomEvent("enclave:mini-orb", { detail: { show: false } }));
    if (state.enabled && state.standby) {
      if (!startWakeRecognition()) startCaptureLoop();
    }
  }

  function standbyWanted() {
    if (!autoListenAllowed() || standbyDenied || document.hidden) return false;
    if (localStorage.getItem("enclaveFutureMode") === "true") return false;
    const home = document.getElementById("homeScreen");
    if (!home || home.classList.contains("hidden")) return false;
    const call = document.getElementById("voiceCallOverlay");
    if (call && !call.classList.contains("hidden")) return false; // il microfono serve alla chiamata
    return true;
  }

  async function startStandby({ fromUserGesture = false } = {}) {
    if (state.enabled) return true;
    if (!fromUserGesture && Date.now() < standbyRetryAt) return false;
    diagnostic("Standby: avvio richiesto", fromUserGesture ? "Gesto utente" : "Avvio automatico");
    if (fromUserGesture) {
      // Un tentativo automatico può essere rifiutato dal browser perché manca
      // un gesto utente. Al primo tocco nella Home riproviamo dentro il gesto,
      // così il browser può mostrare la richiesta di autorizzazione al microfono.
      standbyDenied = false;
      standbyRetryAt = 0;
    }
    state.standby = true;
    const ok = await startVoice({
      automatic: !fromUserGesture,
      standby: true,
      silentFailure: fromUserGesture
    });
    if (!ok) {
      state.standby = false;
      if (["NotAllowedError", "SecurityError"].includes(state.lastError)) standbyDenied = true;
      else standbyRetryAt = Date.now() + 15000;
      diagnostic("Standby: avvio non riuscito", state.lastError || "Motivo non specificato");
      return false;
    } else {
      diagnostic("Standby: microfono avviato", `AudioContext: ${state.audioContext?.state || "non disponibile"}`);
      if (!startWakeRecognition()) diagnostic("Wake phrase browser non supportata", "Uso il percorso di compatibilità esistente.");
      return true;
    }
  }

  function stopStandby() {
    if (!state.standby) return;
    hideMini();
    stopVoice("standby-off");
  }

  // Un solo controllore decide se l'ascolto in modalità normale deve essere attivo:
  // gestisce login/logout, cambio modalità, chiamate, app in background e consenso.
  let pausedByCall = false;
  function callActive() {
    const overlay = document.getElementById("voiceCallOverlay");
    return !!overlay && !overlay.classList.contains("hidden");
  }

  let voiceRecoveryAt = 0;
  let voiceRecoveryTimer = null;

  function recoverVoiceSession(reason) {
    if (!state.enabled || state.busy || state.speaking || callActive()) return;
    const now = Date.now();
    if (now - voiceRecoveryAt < 5000 || voiceRecoveryTimer) return;
    voiceRecoveryAt = now;
    diagnostic("Ripristino ascolto", reason);
    const wasStandby = state.standby;
    voiceRecoveryTimer = setTimeout(async () => {
      voiceRecoveryTimer = null;
      if (!state.enabled || state.busy || state.speaking || callActive()) return;
      state.enabled = false;
      state.listening = false;
      releaseMicrophone();
      state.standby = wasStandby;
      setOrbState();
      await startVoice({ automatic: true, standby: wasStandby, silentFailure: true });
    }, 350);
  }

  function superviseActiveVoice() {
    if (!state.enabled || state.starting || state.busy || state.speaking || callActive() || document.hidden) return;
    const tracks = state.stream?.getAudioTracks?.() || [];
    if (!tracks.length || tracks.every(track => track.readyState === "ended") ||
        state.audioContext?.state === "closed") {
      recoverVoiceSession("Il flusso audio o AudioContext si è interrotto.");
      return;
    }
    if (state.audioContext?.state === "suspended" || state.audioContext?.state === "interrupted") {
      state.audioContext.resume().then(() => {
        if (state.enabled && !state.busy && !state.speaking && state.audioContext?.state === "running") {
          startCaptureLoop();
        }
      }).catch(error => diagnostic("Audio in attesa di riattivazione", error?.message || error));
      return;
    }
    if (state.audioContext?.state === "running" && !state.raf && !state.recorder) {
      startCaptureLoop();
    }
  }

  function superviseStandby() {
    // Durante una chiamata il microfono serve alla chiamata: Voice si ferma e poi riprende.
    if (callActive()) {
      if (state.enabled && !state.standby) { pausedByCall = true; stopVoice("voice-call"); }
      else if (state.standby && state.enabled) stopStandby();
      return;
    }
    if (pausedByCall && !state.enabled) { pausedByCall = false; scheduleAutoStart(); }
    if (standbyWanted()) {
      if (!state.enabled) startStandby();
    } else if (state.standby && state.enabled) {
      stopStandby();
    }
    // Il controllo non si limita ad avviare Voice: verifica anche che la sessione
    // già attiva stia davvero acquisendo audio e la ripristina se il browser la interrompe.
    superviseActiveVoice();
  }
  setInterval(superviseStandby, 1500);
  setTimeout(superviseStandby, 1200);

  // Recupero dell'ascolto Home dopo un blocco del browser. Se il primo avvio
  // automatico non può chiedere il permesso, il primo gesto reale dell'utente
  // nella Home riprova getUserMedia direttamente durante quel gesto.
  document.addEventListener("pointerdown", event => {
    if (!autoListenAllowed() || document.hidden || state.enabled) return;
    if (localStorage.getItem("enclaveFutureMode") === "true" || callActive()) return;
    const home = document.getElementById("homeScreen");
    if (!home || home.classList.contains("hidden") || !home.contains(event.target)) return;
    startStandby({ fromUserGesture: true });
  }, { capture: true, passive: true });

  // Il tocco chiude la bolla (e interrompe la voce se sta parlando) senza bloccare l'azione
  // del tocco; sul primo tocco sblocca anche audio e sintesi vocale (iOS/Android).
  document.addEventListener("pointerdown", () => {
    if (state.standby && state.audioContext?.state === "suspended") state.audioContext.resume().catch(() => {});
    if (state.standby) { try { primeSpeechSynthesisFromGesture(); } catch (_) {} }
    if (!miniActive) return;
    const wasSpeaking = state.speaking;
    hideMini();
    if (wasSpeaking) interruptSpeech();
  }, true);

  // Cronometro dell'ultimo turno vocale: ogni fase viene misurata e riportata nei log.
  const turn = { t0: 0, stt: 0, ai: 0, tts: 0 };
  function reportTurn(stage) {
    if (!turn.t0) return;
    const total = Math.round(performance.now() - turn.t0);
    const line = `trascrizione ${turn.stt} ms · EnclaveAI ${turn.ai} ms · sintesi vocale ${turn.tts} ms · totale dalla fine della frase ${total} ms`;
    console.info("[Enclave Voice] latenza:", line);
    diagnostic("Latenza risposta", line);
    turn.t0 = 0;
  }

  function normalize(value) {
    return String(value || "").toLocaleLowerCase("it-IT").normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "").replace(/[’']/g, " ")
      .replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  }

  function emit(name, detail = {}) {
    document.dispatchEvent(new CustomEvent(`enclave:voice-${name}`, { detail }));
    // Bolla piccola (modalità normale): ogni evento vocale è attività, quindi rimanda il timer
    // dei 10 secondi e ne aggiorna l'aspetto.
    if (miniActive) { miniTouch(); miniSync(); }
    // Mentre Enclave parla resta attivo il solo ascolto della parola «stop».
    if (name === "speaking") {
      if (detail.active) startBargeMonitor();
      else stopBargeMonitor();
    }
  }

  // iOS Safari può rifiutare la sintesi se il primo tentativo avviene dopo una richiesta
  // di rete. Sblocchiamo il motore al primo gesto reale dell'utente, prima di ogni await.
  let speechGesturePrimed = false;
  document.addEventListener("pointerdown", () => {
    if (speechGesturePrimed || !speechAvailable) return;
    speechGesturePrimed = true;
    primeSpeechSynthesisFromGesture();
    try { window.speechSynthesis.getVoices?.(); } catch (_) {}
  }, { capture: true, passive: true });

  // Diagnostic events remain available for debugging, but no status panel is shown.
  function diagnostic(stage, detail = "") {
    emit("diagnostic", { stage, detail: String(detail || "") });
    // Diagnostica tecnica essenziale: non registra né stampa trascrizioni o contenuti vocali.
    if (/^(?:Standby:|Microfono attivo|Microfono pronto|Audio in attesa|In ascolto|Registrazione avviata|Registrazione conclusa|Invio audio a Whisper|Trascrizione completata|ERRORE MICROFONO|ERRORE AVVIO REGISTRAZIONE|ERRORE REGISTRATORE|ERRORE TRASCRIZIONE|Registrazione non valida)/.test(stage)) {
      console.info("[ENCLAVE VOICE][STANDBY]", stage);
    }
  }

  function setOrbState() {
    hub.classList.toggle("is-listening", state.listening && !state.speaking && !state.busy);
    hub.classList.toggle("is-speaking", state.speaking);
    hub.classList.toggle("is-voice-session", state.enabled);
    hub.classList.toggle("is-hearing", state.listening && !!state.recorder);
    if (orbButton) {
      orbButton.setAttribute("aria-pressed", String(state.enabled));
      const permissionRequired = !state.enabled && ["NotAllowedError", "SecurityError"].includes(state.lastError);
      orbButton.setAttribute(
        "aria-label",
        state.enabled ? "Disattiva Enclave Voice" :
          permissionRequired ? "Consenti al browser di usare il microfono per attivare Enclave Voice" :
          "Attiva Enclave Voice"
      );
      orbButton.title = permissionRequired ? "Il browser richiede il permesso del microfono" : "";
    }
  }

  // Come viene PRONUNCIATO «Enclave» dalla sintesi vocale. Se la voce lo legge male,
  // prova "Enclave" (semplice), "Enclàve" o "En-clave".
  const SPOKEN_ENCLAVE = "ènclave";

  function cleanForSpeech(value) {
    return String(value || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/!?\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/^\s{0,3}#{1,6}\s*/gm, "")
      .replace(/^\s*[-*+]\s+/gm, "")
      .replace(/^\s*>\s?/gm, "")
      .replace(/\*\*(.*?)\*\*/g, "$1")
      .replace(/__(.*?)__/g, "$1")
      .replace(/(?<!\*)\*(?!\*)([^*]+)\*(?!\*)/g, "$1")
      .replace(/(?<!_)_(?!_)([^_]+)_(?!_)/g, "$1")
      .replace(/~~(.*?)~~/g, "$1")
      .replace(/[\*_#~]/g, "")
      .replace(/\s+/g, " ").trim()
      .replace(/\b(?:Enclave|Enclàve)\s?AI\b/g, SPOKEN_ENCLAVE + " A I")
      .replace(/\bEnclave\b/gi, SPOKEN_ENCLAVE)
      .replace(/\bID\b/g, "i di")
      .replace(/\s*\+\s*/g, " più ")
      .replace(/\s+/g, " ").trim();
  }

  // Whisper a volte scrive «Enclave» come lo sentirebbe un inglese («encleiv», «in clave»…):
  // si riporta al nome corretto prima di riconoscere comandi e di inviare la domanda all'IA.
  function repairTranscript(value) {
    return String(value || "")
      .replace(/\b(?:in|en|un)\s+clave\b/gi, "Enclave")
      .replace(/\b(?:encleiv|enclaiv|enclaive|encleve|enclaiw|enklave|inclave|incleiv|anclave|encleib|enclav|enclabe|enclava)\b/gi, "Enclave");
  }

  function stopCaptureLoop() {
    if (state.raf) cancelAnimationFrame(state.raf);
    state.raf = 0;
    state.listening = false;
    setOrbState();
  }

  function releaseMicrophone() {
    stopCaptureLoop();
    teardownPcmTap();
    if (state.recorder && state.recorder.state !== "inactive") {
      try { state.recorder.stop(); } catch (_) {}
    }
    state.recorder = null;
    state.chunks = [];
    if (state.stream) state.stream.getTracks().forEach(track => track.stop());
    state.stream = null;
    if (state.source) { try { state.source.disconnect(); } catch (_) {} }
    state.source = null;
    if (state.audioContext) {
      const context = state.audioContext;
      state.audioContext = null;
      context.close().catch(() => {});
    }
    state.analyser = null;
  }

  // iOS Safari may reject speech synthesis started after an asynchronous
  // network request unless the speech engine was first activated by a tap.
  // Prime it synchronously from the user's orb tap, with a muted short utterance.
  function primeSpeechSynthesisFromGesture() {
    if (!speechAvailable) return;
    try {
      const synth = window.speechSynthesis;
      const primer = new SpeechSynthesisUtterance("Enclave.");
      primer.lang = "it-IT";
      primer.volume = 0;
      primer.rate = 1;
      primer.onstart = () => {
        state.speechPrimed = true;
        diagnostic("Voce di sistema sbloccata", "Motore vocale pronto.");
      };
      primer.onerror = event => {
        diagnostic("Sblocco voce non riuscito", event?.error || "speech-primer-error");
      };
      synth.cancel();
      synth.resume?.();
      synth.speak(primer);
      // Do not cancel the primer immediately: WebKit needs to start it
      // while the original tap activation is still valid.
    } catch (error) {
      diagnostic("Errore inizializzazione voce", error?.message || error);
    }
  }

  function finishSpeech(token, options = {}, error = null) {
    if (token !== state.speechToken) return;
    if (state.speechStartTimer) clearTimeout(state.speechStartTimer);
    state.speechStartTimer = null;
    state.audioSource = null;
    state.speaking = false;

    if (error) {
      state.lastError = error?.message || String(error);
      diagnostic("Errore riproduzione voce", state.lastError);
      emit("error", { error: state.lastError, stage: "speech-playback" });
    } else {
      diagnostic("Risposta pronunciata", "Puoi parlare di nuovo.");
    }

    setOrbState();
    emit("speaking", { active: false });

    if (typeof options.onend === "function") {
      try { options.onend({ error }); }
      catch (callbackError) { console.error("Enclave Voice completion callback:", callbackError); }
    } else if (state.enabled) {
      if (state.inConversation) refreshConversationIdleTimer();
      scheduleCaptureResume();
    }
  }

  function scheduleCaptureResume() {
    if (state.captureResumeTimer) clearTimeout(state.captureResumeTimer);
    state.captureResumeTimer = setTimeout(() => {
      state.captureResumeTimer = null;
      if (state.enabled && !state.busy && !state.speaking) startCaptureLoop();
    }, POST_SPEECH_PAUSE_MS);
  }

  function startBrowserSpeech(token, message, options = {}) {
    if (token !== state.speechToken) return;
    if (!speechAvailable) {
      finishSpeech(token, options, new Error("Sintesi vocale non disponibile in questo browser."));
      return;
    }

    const synth = window.speechSynthesis;
    try {
      // Non cancellare la frase muta di sblocco: su iOS deve completarsi
      // nella coda prima della risposta reale, altrimenti Safari può restare muto.
      synth.resume?.();
    } catch (_) {}

    const utterance = new SpeechSynthesisUtterance(message);
    utterance.lang = options.lang || "it-IT";
    utterance.rate = options.rate ?? 0.96;
    utterance.pitch = options.pitch ?? 1;
    utterance.volume = options.volume ?? 1;
    const voices = synth.getVoices?.() || [];
    const italianVoice = voices.find(voice => /^it(?:-|$)/i.test(voice.lang));
    if (italianVoice) utterance.voice = italianVoice;

    let started = false;
    if (state.speechStartTimer) clearTimeout(state.speechStartTimer);
    state.speechStartTimer = setTimeout(() => {
      if (started || token !== state.speechToken) return;
      finishSpeech(token, options, new Error("speech-start-timeout"));
    }, 6500);

    utterance.onstart = () => {
      if (token !== state.speechToken) return;
      started = true;
      if (state.speechStartTimer) clearTimeout(state.speechStartTimer);
      state.speechStartTimer = null;
      state.speechPrimed = true;
      diagnostic("Voce avviata", "Riproduzione del browser · " + (italianVoice?.name || "voce italiana predefinita"));
      emit("speaking", { active: true });
    };
    utterance.onend = () => finishSpeech(token, options);
    utterance.onerror = event => finishSpeech(
      token,
      options,
      new Error(event?.error || "speech-synthesis-error")
    );

    try {
      synth.resume?.();
      synth.speak(utterance);
      setTimeout(() => {
        if (token === state.speechToken && state.speaking && !started) synth.resume?.();
      }, 250);
    } catch (error) {
      finishSpeech(token, options, error);
    }
  }

  // La sintesi non passa più da ElevenLabs: usa direttamente il motore vocale
  // locale del browser. Kokoro potrà essere innestato qui senza toccare l'Agent Engine.
  function startWorkerSpeech(token, message, options = {}) {
    if (token !== state.speechToken) return;
    startBrowserSpeech(token, message, options);
  }

  function splitSpeechChunks(message) {
    if (message.length < 220) return [message];
    const first = message.slice(0, 280).match(/^[\s\S]{60,280}?[.!?…](?=\s|$)/);
    if (!first) return [message];
    const head = first[0].trim();
    const rest = message.slice(first[0].length).trim();
    return rest ? [head, rest] : [head];
  }

  function speak(text, options = {}) {
    // Bolla chiusa (tocco o inattività) mentre la risposta era in preparazione: non parlare.
    if (state.standby && !miniActive) return false;
    const message = cleanForSpeech(text);
    if (!message) {
      diagnostic("Voce non disponibile", "Testo da pronunciare vuoto.");
      if (typeof options.onend === "function") options.onend({ error: new Error("empty-speech") });
      return false;
    }

    stopCaptureLoop();
    const token = ++state.speechToken;
    if (state.audioSource) {
      try { state.audioSource.stop(); } catch (_) {}
      state.audioSource = null;
    }
    // Non cancellare qui il primer silenzioso avviato dal gesto dell'utente:
    // la risposta viene accodata dietro al primer, requisito importante su iOS.
    state.speaking = true;
    setOrbState();
    diagnostic("Preparazione risposta vocale", message.slice(0, 180) + "\nSintesi locale: voce del browser.");
    void startWorkerSpeech(token, message, options);
    return true;
  }

  function clearConversationIdleTimer() {
    if (state.conversationIdleTimer) clearTimeout(state.conversationIdleTimer);
    state.conversationIdleTimer = null;
  }

  function refreshConversationIdleTimer() {
    clearConversationIdleTimer();
    if (!state.enabled || !state.inConversation) return;

    state.conversationIdleTimer = setTimeout(() => {
      state.conversationIdleTimer = null;
      if (!state.enabled || !state.inConversation) return;

      // Never close a turn while the user is still speaking or a request is running.
      if (state.busy || state.speaking || state.recorder) {
        refreshConversationIdleTimer();
        return;
      }

      // La parola di attivazione è sempre facoltativa: l'ascolto continua e la
      // prossima frase apre semplicemente un nuovo turno, con o senza «Ehi Enclave».
      state.inConversation = false;
      state.awaitingWakeWord = false;
      diagnostic("Conversazione in pausa", "Puoi continuare a parlare anche senza dire «Ehi Enclave».");
    }, CONVERSATION_IDLE_MS);
  }

  function clearPendingWake() {
    if (state.pendingWakeTimer) clearTimeout(state.pendingWakeTimer);
    state.pendingWakeTimer = null;
    state.pendingWakeAt = 0;
    state.pendingWakeLead = false;
  }

  function parseWakePrefix(value) {
    const words = normalize(value).split(" ").filter(Boolean);
    if (!words.length) return { matched: false, remainder: "" };
    const greetings = new Set(["ehi", "ei", "hey", "hei", "e"]);
    const nameIndex = greetings.has(words[0]) ? 1 : 0;
    const candidate = words[nameIndex] || "";
    const aliases = new Set(["enclave", "encalve", "enclav", "enclabe", "enclaves", "encleiv", "enclaiv", "enclaive", "encleve", "enklave", "inclave", "incleiv", "anclave", "enclava"]);
    const remainder = words.slice(nameIndex + 1).join(" ");
    // «Enclave AI» da solo è il nome del pannello, non «Ehi Enclave» + «ai».
    const isProductName = /^(?:ai|ia|a i|ei ai)$/.test(remainder);
    const matched = isWakeToken(candidate, aliases) && !isProductName;
    return { matched, remainder };
  }

  function armWakePrompt() {
    clearPendingWake();
    state.pendingWakeAt = Date.now();
    state.pendingWakeTimer = setTimeout(() => {
      state.pendingWakeTimer = null;
      state.pendingWakeAt = 0;
      if (state.enabled && !state.busy && !state.speaking) speak("Ti ascolto.");
    }, 1300);
  }

  function route(target) {
    if (!hub.classList.contains("is-active")) return false;
    const branch = hub.querySelector(`[data-target="${target}"]`);
    if (!branch) return false;
    branch.click();
    return true;
  }

  function hasNavigationIntent(value) {
    return /\b(apri|aprimi|aprire|aprirmi|vai|portami|mostra|mostrami|visualizza|entra|spostati|passa|raggiungi)\b/.test(value) || /\bfammi vedere\b/.test(value);
  }

  function isElementOpen(element) {
    return !!element && !element.classList.contains("hidden") &&
      getComputedStyle(element).display !== "none";
  }

  function returnToHubThen(target, fallback) {
    const aiOverlay = document.getElementById("enclaveAIOverlay");
    const settingsOverlay = document.getElementById("enclaveSettingsOverlay");
    const activeChat = document.getElementById("activeChat");
    let delay = 0;

    if (isElementOpen(aiOverlay) && target !== "ai") {
      document.getElementById("enclaveAIClose")?.click();
      delay = 180;
    } else if (isElementOpen(settingsOverlay) && target !== "settings") {
      settingsOverlay.querySelector(".group-info-close")?.click();
      delay = 220;
    } else if (activeChat && !activeChat.classList.contains("hidden") && target !== "chat") {
      document.getElementById("chatBackButton")?.click();
      delay = 100;
    }

    window.setTimeout(() => {
      // Il pulsante di ritorno esiste solo per Future Mode: in modalità normale non va toccato.
      if (localStorage.getItem("enclaveFutureMode") === "true" && !hub.classList.contains("is-active")) {
        document.getElementById("futureReturnButton")?.click();
      }
      window.setTimeout(() => {
        if (!route(target) && typeof fallback === "function") fallback();
      }, 100);
    }, delay);
    return true;
  }

  function goToOrb() {
    const aiOverlay = document.getElementById("enclaveAIOverlay");
    const settingsOverlay = document.getElementById("enclaveSettingsOverlay");
    const activeChat = document.getElementById("activeChat");
    const searching = hub.classList.contains("is-searching");
    let delay = 0;
    // L'overlay EnclaveAI viene rimosso dal DOM alla chiusura: se esiste, è aperto.
    if (aiOverlay) {
      diagnostic("Chiusura", "Pannello EnclaveAI");
      document.getElementById("enclaveAIClose")?.click();
      // Se il pannello è ancora lì, riprova una volta.
      setTimeout(() => {
        const stillOpen = document.getElementById("enclaveAIOverlay");
        if (stillOpen) stillOpen.querySelector(".enclave-ai-close")?.click();
      }, 500);
      delay = 240;
    } else if (isElementOpen(settingsOverlay)) {
      diagnostic("Chiusura", "Impostazioni");
      settingsOverlay.querySelector(".group-info-close")?.click();
      delay = 260;
    } else if (activeChat && !activeChat.classList.contains("hidden")) {
      diagnostic("Chiusura", "Chat");
      document.getElementById("chatBackButton")?.click();
      delay = 140;
    } else if (searching) {
      diagnostic("Chiusura", "Ricerca utenti");
    }
    window.setTimeout(() => {
      // La ricerca resta dentro l'hub (is-searching): il pulsante di ritorno la chiude.
      if (localStorage.getItem("enclaveFutureMode") === "true" &&
          (!hub.classList.contains("is-active") || hub.classList.contains("is-searching"))) {
        document.getElementById("futureReturnButton")?.click();
      }
    }, delay);
    return true;
  }

  function openConversationList() {
    const aiOverlay = document.getElementById("enclaveAIOverlay");
    const settingsOverlay = document.getElementById("enclaveSettingsOverlay");
    if (isElementOpen(aiOverlay) || isElementOpen(settingsOverlay)) {
      return returnToHubThen("chat", () => {
        document.getElementById("chatBackButton")?.click();
        document.querySelector(".conversation-section")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    }
    const activeChat = document.getElementById("activeChat");
    if (activeChat && !activeChat.classList.contains("hidden")) {
      document.getElementById("chatBackButton")?.click();
      return true;
    }
    const section = document.querySelector(".conversation-section");
    if (section) {
      section.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return true;
    }
    return false;
  }

  function exitFutureMode() {
    // Se una chat privata è aperta, torna prima all'elenco delle conversazioni.
    const activeChat = document.getElementById("activeChat");
    if (activeChat && !activeChat.classList.contains("hidden")) {
      document.getElementById("chatBackButton")?.click();
    }

    const performExit = () => {
      if (window.EnclaveFutureMode?.exit) {
        window.EnclaveFutureMode.exit();
        return true;
      }
      const futureSwitch = document.querySelector(".future-mode-switch");
      if (futureSwitch?.getAttribute("aria-checked") === "true") {
        futureSwitch.click();
        return true;
      }
      if (localStorage.getItem("enclaveFutureMode") === "true") {
        localStorage.setItem("enclaveFutureMode", "false");
        document.body.classList.remove("enclave-future-mode");
        document.documentElement.dataset.enclaveMode = "classic";
        const themeColorMeta = document.querySelector('meta[name="theme-color"]');
        if (themeColorMeta) themeColorMeta.setAttribute("content", "#f2f2f2");
        document.dispatchEvent(new CustomEvent("enclave:future-mode-change", {
          detail: { enabled: false }
        }));
        return true;
      }
      return false;
    };

    // La conferma viene pronunciata PRIMA di disattivare Voice: il listener
    // future-mode-change fermerà correttamente il microfono solo dopo l'audio.
    if (state.enabled) {
      speak("Certo, torno alla modalità normale.", { onend: performExit });
      return true;
    }
    return performExit();
  }

  // ---- Riconoscimento tollerante dei comandi ----------------------------------------
  // Whisper non trascrive mai due volte allo stesso modo («impostazione», «apro», «enclave a i»…):
  // le parole chiave vengono ricondotte a una forma canonica prima di applicare le regole.
  function editDistance(a, b) {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let prev = row[0];
      row[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const keep = row[j];
        row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = keep;
      }
    }
    return row[b.length];
  }

  // «Enclave» riconosciuto anche se trascritto male (distanza ≤ 2 dalla parola vera).
  function isWakeToken(token, aliases) {
    if (aliases.has(token)) return true;
    return token.length >= 5 && token.length <= 9 && editDistance(token, "enclave") <= 2;
  }

  // Cerca «[ehi] Enclave» in qualunque punto della frase (basta che sia all'inizio o dopo un
  // richiamo come ehi/ok/ciao) e restituisce il testo da quel punto in avanti.
  const WAKE_GREETINGS = new Set(["ehi", "ei", "hey", "hei", "ehy", "ok", "okay", "ciao", "oh", "e"]);
  const WAKE_ALIASES = new Set(["enclave", "encalve", "enclav", "enclabe", "enclaves", "encleiv", "enclaiv", "enclaive", "encleve", "enklave", "inclave", "incleiv", "anclave", "enclava"]);
  function locateWake(normalized) {
    const words = normalized.split(" ").filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      if (!isWakeToken(words[i], WAKE_ALIASES)) continue;
      const afterWake = words.slice(i + 1).join(" ");
      if (/^(?:ai|ia|a i|ei ai)$/.test(afterWake)) return null; // «Enclave AI» = nome del pannello
      const greeted = i > 0 && WAKE_GREETINGS.has(words[i - 1]);
      if (i === 0 || greeted) {
        // Frase riscritta dal richiamo in poi, sempre con «ehi» davanti (forma nota al resto del codice).
        return { text: "ehi " + words.slice(i).join(" ") };
      }
    }
    return null;
  }

  const COMMAND_LEXICON = [
    ["apri", ["apri", "apre", "apro", "aprire", "aprimi", "aprirmi", "aprici", "aprirci", "apriamo", "aprite"], 1],
    ["chiudi", ["chiudi", "chiudo", "chiudere", "chiudimi", "chiudile", "chiudila", "chiudilo", "chiudici", "chiuderle", "chiuderla", "chiuderlo", "chiudiamo"], 1],
    ["torna", ["torna", "ritorna", "tornare", "ritornare", "tornaci", "torniamo", "riporta", "riportami", "portami"], 1],
    ["impostazioni", ["impostazioni", "impostazione", "settings", "setting", "settaggi", "opzioni", "configurazione", "configurazioni"], 2],
    ["ricerca", ["ricerca", "ricerche"], 1],
    ["utenti", ["utenti", "utente"], 1],
    ["conversazioni", ["conversazioni", "conversazione"], 2],
    ["chat", ["chat", "chats", "ciat", "chad", "ciad", "chatt", "sciat"], 0]
  ];

  function canonicalizeCommand(value) {
    const text = String(value || "")
      .replace(/\benclave\s*(?:a\s*i|ei\s*ai|ia|ai)\b/g, "enclaveai")
      .replace(/\b(?:il |lo |la |l )?(?:pannello|scheda|pagina|finestra|sezione)\b/g, " ")
      .replace(/\b(?:mod|modo|modalita)\b/g, "modalita")
      .replace(/\b(?:orb|orbe|orbi|orbs|orbita)\b/g, "orb");
    return text.split(" ").filter(Boolean).map(word => {
      for (const [canonical, forms, tolerance] of COMMAND_LEXICON) {
        for (const form of forms) {
          if (word === form) return canonical;
          if (tolerance && word.length >= 5 && Math.abs(word.length - form.length) <= tolerance && editDistance(word, form) <= tolerance) return canonical;
        }
      }
      return word;
    }).join(" ").replace(/\s+/g, " ").trim();
  }

  function anyViewOpen() {
    const activeChatElement = document.getElementById("activeChat");
    return !!document.getElementById("enclaveAIOverlay") ||
      hub.classList.contains("is-searching") ||
      isElementOpen(document.getElementById("enclaveSettingsOverlay")) ||
      !!(activeChatElement && !activeChatElement.classList.contains("hidden"));
  }

  // Frase breve che inizia come un comando ma non è stata capita: meglio chiedere di
  // ripetere che girarla all'IA (che risponderebbe a caso).
  // Una chat con destinatario è una richiesta contestuale, non una semplice
  // apertura dell'elenco: deve arrivare a EnclaveAI per risolvere il contatto.
  function hasSpecificChatTarget(value) {
    return /\b(?:chat|conversazion\w*)\s+(?:con|di|da)\s+\S+/.test(normalize(value));
  }

  function looksLikeFailedCommand(value) {
    if (hasSpecificChatTarget(value)) return false;
    const words = canonicalizeCommand(normalize(value)).split(" ").filter(Boolean);
    return words.length > 0 && words.length <= 4 && /^(?:apri|chiudi|torna|vai|mostra|passa)$/.test(words[0]);
  }

  // ---- Messaggi a voce: «Ehi Enclave, invia messaggio a Marco» ------------------------
  // Il nome è quello che hai dato tu al contatto (soprannome) o, se non l'hai cambiato,
  // quello originale. Flusso: comando → «cosa vuoi scrivere a …?» → testo dettato → invio.
  let pendingMessage = null;   // { stage: "text" | "choose", uid, name, options, expiresAt }
  const DRAFT_WAIT_MS = 25000;
  const CANCEL_DRAFT = /^(?:annulla|annulla tutto|lascia stare|lascia perdere|no|niente|non importa|non inviare|cancella|stop|basta|ferma)(?: il messaggio| l invio)?$/;
  const SEND_VERBS = "(?:inviare|invia|inviami|invio|in via|manda|mandare|mandami|mando|scrivi|scrivere|scrivimi|spedisci|spedire)";
  const SEND_OBJECT = "(?:(?:un|il|dei|uno)\\s+)?(?:(?:nuovo\\s+)?(?:mes+ag+i\\w*|sms|whatsapp)\\s+)?";
  const SEND_COMMAND = new RegExp("^(?:(?:puoi|potresti|vorrei|voglio|devo|dovrei)\\s+)?" + SEND_VERBS + "\\s+" + SEND_OBJECT + "(?:a|ad|al|alla|per)\\s+(.+)$");
  const SEND_WITHOUT_RECIPIENT = new RegExp("^(?:(?:puoi|potresti|vorrei|voglio|devo|dovrei)\\s+)?" + SEND_VERBS + "\\s+(?:(?:un|il|dei|uno)\\s+)?(?:nuovo\\s+)?(?:mes+ag+i\\w*|sms|whatsapp)$");

  function matchContacts(spoken, contacts) {
    const target = normalize(spoken).replace(/^(?:il |lo |la |l |a |ad |al |alla )/, "").trim();
    if (!target) return [];
    const scored = contacts.map(contact => {
      let score = 0;
      // Il nome mostrato a te e, se l'hai rinominato, anche quello originale.
      for (const candidate of [contact.name, ...(contact.aliases || [])]) {
        const name = normalize(candidate);
        if (!name) continue;
        let current = 0;
        if (name === target) current = 1;
        else if (name.startsWith(target) || target.startsWith(name)) current = 0.85;
        else if (name.split(" ").includes(target) || target.split(" ").includes(name)) current = 0.8;
        else {
          const ratio = 1 - editDistance(name, target) / Math.max(name.length, target.length, 1);
          if (ratio >= 0.72) current = ratio * 0.8;
        }
        score = Math.max(score, current);
      }
      return { ...contact, score };
    }).filter(contact => contact.score > 0).sort((a, b) => b.score - a.score);
    if (!scored.length) return [];
    const best = scored[0].score;
    return scored.filter(contact => contact.score >= best - 0.05).slice(0, 3);
  }

  async function startMessageDraft(spokenName, inlineText) {
    try {
      const api = window.EnclaveMessaging;
      if (!api) { speak("Non riesco ad accedere ai tuoi contatti."); return; }
      const contacts = await api.listContacts();
      const matches = matchContacts(spokenName, contacts);
      diagnostic("Contatti per i messaggi vocali", `${contacts.length} contatti · cercato «${spokenName}»: ${contacts.map(c => c.name).join(", ").slice(0, 160)}`);
      if (!matches.length) {
        if (!contacts.length) {
          speak("Non trovo contatti a cui scrivere. Apri prima una chat con la persona.");
        } else {
          speak(`Non trovo nessun contatto chiamato ${spokenName}. Ho trovato: ${contacts.slice(0, 5).map(c => c.name).join(", ")}.`);
        }
        return;
      }
      if (matches.length > 1) {
        pendingMessage = { stage: "choose", options: matches, expiresAt: Date.now() + DRAFT_WAIT_MS };
        speak(`Ho trovato più contatti: ${matches.map(m => m.name).join(", ")}. A quale vuoi scrivere?`);
        return;
      }
      const target = matches[0];
      if (inlineText) { await sendDraft(target, inlineText); return; }
      pendingMessage = { stage: "text", uid: target.uid, name: target.name, expiresAt: Date.now() + DRAFT_WAIT_MS };
      speak(`Va bene, cosa vuoi scrivere a ${target.name}?`);
    } catch (error) {
      console.error("Messaggio vocale:", error);
      pendingMessage = null;
      speak("Non riesco a leggere i tuoi contatti in questo momento.");
    }
  }

  async function sendDraft(target, text) {
    pendingMessage = null;
    try {
      await window.EnclaveMessaging.sendPrivateMessage(target.uid, text);
      diagnostic("Messaggio inviato", target.name);
      speak(`Messaggio inviato a ${target.name}.`);
    } catch (error) {
      console.error("Invio messaggio vocale:", error);
      speak("Non sono riuscito a inviare il messaggio. Riprova tra poco.");
    }
  }

  // Restituisce true se la frase è stata assorbita dalla bozza in corso.
  async function handlePendingMessage(transcript) {
    const pending = pendingMessage;
    if (!pending) return false;
    if (Date.now() > pending.expiresAt) { pendingMessage = null; return false; }
    const spoken = normalize(transcript);
    if (CANCEL_DRAFT.test(spoken)) {
      pendingMessage = null;
      speak("Va bene, ho annullato il messaggio.");
      return true;
    }
    if (pending.stage === "choose") {
      const matches = matchContacts(spoken, pending.options);
      if (matches.length === 1) {
        pendingMessage = { stage: "text", uid: matches[0].uid, name: matches[0].name, expiresAt: Date.now() + DRAFT_WAIT_MS };
        speak(`Va bene, cosa vuoi scrivere a ${matches[0].name}?`);
      } else {
        pending.expiresAt = Date.now() + DRAFT_WAIT_MS;
        speak("Non ho capito il nome. Ripetilo oppure dì annulla.");
      }
      return true;
    }
    const text = transcript.replace(/^\s*(?:(?:ehi|ei|hey)[\s,]+)?enclave[\s,:.\-]*/i, "").trim();
    if (!text) return true;
    await sendDraft(pending, text);
    return true;
  }

  // ---- Azioni a voce: chiamate, colore delle bolle, nickname ------------------------------
  let pendingAction = null;   // { type: "nickname", value, expiresAt }
  const CALL_COMMAND = /^(?:(?:puoi|potresti|vorrei|voglio|devo)\s+)?(?:(?:chiama|chiamare|telefona|telefonare)\s+(?:a\s+|ad\s+)?|(?:fai|avvia|effettua|inizia)\s+(?:una\s+)?chiamata\s+(?:a|ad|con)\s+)(.+)$/;
  const NICKNAME_COMMAND = /^(?:(?:puoi|potresti|vorrei|voglio)\s+)?(?:cambia|cambiare|modifica|modificare|imposta|impostare|metti)\s+(?:il\s+)?(?:mio\s+)?(?:nickname|nick name|nick|nome utente|nome)\s+(?:da\s+(.+?)\s+)?(?:a|in|con)\s+(.+)$/i;
  const COLOR_WORDS = [
    ["Rosso", /\b(?:ross[oiae])\b/], ["Arancione", /\b(?:aranci\w*)\b/],
    ["Giallo oro", /\b(?:giall\w*|oro|dorat\w*)\b/], ["Verde", /\b(?:verd[ei])\b/],
    ["Blu", /\b(?:blu|azzurr\w*)\b/], ["Tiffany", /\b(?:tiffany|turchese)\b/],
    ["Viola", /\b(?:viol[ae]|lill?a)\b/], ["Rosa", /\b(?:ros[ae])\b/],
    ["Marrone", /\b(?:marron\w*|castan\w*)\b/], ["Nero", /\b(?:ner[oaie])\b/]
  ];

  // Il colore nominato per ultimo (o dopo «a/in/con») è quello da applicare.
  function pickColorName(text) {
    const cut = text.lastIndexOf(" a ") > -1 || text.lastIndexOf(" in ") > -1 || text.lastIndexOf(" con ") > -1
      ? Math.max(text.lastIndexOf(" a "), text.lastIndexOf(" in "), text.lastIndexOf(" con "))
      : 0;
    const scope = text.slice(cut);
    let best = null;
    for (const [name, pattern] of COLOR_WORDS) {
      const match = scope.match(pattern);
      if (match && (!best || match.index > best.index)) best = { name, index: match.index };
    }
    return best ? best.name : null;
  }

  async function startCall(spokenName) {
    try {
      const contacts = await window.EnclaveMessaging.listContacts();
      const matches = matchContacts(spokenName, contacts);
      if (!matches.length) {
        speak(contacts.length
          ? `Non trovo nessun contatto chiamato ${spokenName}. Ho trovato: ${contacts.slice(0, 5).map(c => c.name).join(", ")}.`
          : "Non trovo contatti da chiamare. Apri prima una chat con la persona.");
        return;
      }
      if (matches.length > 1) {
        speak(`Ho trovato più contatti: ${matches.map(m => m.name).join(", ")}. Ripeti chiama con il nome completo.`);
        return;
      }
      const target = matches[0];
      speak(`Chiamo ${target.name}.`, {
        onend: () => {
          window.EnclaveAssistant.callContact(target.uid, target.name).catch(error => {
            console.error("Chiamata vocale:", error);
            speak(error?.message === "Hai già una chiamata in corso." ? error.message : "Non sono riuscito ad avviare la chiamata.");
          });
        }
      });
    } catch (error) {
      console.error("Chiamata vocale:", error);
      speak("Non riesco a leggere i tuoi contatti in questo momento.");
    }
  }

  async function changeBubbleColor(colorName) {
    try {
      const name = await window.EnclaveAssistant.setBubbleColor(colorName);
      speak(`Fatto, ora le bolle sono ${name.toLowerCase()}.`);
    } catch (error) {
      console.error("Colore bolle:", error);
      speak("Non sono riuscito a cambiare il colore delle bolle.");
    }
  }

  function askNicknameChange(newNickname, claimedOld) {
    const assistant = window.EnclaveAssistant;
    const current = assistant.getMyNickname();
    const clean = newNickname.replace(/[.!?,;:]+$/, "").trim();
    if (!clean) { speak("Dimmi il nuovo nickname."); return; }
    if (clean.length > 40) { speak("Il nickname può avere al massimo quaranta caratteri."); return; }
    pendingAction = { type: "nickname", value: clean, expiresAt: Date.now() + 20000 };
    const from = current || claimedOld || "";
    speak(`Vuoi cambiare il tuo nickname${from ? ` da ${from}` : ""} in ${clean}? Dì sì per confermare.`);
  }

  async function handlePendingAction(transcript) {
    const pending = pendingAction;
    if (!pending) return false;
    if (Date.now() > pending.expiresAt) { pendingAction = null; return false; }
    const spoken = normalize(transcript);
    if (/^(?:si|certo|confermo|conferma|ok|va bene|esatto|procedi|fallo|si grazie|si confermo)(?: pure)?$/.test(spoken)) {
      pendingAction = null;
      if (pending.type === "summarizeUnread") { await speakSummary(pending.lines); return true; }
      try {
        const nickname = await window.EnclaveAssistant.setMyNickname(pending.value);
        speak(`Fatto, ora il tuo nickname è ${nickname}.`);
      } catch (error) {
        console.error("Nickname vocale:", error);
        speak("Non sono riuscito a cambiare il nickname.");
      }
      return true;
    }
    pendingAction = null;
    if (/^(?:no|annulla|lascia stare|lascia perdere|non voglio|stop|basta)\b/.test(spoken)) {
      speak("Va bene, non cambio nulla.");
      return true;
    }
    return false;
  }

  // ---- Assistente messaggi: leggere, riassumere, rispondere, cercare, programmare ---------------
  // «@» marca i confini del blocco per i test: BEGIN-ASSISTANT-PURE
  const NUM_VALUE = { zero: 0, un: 1, uno: 1, una: 1, due: 2, tre: 3, quattro: 4, cinque: 5, sei: 6, sette: 7, otto: 8, nove: 9, dieci: 10, undici: 11, dodici: 12, tredici: 13, quattordici: 14, quindici: 15, sedici: 16, diciassette: 17, diciotto: 18, diciannove: 19, venti: 20, ventuno: 21, ventidue: 22, ventitre: 23, trenta: 30, quaranta: 40, quarantacinque: 45, cinquanta: 50, cinquantacinque: 55 };
  const NUM = "(?:\\d{1,2}|" + Object.keys(NUM_VALUE).sort((a, b) => b.length - a.length).join("|") + ")";
  const WEEKDAYS = ["domenica", "lunedi", "martedi", "mercoledi", "giovedi", "venerdi", "sabato"];
  const REL_RE = new RegExp("\\b(?:tra|fra)\\s+(" + NUM + "|mezz[ao])\\s+(minut\\w+|or\\w+|giorn\\w+|settiman\\w+)(?:\\s+e\\s+(mezza|mezzo))?\\b");
  const DAY_RE = /\b(oggi|domani|dopodomani|lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica|stasera|stanotte|stamattina|domattina|questa sera|questa notte|questa mattina|questo pomeriggio|nel pomeriggio)\b/;
  const TIME_RE = new RegExp("\\b(?:alle|all|ore|per le)\\s+(" + NUM + ")(?:\\s+e\\s+(mezza|mezzo|un quarto|" + NUM + ")|\\s+meno\\s+(un quarto|" + NUM + ")|\\s+(\\d{2}))?(?:\\s+(?:del|di|della|nel|nella)\\s+(mattina|mattino|pomeriggio|sera|notte))?\\b");
  const NOON_RE = /\ba (mezzogiorno|mezzanotte)\b/;

  function numberValue(token) {
    if (/^\d+$/.test(token)) return parseInt(token, 10);
    return Object.prototype.hasOwnProperty.call(NUM_VALUE, token) ? NUM_VALUE[token] : NaN;
  }

  // Cerca nel testo (già normalizzato) un'espressione di tempo: «tra venti minuti», «domani alle otto»,
  // «lunedì alle 9 e mezza», «stasera», «alle 18». Restituisce il momento e le parti di testo attorno.
  function extractWhen(text, now = new Date()) {
    const rel = text.match(REL_RE), dayM = text.match(DAY_RE), timeM = text.match(TIME_RE), noonM = text.match(NOON_RE);
    if (!rel && !dayM && !timeM && !noonM) return null;
    const spans = [];
    const mark = match => spans.push([match.index, match.index + match[0].length]);
    let target;

    if (rel) {
      mark(rel);
      const amount = rel[1].startsWith("mezz") ? 0.5 : numberValue(rel[1]);
      if (!Number.isFinite(amount)) return null;
      const unit = rel[2];
      let minutes = /^minut/.test(unit) ? amount : /^or/.test(unit) ? amount * 60 : /^giorn/.test(unit) ? amount * 1440 : amount * 10080;
      if (rel[3] && /^or/.test(unit)) minutes += 30;
      target = new Date(now.getTime() + minutes * 60000);
    } else {
      let dayOffset = null, hour = null, minute = 0, period = null, defaultHour = 9;
      if (dayM) {
        mark(dayM);
        const word = dayM[1];
        if (/^(?:oggi|stasera|stanotte|stamattina|questa sera|questa notte|questa mattina|questo pomeriggio|nel pomeriggio)$/.test(word)) dayOffset = 0;
        else if (word === "domani" || word === "domattina") dayOffset = 1;
        else if (word === "dopodomani") dayOffset = 2;
        else dayOffset = ((WEEKDAYS.indexOf(word) - now.getDay() + 7) % 7) || 7;
        if (/sera/.test(word)) { period = "sera"; defaultHour = 21; }
        if (/notte/.test(word)) { period = "notte"; defaultHour = 23; }
        if (/pomeriggio/.test(word)) { period = "pomeriggio"; defaultHour = 16; }
      }
      if (noonM) {
        mark(noonM);
        hour = noonM[1] === "mezzogiorno" ? 12 : 0;
        if (hour === 0 && dayOffset === null) dayOffset = 1;
      } else if (timeM) {
        mark(timeM);
        hour = numberValue(timeM[1]);
        if (timeM[2]) {
          const t = timeM[2];
          minute = /^mezz/.test(t) ? 30 : t === "un quarto" ? 15 : numberValue(t);
        } else if (timeM[3]) {
          const sub = timeM[3] === "un quarto" ? 15 : numberValue(timeM[3]);
          hour -= 1;
          minute = 60 - sub;
        } else if (timeM[4]) {
          minute = parseInt(timeM[4], 10);
        }
        if (timeM[5]) period = /^mattin/.test(timeM[5]) ? "mattina" : timeM[5];
      }
      if (hour === null) hour = defaultHour;
      if (!(hour >= 0 && hour < 24) || !(minute >= 0 && minute < 60)) return null;
      if ((period === "pomeriggio" || period === "sera") && hour < 12) hour += 12;
      if (period === "notte" && hour >= 6 && hour < 12) hour += 12;
      target = new Date(now.getTime());
      if (dayOffset !== null) target.setDate(target.getDate() + dayOffset);
      target.setHours(hour, minute, 0, 0);
      if (dayOffset === null && target.getTime() <= now.getTime() + 20000) target.setDate(target.getDate() + 1);
    }
    if (!(target.getTime() > now.getTime() + 20000)) return null;

    spans.sort((a, b) => a[0] - b[0]);
    const first = spans[0][0];
    const last = Math.max(...spans.map(span => span[1]));
    let rest = text;
    for (const [a, b] of spans.slice().reverse()) rest = rest.slice(0, a) + " " + rest.slice(b);
    return {
      ms: target.getTime(),
      before: text.slice(0, first).trim(),
      after: text.slice(last).trim(),
      rest: rest.replace(/\s+/g, " ").trim()
    };
  }

  const SEARCH_STOPWORDS = new Set(("quando mi ha hanno detto scritto mandato dato parlato nei nelle negli nella tra i il lo la le gli l un una uno di da a ad con che e messaggi messaggio chat conversazioni conversazione cerca cercami trova per su sul sulla miei mie mio mia parola frase dove chi cosa ho hai abbiamo era sono stato aveva riguardo riguarda sull dell della dello dei delle in del al alla allo ai alle nel se mai ancora").split(" "));
  function extractKeywords(text) {
    return normalize(text).split(" ").filter(word => word.length >= 3 && !SEARCH_STOPWORDS.has(word));
  }

  // Cerca nel testo il nome di un contatto (nome mostrato o alias). Restituisce contatto e resto.
  function findContactInText(text, contacts) {
    const padded = " " + normalize(text) + " ";
    let best = null;
    for (const contact of contacts) {
      for (const candidate of [contact.name, ...(contact.aliases || [])]) {
        const name = normalize(candidate);
        if (!name) continue;
        if (padded.includes(" " + name + " ")) {
          if (!best || name.length > best.length) best = { contact, length: name.length, name };
        } else {
          for (const token of name.split(" ")) {
            if (token.length >= 3 && padded.includes(" " + token + " ") && (!best || token.length > best.length)) {
              best = { contact, length: token.length, name: token };
            }
          }
        }
      }
    }
    if (!best) return null;
    return { contact: best.contact, rest: padded.replace(" " + best.name + " ", " ").replace(/\s+/g, " ").trim() };
  }

  function speakTime(date) {
    const h = date.getHours(), m = date.getMinutes();
    return `alle ${h}${m ? " e " + m : ""}`;
  }
  function dayLabel(ms, now = new Date()) {
    const day = new Date(ms); day.setHours(0, 0, 0, 0);
    const today = new Date(now.getTime()); today.setHours(0, 0, 0, 0);
    const diff = Math.round((day.getTime() - today.getTime()) / 86400000);
    if (diff === 0) return "oggi";
    if (diff === 1) return "domani";
    if (diff === 2) return "dopodomani";
    if (diff === -1) return "ieri";
    return new Intl.DateTimeFormat("it-IT", { weekday: "long", day: "numeric", month: "long" }).format(new Date(ms));
  }
  function formatWhen(ms, now = new Date()) { return `${dayLabel(ms, now)} ${speakTime(new Date(ms))}`; }
  // END-ASSISTANT-PURE

  let pendingSchedule = null;   // { stage: "text" | "when" | "confirm", kind, contact, text, whenMs, expiresAt }
  let lastContext = null;       // ultimo contatto di cui si è letto o a cui si è scritto
  const YES_WORDS = /^(?:si|certo|confermo|conferma|ok|va bene|esatto|procedi|fallo|si grazie|si confermo)(?: pure)?$/;
  const CONTEXT_MS = 5 * 60 * 1000;

  function clip(text, length = 280) {
    const value = String(text || "").replace(/\s+/g, " ").trim();
    return value.length > length ? value.slice(0, length - 1) + "…" : value;
  }
  function setContext(contact) { lastContext = { uid: contact.uid, name: contact.name, at: Date.now() }; }
  function rawTail(pattern) {
    const match = String(state.lastTranscript || "").replace(/[.!?]+$/, "").trim().match(pattern);
    return match ? (match[match.length - 1] || "").trim() : "";
  }

  async function resolveOneContact(spokenName, purpose) {
    const contacts = await window.EnclaveMessaging.listContacts();
    const matches = matchContacts(spokenName, contacts);
    if (!matches.length) {
      speak(contacts.length
        ? `Non trovo nessun contatto chiamato ${spokenName}. Ho trovato: ${contacts.slice(0, 5).map(c => c.name).join(", ")}.`
        : "Non trovo contatti. Apri prima una chat con la persona.");
      return null;
    }
    if (matches.length > 1) {
      speak(`Ho trovato più contatti: ${matches.map(m => m.name).join(", ")}. Ripeti ${purpose} con il nome completo.`);
      return null;
    }
    return matches[0];
  }

  // «cosa mi ha scritto Anna»: legge gli ultimi messaggi non letti, altrimenti gli ultimi tre.
  async function readFrom(spokenName) {
    try {
      const contact = await resolveOneContact(spokenName, "la richiesta");
      if (!contact) return;
      const items = await window.EnclaveInbox.recentMessages(contact.uid, 20);
      setContext(contact);
      const theirs = items.filter(item => !item.mine);
      if (!theirs.length) { speak(`Non ci sono messaggi di ${contact.name}.`); return; }
      const unread = theirs.filter(item => item.unread).reverse();
      const chosen = (unread.length ? unread : theirs.slice(0, 3).reverse());
      if (chosen.length > 4) {
        const lines = chosen.map(item => ({ from: contact.name, text: item.text, at: dayLabel(item.at) + " " + speakTime(new Date(item.at)) }));
        speak(`${contact.name} ti ha scritto ${chosen.length} messaggi. Te li riassumo.`);
        await speakSummary(lines);
        return;
      }
      const parts = chosen.map(item => `«${clip(item.text)}»`);
      const stamp = chosen[chosen.length - 1].at ? `, ${dayLabel(chosen[chosen.length - 1].at)} ${speakTime(new Date(chosen[chosen.length - 1].at))}` : "";
      speak(`${contact.name} ti ha scritto${stamp}: ${parts.join(". Poi: ")}. Vuoi rispondere? Dì rispondi e il testo.`);
    } catch (error) {
      console.error("Lettura messaggi:", error);
      speak("Non riesco a leggere i messaggi in questo momento.");
    }
  }

  async function speakSummary(lines) {
    try {
      const summary = await window.EnclaveInbox.summarize(lines);
      speak(summary || "Non c'è molto da riassumere.");
    } catch (error) {
      console.error("Riassunto messaggi:", error);
      speak("Non riesco a riassumere i messaggi in questo momento.");
    }
  }

  async function summarizeChat(spokenName) {
    try {
      const contact = await resolveOneContact(spokenName, "la richiesta");
      if (!contact) return;
      const items = (await window.EnclaveInbox.recentMessages(contact.uid, 30)).reverse();
      setContext(contact);
      if (!items.length) { speak(`Non ci sono messaggi con ${contact.name}.`); return; }
      speak(`Riassumo la chat con ${contact.name}.`);
      await speakSummary(items.map(item => ({ from: item.mine ? "Io" : contact.name, text: item.text, at: dayLabel(item.at) + " " + speakTime(new Date(item.at)) })));
    } catch (error) {
      console.error("Riassunto chat:", error);
      speak("Non riesco a leggere la chat in questo momento.");
    }
  }

  // «cosa mi sono perso»: conta i non letti per contatto e li legge (o li riassume se sono tanti).
  async function readUnread() {
    try {
      const groups = await window.EnclaveInbox.unread();
      if (!groups.length) { speak("Non hai messaggi non letti."); return; }
      const total = groups.reduce((sum, group) => sum + group.messages.length, 0);
      const counts = groups.map(group => `${group.messages.length} da ${group.name}`).join(", ");
      if (groups.length === 1) setContext({ uid: groups[0].uid, name: groups[0].name });
      if (total <= 4) {
        const spoken = groups.map(group => `${group.name}: ${group.messages.map(m => `«${clip(m.text, 200)}»`).join(". ")}`).join(". ");
        speak(`Hai ${total} messaggi non letti: ${counts}. ${spoken}.`);
        return;
      }
      const lines = groups.flatMap(group => group.messages.map(m => ({ from: group.name, text: m.text, at: dayLabel(m.at) + " " + speakTime(new Date(m.at)) })));
      pendingAction = { type: "summarizeUnread", lines, expiresAt: Date.now() + 20000 };
      speak(`Hai ${total} messaggi non letti: ${counts}. Vuoi che te li riassuma? Dì sì.`);
    } catch (error) {
      console.error("Messaggi non letti:", error);
      speak("Non riesco a controllare i messaggi in questo momento.");
    }
  }

  // «rispondi arrivo tra dieci minuti» (al contatto appena letto) / «rispondi a Anna …»
  async function replyTo(spokenName, text) {
    try {
      let target = null;
      if (spokenName) {
        target = await resolveOneContact(spokenName, "la risposta");
        if (!target) return;
      } else if (lastContext && Date.now() - lastContext.at < CONTEXT_MS) {
        target = { uid: lastContext.uid, name: lastContext.name };
      } else {
        speak("A chi devo rispondere? Dì per esempio: rispondi a Marco.");
        return;
      }
      setContext(target);
      if (text) { await sendDraft(target, text); return; }
      pendingMessage = { stage: "text", uid: target.uid, name: target.name, expiresAt: Date.now() + DRAFT_WAIT_MS };
      speak(`Cosa vuoi rispondere a ${target.name}?`);
    } catch (error) {
      console.error("Risposta vocale:", error);
      speak("Non riesco a rispondere in questo momento.");
    }
  }

  async function searchMessages(query) {
    try {
      const contacts = await window.EnclaveMessaging.listContacts();
      const found = findContactInText(query, contacts);
      const keywords = extractKeywords(found ? found.rest : query);
      if (!keywords.length) { speak("Cosa devo cercare? Dì per esempio: cerca nei messaggi la parola indirizzo."); return; }
      const results = await window.EnclaveInbox.search(found ? found.contact.uid : null, keywords);
      diagnostic("Ricerca messaggi", `${keywords.join(" ")} → ${results.length} risultati`);
      if (!results.length) {
        speak(`Non ho trovato messaggi con ${keywords.join(" e ")}${found ? ` nella chat con ${found.contact.name}` : ""}.`);
        return;
      }
      const spoken = results.slice(0, 2).map(r => `${dayLabel(r.at)} ${speakTime(new Date(r.at))}, ${r.mine ? "hai scritto a" : "ti ha scritto"} ${r.name}: «${clip(r.text, 220)}»`);
      speak(`Ho trovato ${results.length === 5 ? "almeno 5" : results.length} ${results.length === 1 ? "messaggio" : "messaggi"}. ${spoken.join(". Poi ")}.`);
      if (!found) setContext({ uid: results[0].uid, name: results[0].name });
    } catch (error) {
      console.error("Ricerca messaggi:", error);
      speak("Non riesco a cercare nei messaggi in questo momento.");
    }
  }

  // ---- Messaggi programmati e promemoria
  function advanceSchedule(item) {
    item.expiresAt = Date.now() + DRAFT_WAIT_MS;
    pendingSchedule = item;
    if (!item.text) {
      item.stage = "text";
      speak(item.kind === "reminder" ? "Cosa devo ricordarti?" : `Cosa vuoi scrivere a ${item.contact.name}?`);
    } else if (!item.whenMs) {
      item.stage = "when";
      speak(item.kind === "reminder" ? "Quando vuoi che te lo ricordi? Dì per esempio domani alle otto." : "Quando lo invio? Dì per esempio domani alle otto.");
    } else if (item.kind === "message") {
      item.stage = "confirm";
      speak(`Programmo per ${item.contact.name} ${formatWhen(item.whenMs)}: «${clip(item.text, 200)}». Confermi?`);
    } else {
      void commitSchedule(item);
    }
  }

  async function commitSchedule(item) {
    pendingSchedule = null;
    try {
      await window.EnclaveInbox.schedule({
        kind: item.kind,
        contactUid: item.contact?.uid,
        recipientName: item.contact?.name,
        text: item.text,
        whenMs: item.whenMs
      });
      speak(item.kind === "reminder"
        ? `Va bene, te lo ricordo ${formatWhen(item.whenMs)}.`
        : `Fatto, il messaggio per ${item.contact.name} partirà ${formatWhen(item.whenMs)}.`);
    } catch (error) {
      console.error("Programmazione:", error);
      speak("Non sono riuscito a programmarlo. Riprova tra poco.");
    }
  }

  async function startScheduledMessage(spokenName, when, inlineText) {
    try {
      const contact = await resolveOneContact(spokenName, "la richiesta");
      if (!contact) return;
      setContext(contact);
      const text = inlineText ? inlineText.charAt(0).toUpperCase() + inlineText.slice(1) : "";
      advanceSchedule({ kind: "message", contact, text, whenMs: when ? when.ms : 0 });
    } catch (error) {
      console.error("Messaggio programmato:", error);
      speak("Non riesco a leggere i tuoi contatti in questo momento.");
    }
  }

  function startReminder(rest) {
    const when = extractWhen(rest);
    const base = (when ? when.rest : rest).replace(/^(?:di|che|per|da)\s+/, "").trim();
    const text = base ? base.charAt(0).toUpperCase() + base.slice(1) : "";
    advanceSchedule({ kind: "reminder", text, whenMs: when ? when.ms : 0 });
  }

  async function handlePendingSchedule(transcript) {
    const item = pendingSchedule;
    if (!item) return false;
    if (Date.now() > item.expiresAt) { pendingSchedule = null; return false; }
    const spoken = normalize(transcript);
    if (CANCEL_DRAFT.test(spoken)) {
      pendingSchedule = null;
      speak("Va bene, ho annullato.");
      return true;
    }
    if (item.stage === "text") {
      item.text = transcript.replace(/^\s*(?:(?:ehi|ei|hey)[\s,]+)?enclave[\s,:.\-]*/i, "").trim();
      if (!item.text) return true;
      // Se nella frase c'è già l'orario («tra un'ora, compra il pane») lo si usa.
      if (!item.whenMs) {
        const embedded = extractWhen(normalize(item.text));
        if (embedded) { item.whenMs = embedded.ms; if (item.kind === "reminder" && embedded.rest) item.text = embedded.rest.charAt(0).toUpperCase() + embedded.rest.slice(1); }
      }
      advanceSchedule(item);
      return true;
    }
    if (item.stage === "when") {
      const when = extractWhen(spoken);
      if (!when) {
        item.expiresAt = Date.now() + DRAFT_WAIT_MS;
        speak("Non ho capito quando. Dì per esempio domani alle otto, oppure tra venti minuti.");
        return true;
      }
      item.whenMs = when.ms;
      advanceSchedule(item);
      return true;
    }
    if (item.stage === "confirm") {
      if (YES_WORDS.test(spoken)) { await commitSchedule(item); return true; }
      if (/^(?:no|non|stop|basta)\b/.test(spoken)) { pendingSchedule = null; speak("Va bene, non lo programmo."); return true; }
      item.expiresAt = Date.now() + DRAFT_WAIT_MS;
      speak("Dì sì per confermare oppure annulla.");
      return true;
    }
    return false;
  }

  async function listSchedule() {
    try {
      const items = await window.EnclaveInbox.listScheduled();
      if (!items.length) { speak("Non hai promemoria né messaggi programmati."); return; }
      const parts = items.slice(0, 4).map(item => item.kind === "reminder"
        ? `un promemoria ${formatWhen(item.whenMs)}: ${clip(item.text, 120)}`
        : `un messaggio a ${item.recipientName} ${formatWhen(item.whenMs)}`);
      speak(`Hai ${items.length} ${items.length === 1 ? "elemento in programma" : "elementi in programma"}: ${parts.join(". Poi ")}.`);
    } catch (error) {
      console.error("Elenco programmati:", error);
      speak("Non riesco a leggere i tuoi promemoria in questo momento.");
    }
  }

  async function cancelNextScheduled(kind) {
    try {
      const items = (await window.EnclaveInbox.listScheduled()).filter(item => !kind || item.kind === kind);
      if (!items.length) { speak(kind === "reminder" ? "Non hai promemoria da annullare." : kind === "message" ? "Non hai messaggi programmati da annullare." : "Non c'è nulla da annullare."); return; }
      const next = items[0];
      await window.EnclaveInbox.cancelScheduled(next.id);
      speak(next.kind === "reminder"
        ? `Ho annullato il promemoria ${formatWhen(next.whenMs)}.`
        : `Ho annullato il messaggio per ${next.recipientName} previsto ${formatWhen(next.whenMs)}.`);
    } catch (error) {
      console.error("Annullamento programmato:", error);
      speak("Non sono riuscito ad annullarlo.");
    }
  }

  function runLocalCommand(raw) {
    const plainValue = normalize(raw)
      .replace(/\b(per favore|per piacere|grazie)\b/g, " ")
      .replace(/\s+/g, " ").trim();
    const value = canonicalizeCommand(plainValue);

    // ---- Assistente messaggi ----
    if (window.EnclaveInbox && window.EnclaveMessaging) {
      // «cosa mi sono perso» / «ho messaggi non letti»
      if (/^(?:cosa|che cosa) mi sono perso$|^(?:ho|ci sono|c e)\s+(?:dei\s+|nuovi\s+)?messaggi(?:\s+(?:nuovi|non letti))?$|^(?:leggi|dimmi)\s+(?:i\s+)?(?:nuovi\s+)?messaggi(?:\s+non letti)?$|^messaggi non letti$/.test(plainValue)) {
        void readUnread();
        return true;
      }
      // «cosa mi ha scritto Anna» / «leggi i messaggi di Anna»
      const readMatch = plainValue.match(/^(?:(?:cosa|che cosa)\s+(?:mi\s+)?(?:ha|hanno)\s+(?:scritto|mandato|detto)\s+|(?:leggi|leggimi|dimmi)\s+(?:gli\s+)?(?:ultimi\s+)?(?:i\s+)?messaggi\s+(?:di|da)\s+|ultimi messaggi\s+(?:di|da)\s+)(.+)$/);
      if (readMatch) { void readFrom(readMatch[1]); return true; }
      // «riassumi la chat con Anna»
      const summaryMatch = plainValue.match(/^(?:riassumi|riassumimi|fammi un riassunto di)\s+(?:la chat|la conversazione|i messaggi|le chat)\s+(?:con|di|da)\s+(.+)$/);
      if (summaryMatch) { void summarizeChat(summaryMatch[1]); return true; }
      // «rispondi …» / «rispondi a Anna …»
      if (/^(?:rispondi|rispondigli|rispondile)\b/.test(plainValue)) {
        const tail = plainValue.replace(/^(?:rispondi|rispondigli|rispondile)\s*/, "");
        const toNamed = tail.match(/^(?:a|ad)\s+(.+?)(?:\s+(?:dicendo(?:gli|le)?|che dice|con scritto|scrivendo)\s+(.+))?$/);
        if (toNamed) {
          const rawText = toNamed[2] ? rawTail(/(?:dicendo(?:gli|le)?|che dice|con scritto|scrivendo)[\s,:.\-]+(.+)$/i) : "";
          void replyTo(toNamed[1], rawText || toNamed[2] || "");
        } else {
          const rawText = rawTail(/(?:rispondi|rispondigli|rispondile)[\s,:.\-]*(.+)$/i);
          void replyTo("", rawText || tail);
        }
        return true;
      }
      // «cerca nei messaggi …» / «quando Marco mi ha dato l'indirizzo»
      const searchMatch = plainValue.match(/^(?:cerca|cercami|trova)\s+(?:nei|tra i|nelle|nella|tra le)\s+(?:miei\s+)?(?:messaggi|chat|conversazioni)\s*(.*)$/) ||
        plainValue.match(/^quando\s+(.+?\s+(?:mi\s+)?(?:ha|hanno)\s+(?:scritto|detto|mandato|dato|parlato).*)$/);
      if (searchMatch) { void searchMessages(searchMatch[1]); return true; }
      // «ricordami di …»
      const remindMatch = plainValue.match(/^(?:ricordami|ricorda mi|(?:imposta|crea|fammi|metti)\s+un\s+promemoria|promemoria)\s*(.*)$/);
      if (remindMatch) { startReminder(remindMatch[1]); return true; }
      // «programma un messaggio a Marco …»
      const scheduleMatch = plainValue.match(/^(?:programma|pianifica|schedula)\s+(?:un\s+)?messaggio\s+(?:a|ad|per)\s+(.+)$/);
      if (scheduleMatch) {
        const when = extractWhen(scheduleMatch[1]);
        const inline = (when ? when.after : scheduleMatch[1]).match(/(?:^|\s)(?:dicendo(?:gli|le)?|che dice|con scritto|scrivendo)\s+(.+)$/);
        const namePart = (when ? when.before : scheduleMatch[1]).replace(/\s+(?:dicendo(?:gli|le)?|che dice|con scritto|scrivendo)\s+.+$/, "").replace(/\s+(?:per|entro|di|da)$/, "").trim();
        void startScheduledMessage(namePart, when, inline ? inline[1] : (when && when.after ? when.after : ""));
        return true;
      }
      // «quali promemoria ho» / «cosa ho in programma»
      if (/^(?:quali|che)\s+(?:promemoria|messaggi programmati)\s+(?:ho|ci sono)$|^cosa ho in programma$|^(?:mostrami|elenca|dimmi)\s+(?:i\s+)?(?:promemoria|messaggi programmati)$/.test(plainValue)) {
        void listSchedule();
        return true;
      }
      // «annulla il prossimo promemoria»
      const cancelMatch = plainValue.match(/^(?:annulla|cancella|elimina)\s+(?:il\s+)?(?:prossimo\s+)?(promemoria|messaggio programmato)$/);
      if (cancelMatch) { void cancelNextScheduled(cancelMatch[1] === "promemoria" ? "reminder" : "message"); return true; }
    }

    // «chiama Marco»
    const callMatch = plainValue.match(CALL_COMMAND);
    if (callMatch && window.EnclaveAssistant) { void startCall(callMatch[1]); return true; }

    // «cambia il colore delle bolle da rosso a verde»
    if (window.EnclaveAssistant &&
        /\b(?:cambia|cambiare|modifica|modificare|metti|imposta|vorrei|voglio|usa)\b/.test(plainValue) &&
        /\b(?:bolle|bolla|colore dei messaggi|colore della chat)\b/.test(plainValue)) {
      const colorName = pickColorName(plainValue);
      if (!colorName) {
        speak("Quale colore vuoi? Posso usare rosso, arancione, giallo oro, verde, blu, tiffany, viola, rosa, marrone o nero.");
      } else {
        void changeBubbleColor(colorName);
      }
      return true;
    }

    // «modifica il mio nickname da X a Y» (il nome nuovo viene letto dalla trascrizione originale,
    // per non perdere maiuscole e accenti)
    const nicknamePlain = plainValue.match(NICKNAME_COMMAND);
    if (nicknamePlain && window.EnclaveAssistant) {
      // La frase originale può iniziare con «Ehi Enclave…»: il comando si cerca ovunque al suo interno.
      const anywhere = new RegExp(NICKNAME_COMMAND.source.replace(/^\^/, ""), "i");
      const original = String(state.lastTranscript || "").replace(/[.!?]+$/, "").trim().match(anywhere);
      askNicknameChange(original ? original[2] : nicknamePlain[2], original ? original[1] : nicknamePlain[1]);
      return true;
    }

    // «invia messaggio a Marco» / «scrivi a Marco dicendo ciao»
    const sendMatch = plainValue.match(SEND_COMMAND);
    if (sendMatch && window.EnclaveInbox) {
      // «scrivi a Marco domani alle otto buon compleanno» → messaggio programmato
      const scheduled = extractWhen(sendMatch[1]);
      if (scheduled) {
        const namePart = scheduled.before.replace(/\s+(?:per|entro|di|da|dicendo(?:gli|le)?|che dice)$/, "").trim();
        const inlineText = scheduled.after.replace(/^(?:dicendo(?:gli|le)?|che dice|con scritto|scrivendo)\s+/, "");
        void startScheduledMessage(namePart, scheduled, inlineText);
        return true;
      }
    }
    if (sendMatch) {
      const inline = sendMatch[1].match(/^(.+?)\s+(?:dicendo(?:gli|le)?|che dice|scrivendo(?:gli|le)?|con scritto)\s+(.+)$/);
      void startMessageDraft(inline ? inline[1] : sendMatch[1], inline ? inline[2] : "");
      return true;
    }
    // «invia un messaggio» senza dire a chi, oppure una richiesta di invio non capita:
    // meglio chiedere il nome che lasciar rispondere l'IA come se avesse inviato qualcosa.
    const asksHow = /^(?:come|cosa|che|dove|quando|perche|posso|si puo|e possibile)\b/.test(plainValue);
    if (!asksHow && (SEND_WITHOUT_RECIPIENT.test(plainValue) ||
        /\b(?:invia|inviare|manda|mandare|spedisci|scrivi)\b.*\bmes+ag+i\w*\b/.test(plainValue))) {
      speak("A chi vuoi scrivere? Dì per esempio: invia messaggio a Marco.");
      return true;
    }
    // Anche la sola destinazione («chat», «impostazioni», «ricerca utenti», «enclave ai»).
    const wantsNavigation = hasNavigationIntent(value) ||
      /^(?:le |la |il |l |lo )?(?:mie )?(?:chat|conversazioni|impostazioni|ricerca(?: utenti)?|enclave ?(?:a ?i|ai))$/.test(value);

    // Modalità classica / uscita da FUTURE: gestisce anche «apri modalità normale».
    const asksForClassicMode = (/\b(?:modalita\s+(?:normale|classica|tradizionale|standard|base)|mode\s+(?:normale|classica)|classic\s+mode|normal\s+mode)\b/.test(value) &&
      /\b(?:apri|aprimi|aprire|vai|passa|torna|ritorna|attiva|mostra|entra)\b/.test(value)) ||
      /\b(?:torna|ritorna|passa|vai|esci)\b.*\b(?:normale|classica|classic|normal)\b/.test(value);
    const futureModeMention = /\b(?:future(?:\s+mode)?|mode\s+future|fiuciur|fiucciur|fiuccur|fuciur|fiu\s*ciur|futur|futuro)\b/.test(value);
    const asksToCloseFutureMode = futureModeMention &&
      /\b(?:esci|uscire|disattiva|disattivare|chiudi|chiudere|torna|ritorna|passa)\b/.test(value);
    if ((asksForClassicMode || asksToCloseFutureMode) && localStorage.getItem("enclaveFutureMode") === "true") {
      return exitFutureMode();
    }

    const asksToOpenFutureMode = futureModeMention &&
      /\b(?:apri|aprimi|aprire|vai|passa|attiva|attivare|mostra|mostrami|entra|portami)\b/.test(value);
    if (asksToOpenFutureMode) {
      if (localStorage.getItem("enclaveFutureMode") === "true") {
        speak("La modalità Future è già attiva.");
        return true;
      }
      if (window.EnclaveFutureMode?.setEnabled) {
        diagnostic("Apertura modalità Future", "Comando vocale riconosciuto.");
        return window.EnclaveFutureMode.setEnabled(true);
      }
      speak("Non riesco ad aprire la modalità Future in questo momento.");
      return true;
    }

    // «Chiudi impostazioni», «chiudi EnclaveAI», «torna all'orb»…: chiude la vista aperta
    // e riporta all'orb principale.
    const closesView = /\b(?:chiudi|chiudere|chiudimi|esci|uscire)\b/.test(value) &&
      /\b(?:impostazioni|settings|enclave ?(?:a ?i|ai)|assistente|chat|conversazione|conversazioni|ricerca|utenti|messaggi)\b/.test(value) &&
      !/\bfuture\b/.test(value);
    const goesToOrb = /\b(?:torna|ritorna|riporta|riportami|portami|vai)\b/.test(value) &&
      /\b(?:orb\w*|bolla|sfera|menu principale|schermata principale|home|principale)\b/.test(value);
    if (closesView || goesToOrb || /^(?:torna indietro|indietro)$/.test(value)) return goToOrb();

    // Chat/conversazioni: riconosce anche «puoi aprirmi la chat?» e «vai alle chat».
    if (wantsNavigation && !hasSpecificChatTarget(plainValue) &&
        /\b(chat|chats|conversazioni?|messaggi)\b/.test(value)) {
      if (route("chat")) return true;
      return openConversationList();
    }

    if (wantsNavigation && /\b(impostazioni|settaggi|settings)\b/.test(value)) {
      if (isElementOpen(document.getElementById("enclaveSettingsOverlay"))) return true;
      if (route("settings")) return true;
      return returnToHubThen("settings", () => document.getElementById("settingsButton")?.click());
    }

    if (wantsNavigation && /enclave\s*(?:a\s*i|ai|ei\s*ai|ia)\b|enclaveai|assistente\s*(?:ia|intelligente)?/.test(value)) {
      if (isElementOpen(document.getElementById("enclaveAIOverlay"))) return true;
      if (route("ai")) return true;
      return returnToHubThen("ai", () => {
        const aiButton = document.getElementById("enclaveAIQuickButton");
        if (aiButton) aiButton.click();
        else speak("Non riesco a trovare il comando per aprire EnclaveAI.");
      });
    }

    if (wantsNavigation && /\b(ricerca|cerca|utenti|utente|contatti|contatto)\b/.test(value)) {
      if (route("search")) return true;
      returnToHubThen("search", () => document.getElementById("chatSearch")?.focus({ preventScroll: true }));
      return true;
    }

    const search = plainValue.match(/\b(cerca|trova)\s+(.+)$/);
    if (search) {
      if (!route("search")) {
        const searchInput = document.getElementById("chatSearch");
        if (searchInput) searchInput.focus({ preventScroll: true });
      }
      setTimeout(() => {
        const input = document.getElementById("chatSearch");
        if (input) {
          input.value = search[2].toUpperCase();
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }, 180);
      return true;
    }

    if (/\b(torna alla bolla|mostra la bolla|torna al menu|torna alla schermata principale)\b/.test(value)) {
      document.getElementById("enclaveAIClose")?.click();
      document.getElementById("futureReturnButton")?.click();
      return true;
    }
    if (/^(?:aiuto|comandi vocali|(?:che )?cosa (?:puoi|sai|riesci a) fare(?: per me)?|cosa fai|a cosa servi|come (?:ti )?(?:posso )?usar(?:ti|e)|come funzioni)(?: enclave)?$/.test(value)) {
      speak("Posso rispondere alle tue domande e spiegarti come usare Enclave, per esempio come creare un gruppo con il pulsante più o come cercare un utente. Posso anche aprire per te le chat, le impostazioni, la ricerca utenti ed EnclaveAI, e riportarti alla modalità normale. Dimmi pure.");
      return true;
    }
    if (/^(ripeti|ripeti risposta|leggi ultima risposta)$/.test(value) && state.lastAIAnswer) {
      speak(state.lastAIAnswer);
      return true;
    }
    if (/^(non parlare|silenzio|muto)$/.test(value)) {
      window.speechSynthesis.cancel();
      state.speaking = false;
      setOrbState();
      startCaptureLoop();
      return true;
    }
    return false;
  }

  function respondToSocialPhrase(value) {
    const phrase = normalize(value);
    const thanks = new Set([
      "grazie", "grazie mille", "mille grazie", "ti ringrazio",
      "molto gentile", "gentilissimo", "gentilissima",
      "ok grazie", "okay grazie", "va bene grazie", "perfetto grazie",
      "a posto grazie", "tutto chiaro grazie", "sei stato gentile"
    ]);
    const greetings = new Set(["ciao", "salve", "buongiorno", "buonasera", "buonanotte"]);
    const howAreYou = new Set([
      "come stai", "come va", "come stai oggi", "come va oggi",
      "come te la passi", "come ti senti", "tutto bene", "tutto a posto"
    ]);
    if (thanks.has(phrase)) {
      speak("Di nulla! Sono qui quando hai bisogno.");
      return true;
    }
    if (greetings.has(phrase)) {
      const greeting = phrase === "buonanotte" ? "Buonanotte!" :
        phrase === "buongiorno" ? "Buongiorno!" :
        phrase === "buonasera" ? "Buonasera!" :
        phrase === "salve" ? "Salve!" : "Ciao!";
      speak(greeting + " Dimmi pure.");
      return true;
    }
    if (howAreYou.has(phrase)) {
      speak("Sto bene, grazie! E tu come stai?");
      return true;
    }
    return false;
  }

  // Il modello a volte usa il nome dell'assistente come vocativo iniziale
  // («Enclav, …»). In una conversazione vocale naturale lo togliamo, senza
  // alterare eventuali riferimenti a Enclave presenti nel resto della risposta.
  function cleanAssistantReply(value) {
    return String(value || "").trim()
      .replace(/^(?:ehi\s+)?(?:enclave|enclav|encleiv|enclaiv|enclabe|enclaves)\s*[,.:;!—–-]\s*/i, "")
      .trim();
  }

  async function processTranscript(raw, rewritten = false) {
    const transcript = repairTranscript(String(raw || "").trim());
    if (!transcript || !state.enabled || state.busy) return;
    const normalized = normalize(transcript);
    if (!normalized) return;
    if (!rewritten) state.lastTranscript = transcript; // la frase originale conserva maiuscole e accenti
    emit("transcript", { transcript, normalized, source: "cloudflare-whisper" });

    // Bozza di messaggio in corso: la frase è il testo (o l'annullamento).
    if (pendingAction && await handlePendingAction(transcript)) return;
    if (pendingSchedule && await handlePendingSchedule(transcript)) return;
    if (pendingMessage && await handlePendingMessage(transcript)) return;

    // Modalità normale: senza bolla attiva serve «Ehi Enclave»; il resto viene scartato.
    if (state.standby && !miniActive) {
      const located = locateWake(normalized);
      if (!located) {
        diagnostic("Ascolto in attesa", `Nessuna parola di attivazione in «${normalized.slice(0, 80)}»`);
        return;
      }
      // «…ehi Enclave invia messaggio…»: si riparte dal richiamo, scartando ciò che lo precede.
      if (located.text !== normalized) return processTranscript(located.text, true);
      showMini();
      state.inConversation = true;
      state.awaitingWakeWord = false;
      refreshConversationIdleTimer();
    }

    const stopWake = parseWakePrefix(normalized);
    // Con una vista aperta, «chiudi», «chiudile», «esci», «indietro» la chiudono e tornano
    // all'orb (non spengono Voice).
    const bareCommand = canonicalizeCommand(stopWake.matched ? stopWake.remainder : normalized);
    if (anyViewOpen() && /^(?:chiudi(?: tutto| qui| questo| questa)?|esci|torna indietro|indietro|torna)$/.test(bareCommand)) {
      goToOrb();
      return;
    }
    if (STOP.test(normalized) || (stopWake.matched && STOP.test(stopWake.remainder))) {
      // In modalità normale «stop» chiude la bolla e ferma la voce, ma l'ascolto resta attivo.
      if (state.standby) { hideMini(); interruptSpeech(); return; }
      stopVoice("spoken-stop");
      return;
    }

    // Tapping the orb is the explicit activation: the first utterance can be
    // a normal request. The wake phrase remains optional, not mandatory.
    let command = transcript;
    const wake = parseWakePrefix(normalized);

    if (!state.inConversation) {
      if (state.awaitingWakeWord) {
        // After the idle timeout a new turn starts only with the wake phrase.
        if (!wake.matched) {
          diagnostic("In attesa della parola di attivazione", "Pronuncia «Ehi Enclave» per iniziare una nuova conversazione.");
          speak("Per iniziare una nuova conversazione, dì Ehi Enclave.");
          return;
        }
        state.awaitingWakeWord = false;
        state.inConversation = true;
        clearPendingWake();
        refreshConversationIdleTimer();
        command = wake.remainder;
        if (!command) { armWakePrompt(); return; }
      } else {
        if (/^(?:ehi|ei|hey|hei|e)$/.test(normalized)) {
          state.pendingWakeLead = true;
          state.pendingWakeAt = Date.now();
          clearTimeout(state.pendingWakeTimer);
          state.pendingWakeTimer = setTimeout(() => {
            state.pendingWakeTimer = null;
            if (!state.enabled || state.busy || state.speaking) return;
            state.pendingWakeLead = false;
            state.pendingWakeAt = 0;
            speak("Ti ascolto.");
          }, 1200);
          return;
        }

        // The first request after manually/automatically activating Voice can
        // be spoken naturally; the wake phrase is required again after idle.
        state.inConversation = true;
        clearPendingWake();
        refreshConversationIdleTimer();
        if (wake.matched) {
          command = wake.remainder;
          if (!command) { armWakePrompt(); return; }
        }
      }
    } else {
      refreshConversationIdleTimer();
      if (wake.matched) {
        command = wake.remainder;
        if (!command) return;
      }
    }

    // Le formule sociali brevi non devono generare risposte prolisse o ripetere
    // inutilmente il nome dell'assistente tramite il modello.
    if (respondToSocialPhrase(command)) return;

    const compoundAction = /\\b(?:e poi|poi|e dopo|dopodich[eé]|successivamente|inoltre)\\b/i.test(normalize(command)) &&
      /\\b(?:invia|inviare|manda|mandare|scrivi|scrivere|apri|aprire|chiudi|chiudere|crea|creare|programma|pianifica|cerca|mostra|attiva|disattiva)\\b/i.test(normalize(command));
    if (compoundAction) {
      await sendToAI(command);
      return;
    }

    if (runLocalCommand(command)) return;
    if (looksLikeFailedCommand(command)) {
      speak("Non ho capito il comando. Puoi dire: apri chat, apri impostazioni, apri pannello Enclave AI, apri ricerca utenti, chiudi, oppure torna all'orb.");
      return;
    }
    await sendToAI(command);
  }

  async function sendToAI(text) {
    const message = String(text || "").trim();
    if (!message || state.busy || !state.enabled) return false;
    state.busy = true;
    stopCaptureLoop();
    emit("thinking", { active: true, stage: "answer" });
    diagnostic("Invio domanda a EnclaveAI", message.slice(0, 180));
    try {
      if (!window.EnclaveAI?.askFromVoice) throw new Error("Motore EnclaveAI non disponibile.");
      const aiStart = performance.now();
      const rawAnswer = await window.EnclaveAI.askFromVoice(message);
      turn.ai = Math.round(performance.now() - aiStart);
      if (!state.enabled) return false;
      const answer = cleanAssistantReply(rawAnswer);
      if (!answer) throw new Error("EnclaveAI non ha restituito una risposta.");
      state.lastAIAnswer = answer;
      diagnostic("Risposta IA ricevuta", answer.slice(0, 220));
      emit("answer", { answer });
      return speak(answer);
    } catch (error) {
      console.error("[ENCLAVE VOICE][ENCLAVEAI_NVIDIA]", {
        code: error?.code || "ENCLAVEAI_REQUEST_FAILED",
        httpStatus: error?.status || null,
        message: error?.message || String(error)
      }, error);
      state.lastError = error?.message || "ai-send-failed";
      diagnostic("ERRORE IA", state.lastError);
      emit("error", { error: state.lastError, stage: "answer" });
      if (state.enabled) speak(error?.message || "Non riesco a raggiungere Enclave Voice in questo momento. Riprova tra poco.");
      return false;
    } finally {
      state.busy = false;
      emit("thinking", { active: false, stage: "answer" });
      if (state.enabled && !state.speaking) startCaptureLoop();
    }
  }

  async function transcribe(blob, mimeType) {
    if (!window.EnclaveAI?.transcribeFromVoice) throw new Error("Servizio di trascrizione non disponibile.");
    const extension = mimeType.includes("mp4") ? "mp4" : mimeType.includes("ogg") ? "ogg" : mimeType.includes("wav") ? "wav" : "webm";
    return window.EnclaveAI.transcribeFromVoice(blob, `enclave-voice.${extension}`);
  }

  async function handleRecordedAudio(blob, mimeType, duration) {
    if (!state.enabled) return;
    if (!blob || blob.size < 256 || duration < MIN_UTTERANCE_MS) {
      state.lastError = `Registrazione audio non valida (dimensione: ${blob?.size || 0} byte; durata: ${Math.round(duration || 0)} ms).`;
      diagnostic("Registrazione non valida", state.lastError);
      emit("error", { error: state.lastError, stage: "recording-validation" });
      if (state.standby && !miniActive) { scheduleCaptureResume(); return; }
      if (state.enabled) speak("Non ho ricevuto una registrazione audio valida. Riprova parlando un po' più a lungo.");
      return;
    }
    state.busy = true;
    state.listening = false;
    setOrbState();
    emit("thinking", { active: true, stage: "transcription" });
    turn.t0 = performance.now(); turn.stt = 0; turn.ai = 0; turn.tts = 0;
    diagnostic("Invio audio a Whisper", `${blob.size} byte · ${Math.round(duration)} ms · ${mimeType || "MIME sconosciuto"}`);
    try {
      const transcript = await transcribe(blob, mimeType);
      turn.stt = Math.round(performance.now() - turn.t0);
      if (!state.enabled) return;
      state.busy = false;
      diagnostic("Trascrizione completata", transcript ? transcript.slice(0, 220) : "Whisper ha restituito testo vuoto.");
      if (transcript) await processTranscript(transcript);
    } catch (error) {
      console.error("[ENCLAVE VOICE][WHISPER_CLOUDFLARE]", {
        code: error?.code || "WHISPER_TRANSCRIPTION_FAILED",
        httpStatus: error?.status || null,
        message: error?.message || String(error)
      }, error);
      state.lastError = error?.message || "transcription-failed";
      diagnostic("ERRORE TRASCRIZIONE", state.lastError);
      emit("error", { error: state.lastError, stage: "transcription" });
      if (state.enabled && !(state.standby && !miniActive)) speak(error?.message || "Non sono riuscito a trascrivere l'audio. Riprova.");
    } finally {
      state.busy = false;
      emit("thinking", { active: false });
      if (state.enabled && !state.speaking) startCaptureLoop();
    }
  }

  function chooseMimeType() {
    if (!window.MediaRecorder) return "";
    const candidates = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
    return candidates.find(type => MediaRecorder.isTypeSupported?.(type)) || "";
  }

  // ---- Acquisizione PCM con pre-roll ---------------------------------------------------
  function setupPcmTap(context) {
    teardownPcmTap();
    if (!context.createScriptProcessor || !state.source) return;
    try {
      const node = context.createScriptProcessor(2048, 1, 1);
      const mute = context.createGain();
      mute.gain.value = 0;
      const pcm = { node, mute, rate: context.sampleRate, ring: [], ringSamples: 0, active: null, barge: null };
      node.onaudioprocess = event => {
        const copy = new Float32Array(event.inputBuffer.getChannelData(0));
        if (pcm.active) pcm.active.push(copy);
        if (pcm.barge) pcm.barge.push(copy);
        pcm.ring.push(copy);
        pcm.ringSamples += copy.length;
        const maxSamples = pcm.rate * PREROLL_MS / 1000;
        while (pcm.ring.length > 1 && pcm.ringSamples - pcm.ring[0].length >= maxSamples) pcm.ringSamples -= pcm.ring.shift().length;
      };
      state.source.connect(node);
      node.connect(mute);
      mute.connect(context.destination);
      state.pcm = pcm;
    } catch (error) {
      state.pcm = null;
      diagnostic("Acquisizione PCM non disponibile", error?.message || "Uso il registratore del browser.");
    }
  }

  function teardownPcmTap() {
    const pcm = state.pcm;
    state.pcm = null;
    if (!pcm) return;
    try { pcm.node.onaudioprocess = null; pcm.node.disconnect(); pcm.mute.disconnect(); } catch (_) {}
  }

  // PCM → WAV mono 16 kHz 16 bit, normalizzato: formato più affidabile per Whisper.
  function encodeWav(chunks, inputRate, trimTailMs) {
    let total = 0;
    for (const chunk of chunks) total += chunk.length;
    total = Math.max(0, total - Math.round(inputRate * trimTailMs / 1000));
    const merged = new Float32Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      if (offset >= total) break;
      const n = Math.min(chunk.length, total - offset);
      merged.set(chunk.subarray(0, n), offset);
      offset += n;
    }
    const targetRate = 16000, ratio = inputRate / targetRate, outLength = Math.floor(total / ratio);
    const mono = new Float32Array(outLength);
    let peak = 0;
    for (let i = 0; i < outLength; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(total, Math.max(start + 1, Math.floor((i + 1) * ratio)));
      let sum = 0;
      for (let j = start; j < end; j++) sum += merged[j];
      const value = sum / (end - start);
      mono[i] = value;
      if (Math.abs(value) > peak) peak = Math.abs(value);
    }
    const gain = peak > 0.05 ? Math.min(4, 0.9 / peak) : 1;
    const buffer = new ArrayBuffer(44 + outLength * 2);
    const view = new DataView(buffer);
    const writeText = (at, text) => { for (let i = 0; i < text.length; i++) view.setUint8(at + i, text.charCodeAt(i)); };
    writeText(0, "RIFF"); view.setUint32(4, 36 + outLength * 2, true); writeText(8, "WAVE");
    writeText(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, targetRate, true); view.setUint32(28, targetRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    writeText(36, "data"); view.setUint32(40, outLength * 2, true);
    for (let i = 0; i < outLength; i++) {
      const v = Math.max(-1, Math.min(1, mono[i] * gain));
      view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
    }
    return { blob: new Blob([buffer], { type: "audio/wav" }), durationMs: outLength / targetRate * 1000 };
  }

  function beginPcmRecording(now) {
    const pcm = state.pcm;
    pcm.active = pcm.ring.slice();
    const recorder = { state: "recording", pcm: true, stop() { finishPcmRecording(recorder); } };
    state.recorder = recorder;
    state.mimeType = "audio/wav";
    state.chunks = [];
    state.recordingStartedAt = now;
    state.speechStartedAt = now;
    state.silenceStartedAt = 0;
    if (state.inConversation) refreshConversationIdleTimer();
    diagnostic("Registrazione in corso", "PCM con pre-roll: l'attacco della frase non viene perso.");
    setOrbState();
  }

  function finishPcmRecording(recorder) {
    if (recorder.state === "inactive") return;
    recorder.state = "inactive";
    const pcm = state.pcm;
    const chunks = pcm && pcm.active ? pcm.active : [];
    if (pcm) pcm.active = null;
    // Il silenzio finale serve solo a capire che hai finito: se ne conservano 300 ms.
    const silenceMs = state.silenceStartedAt ? performance.now() - state.silenceStartedAt : 0;
    const { blob, durationMs } = encodeWav(chunks, pcm ? pcm.rate : 48000, Math.max(0, silenceMs - 300));
    state.recorder = null;
    state.chunks = [];
    diagnostic("Registrazione conclusa", `${blob.size} byte · ${Math.round(durationMs)} ms · WAV 16 kHz`);
    if (state.enabled) handleRecordedAudio(blob, "audio/wav", durationMs);
  }

  function beginRecording(now) {
    if (!state.stream || state.recorder || state.busy || state.speaking) return;
    if (state.pendingWakeTimer) clearPendingWake();
    if (state.pcm) { beginPcmRecording(now); return; }
    try {
      const mimeType = chooseMimeType();
      // 24 kbps bastano per il parlato e riducono il caricamento verso la trascrizione.
      const recorderOptions = mimeType ? { mimeType, audioBitsPerSecond: 32000 } : { audioBitsPerSecond: 32000 };
      let recorder;
      try { recorder = new MediaRecorder(state.stream, recorderOptions); }
      catch (_) { recorder = mimeType ? new MediaRecorder(state.stream, { mimeType }) : new MediaRecorder(state.stream); }
      state.mimeType = recorder.mimeType || mimeType || "audio/webm";
      state.recorder = recorder;
      state.chunks = [];
      state.recordingStartedAt = now;
      state.speechStartedAt = now;
      if (state.inConversation) refreshConversationIdleTimer();
      diagnostic("Registrazione in corso", `MediaRecorder: ${state.mimeType}`);
      state.silenceStartedAt = 0;
      recorder.onstart = () => diagnostic("Registrazione avviata", `Formato: ${state.mimeType}`);
      recorder.ondataavailable = event => {
        if (event.data?.size) {
          state.chunks.push(event.data);
          emit("recording-data", { chunkBytes: event.data.size, chunks: state.chunks.length });
        }
      };
      recorder.onerror = event => {
        state.lastError = event.error?.message || "recorder-error";
        diagnostic("ERRORE REGISTRATORE", state.lastError);
        emit("error", { error: state.lastError, stage: "recording" });
      };
      recorder.onstop = () => {
        const chunks = state.chunks;
        const blob = new Blob(chunks, { type: state.mimeType });
        const duration = performance.now() - state.recordingStartedAt;
        state.chunks = [];
        state.recorder = null;
        diagnostic("Registrazione conclusa", `${blob.size} byte · ${Math.round(duration)} ms · ${state.mimeType}`);
        if (state.enabled) handleRecordedAudio(blob, state.mimeType, duration);
      };
      recorder.start(100);
      setOrbState();
    } catch (error) {
      state.lastError = error?.message || "recorder-start-failed";
      diagnostic("ERRORE AVVIO REGISTRAZIONE", state.lastError);
      emit("error", { error: state.lastError, stage: "recording-start" });
      throw error;
    }
  }

  function finishRecording() {
    const recorder = state.recorder;
    if (!recorder || recorder.state === "inactive") return;
    diagnostic("Chiusura registrazione", "Attendo i dati finali del microfono…");
    try {
      recorder.stop();
      setTimeout(() => {
        if (state.enabled && state.recorder === recorder && recorder.state === "inactive") {
          diagnostic("Registratore bloccato", "Il browser ha chiuso il microfono ma non ha completato l'evento finale della registrazione.");
        }
      }, 3000);
    } catch (error) {
      state.lastError = error?.message || "recorder-stop-failed";
      diagnostic("ERRORE CHIUSURA REGISTRAZIONE", state.lastError);
      console.warn("MediaRecorder stop:", error);
    }
  }

  function captureFrame() {
    // The callback currently being executed is no longer pending. Reset its
    // handle before every early return so startCaptureLoop() can restart it.
    state.raf = 0;
    if (!state.enabled || !state.analyser || state.busy || state.speaking) return;
    const data = new Uint8Array(state.analyser.fftSize);
    state.analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const sample = (data[i] - 128) / 128;
      sum += sample * sample;
    }
    const rms = Math.sqrt(sum / data.length);
    const now = performance.now();

    // Durante lo standby il browser riconosce la wake phrase: non creare registrazioni
    // e non inviare frammenti di parlato a Whisper prima dell'attivazione.
    if (state.standby && !miniActive && !wakeRecognitionDisabled &&
        (wakeRecognitionActive || wakeRecognitionStarting || wakeRecognitionRestartTimer)) {
      state.speechStartedAt = 0;
      state.raf = requestAnimationFrame(captureFrame);
      return;
    }

    if (!state.recorder) {
      state.noiseFloor = state.noiseFloor * 0.96 + Math.min(rms, 0.04) * 0.04;
      // In attesa di «Ehi Enclave» si carica solo parlato chiaro (meno rumore inviato).
      const waiting = state.standby && !miniActive;
      // La parola di attivazione viene spesso detta piano: abbassiamo la soglia in standby.
      const threshold = Math.max(waiting ? 0.0075 : 0.014, state.noiseFloor * (waiting ? 1.8 : 2.8));
      if (rms > threshold) {
        if (!state.speechStartedAt) state.speechStartedAt = now;
        if (now - state.speechStartedAt >= (waiting ? 70 : 120)) {
          try { beginRecording(now); } catch (_) { stopVoice("recording-error"); }
        }
      } else state.speechStartedAt = 0;
    } else {
      const threshold = Math.max(0.012, state.noiseFloor * 2.2);
      if (rms < threshold) {
        if (!state.silenceStartedAt) state.silenceStartedAt = now;
        const waitingForWake = state.standby && !miniActive;
        if (now - state.silenceStartedAt >= (waitingForWake ? STANDBY_SILENCE_MS : SILENCE_MS)) finishRecording();
      } else state.silenceStartedAt = 0;
      if (now - state.recordingStartedAt >= MAX_UTTERANCE_MS) finishRecording();
    }
    state.raf = requestAnimationFrame(captureFrame);
  }

  function startCaptureLoop() {
    if (!state.enabled || state.busy || state.speaking || !state.stream || !state.analyser || state.raf) return;
    if (state.captureResumeTimer) {
      clearTimeout(state.captureResumeTimer);
      state.captureResumeTimer = null;
    }
    state.listening = true;
    state.speechStartedAt = 0;
    if (state.pcm) { state.pcm.ring = []; state.pcm.ringSamples = 0; }
    setOrbState();
    diagnostic("In ascolto", "Parla normalmente. La frase viene inviata dopo circa 1,8 secondi di silenzio.");
    emit("listening", { active: true });
    state.raf = requestAnimationFrame(captureFrame);
  }

  async function startVoice(options = {}) {
    if (state.enabled) return true;
    // Input audio e sintesi vocale sono capacità indipendenti: l'assenza di
    // speechSynthesis non deve impedire di concedere il microfono o trascrivere.
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !AudioContextClass) {
      hub.classList.add("voice-unavailable-pulse");
      setTimeout(() => hub.classList.remove("voice-unavailable-pulse"), 550);
      const reason = !window.isSecureContext ? "insecure-context" : !navigator.mediaDevices?.getUserMedia ? "microphone-api-unavailable" : !window.MediaRecorder ? "media-recorder-unavailable" : "audio-context-unavailable";
      emit("unavailable", { reason });
      return false;
    }

    // Prime synthesis only when activation came from a real user gesture.
    // FUTURE auto-start may happen during page initialization without a gesture.
    if ((!options.automatic || navigator.userActivation?.isActive === true) && !speechGesturePrimed) {
      // Il listener pointerdown globale potrebbe aver già inizializzato il motore
      // durante lo stesso gesto: non cancellare e ricreare il primer su iOS.
      speechGesturePrimed = true;
      primeSpeechSynthesisFromGesture();
    }

    // Request the browser permission immediately when activation comes from a user gesture (for example, opening FUTURE).
    state.enabled = true;
    state.starting = true;
    state.inConversation = false;
    state.awaitingWakeWord = false;
    state.lastError = "";
    setOrbState();
    try {
      const streamPromise = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      // Attivazione manuale: l'AudioContext nasce dentro il gesto (necessario su iOS Safari).
      // Attivazione automatica (nessun gesto): nasce dopo il permesso, così parte già attivo.
      if (!options.automatic) state.audioContext = new AudioContextClass();
      state.stream = await streamPromise;
      if (!state.enabled) { releaseMicrophone(); return false; }
      state.stream.getAudioTracks().forEach(track => {
        track.addEventListener("ended", () => {
          if (state.enabled && !document.hidden && !callActive()) {
            recoverVoiceSession("Il browser ha terminato la traccia del microfono.");
          }
        }, { once: true });
      });
      if (!state.audioContext || state.audioContext.state === "closed") state.audioContext = new AudioContextClass();
      const context = state.audioContext;
      state.source = context.createMediaStreamSource(state.stream);
      state.analyser = context.createAnalyser();
      state.analyser.fftSize = 2048;
      state.analyser.smoothingTimeConstant = 0.15;
      state.source.connect(state.analyser);
      setupPcmTap(context);

      // L'ascolto inizia appena il contesto audio è attivo, comunque ciò accada
      // (subito, dopo resume() o al primo tocco): nessun attendere bloccante.
      const beginWhenRunning = () => {
        if (state.enabled && state.audioContext === context && context.state === "running" && !state.busy && !state.speaking) startCaptureLoop();
      };
      context.onstatechange = beginWhenRunning;
      if (context.state === "suspended") {
        context.resume().then(beginWhenRunning).catch(error => {
          diagnostic("Audio in attesa di attivazione", error?.message || "Tocca una volta la schermata FUTURE per sbloccare l'audio.");
        });
      }
      diagnostic("Microfono attivo", `AudioContext: ${context.state} · MediaRecorder: disponibile`);
      if (context.state === "running") startCaptureLoop();
      else diagnostic("Microfono pronto", "Tocca una volta la schermata FUTURE per attivare l'ascolto su questo browser.");
      state.starting = false;
      emit("started", { capabilities: { mediaRecorder: true, transcription: true, speechSynthesis: speechAvailable, mimeType: chooseMimeType() || "browser-default" } });
      return true;
    } catch (error) {
      console.error("Enclave Voice microphone:", error);
      state.lastError = error?.name || "microphone-error";
      diagnostic("ERRORE MICROFONO", state.lastError);
      state.starting = false;
      state.enabled = false;
      releaseMicrophone();
      setOrbState();
      emit("error", { error: state.lastError, stage: "microphone-permission" });
      // All'ingresso automatico in Future Mode non si parla: l'orb resta attivabile a mano.
      if (!options.automatic && !options.silentFailure) {
        speak(error?.name === "NotAllowedError" ? "Il browser richiede il permesso del microfono. Tocca l’orb e consenti l’accesso quando richiesto." : "Non riesco ad avviare il microfono. Controlla che sia disponibile e riprova.");
      }
      return false;
    }
  }

  function stopVoice(reason = "manual") {
    state.standby = false;
    stopWakeRecognition();
    wakeRecognitionDisabled = false;
    hideMini();
    state.enabled = false;
    state.starting = false;
    state.inConversation = false;
    state.awaitingWakeWord = false;
    state.busy = false;
    clearPendingWake();
    clearConversationIdleTimer();
    if (state.captureResumeTimer) clearTimeout(state.captureResumeTimer);
    state.captureResumeTimer = null;
    state.speechToken += 1;
    if (state.speechStartTimer) clearTimeout(state.speechStartTimer);
    state.speechStartTimer = null;
    if (state.audioSource) { try { state.audioSource.stop(); } catch (_) {} state.audioSource = null; }
    if (speechAvailable) window.speechSynthesis.cancel();
    state.speaking = false;
    releaseMicrophone();
    setOrbState();
    emit("stopped", { reason });
  }

  function toggleVoice() {
    if (!state.enabled) return startVoice();

    // In automatic Future Mode the microphone is a session-level feature:
    // tapping the orb must never turn off the already active microphone.
    // On mobile it can instead unlock/resume a suspended AudioContext.
    if (autoListenAllowed() && localStorage.getItem("enclaveFutureMode") === "true") {
      if (state.audioContext?.state === "suspended") {
        state.audioContext.resume().then(() => {
          if (state.enabled && !state.busy && !state.speaking) startCaptureLoop();
        }).catch(error => diagnostic("AudioContext sospeso", error?.message || error));
      } else if (!state.busy && !state.speaking && !state.listening) {
        startCaptureLoop();
      }
      return true;
    }

    stopVoice("toggle");
    return false;
  }

  if (orbButton) orbButton.addEventListener("click", toggleVoice);

  // Qualsiasi primo tocco dentro FUTURE sblocca AudioContext e sintesi vocale
  // sui browser mobili che richiedono un'interazione esplicita.
  function handleFutureHubPointerDown(event) {
    if (!state.enabled) {
      // Solo FUTURE può avviare la propria sessione con un tocco sullo sfondo.
      if (autoListenAllowed() && localStorage.getItem("enclaveFutureMode") === "true" &&
          hub.classList.contains("is-voice-ready") &&
          !(orbButton && (event.target === orbButton || orbButton.contains(event.target)))) {
        startVoice();
      }
      return;
    }
    if (state.audioContext?.state === "suspended") {
      state.audioContext.resume()
        .then(() => {
          if (state.enabled && !state.busy && !state.speaking) startCaptureLoop();
        })
        .catch(error => diagnostic("AudioContext sospeso", error?.message || error));
    }
    if (!state.speechPrimed) primeSpeechSynthesisFromGesture();
  }

  function resumeVoiceAfterForeground(source) {
    if (document.hidden) return;
    setTimeout(() => {
      if (document.hidden) return;
      if (autoListenAllowed() && localStorage.getItem("enclaveFutureMode") !== "true") {
        diagnostic("Standby: ripresa in primo piano", source);
        superviseStandby();
      } else if (!state.enabled) {
        scheduleAutoStart();
      }
    }, 250);
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && state.enabled) {
      // In background fermiamo il microfono per privacy e limiti del browser.
      stopVoice("page-hidden");
      return;
    }
    if (!document.hidden) resumeVoiceAfterForeground("visibilitychange");
  });

  // Safari/iOS può ripristinare una pagina sospesa senza un normale ciclo
  // visibilitychange. pageshow e focus coprono il ritorno da PWA/app switch.
  window.addEventListener("pageshow", () => resumeVoiceAfterForeground("pageshow"));
  window.addEventListener("focus", () => resumeVoiceAfterForeground("focus"));

  document.addEventListener("enclave:future-mode-change", event => {
    if (event.detail?.enabled) {
      // L'attivazione FUTURE avvia automaticamente la sessione microfono.
      // Parte solo a orb completa: se non lo è ancora, ci pensa l'osservatore dell'hub.
      // Entrando in Future Mode l'ascolto in modalità normale lascia il posto alla sessione piena.
      if (state.standby) stopStandby();
      scheduleAutoStart();
    } else {
      stopVoice("future-mode-disabled");
    }
  });

  // FUTURE è opzionale per la modalità normale: colleghiamo il suo hub solo quando
  // esiste. La sessione mini-orb e lo standby funzionano anche senza questo elemento.
  let futureHubClassObserver = null;
  function bindFutureHub(nextHub) {
    if (!nextHub || boundFutureHub === nextHub) return;
    hub = nextHub;
    boundFutureHub = nextHub;
    hub.addEventListener("pointerdown", handleFutureHubPointerDown, { capture: true, passive: true });
    if (futureHubClassObserver) futureHubClassObserver.disconnect();
    futureHubClassObserver = new MutationObserver(() => {
      if (!state.enabled && hub.classList.contains("is-voice-ready")) scheduleAutoStart();
    });
    futureHubClassObserver.observe(hub, { attributes: true, attributeFilter: ["class"] });
    scheduleAutoStart();
  }

  if (document.getElementById("futureHub")) {
    bindFutureHub(document.getElementById("futureHub"));
  } else {
    const futureHubCreationObserver = new MutationObserver(() => {
      const futureHub = document.getElementById("futureHub");
      if (!futureHub) return;
      futureHubCreationObserver.disconnect();
      bindFutureHub(futureHub);
    });
    futureHubCreationObserver.observe(document.documentElement || document, { childList: true, subtree: true });
  }

  // Se l'app viene aperta con FUTURE già selezionata, avvia Voice all'ingresso.
  scheduleAutoStart();

  // Il consenso viene letto dal profilo dopo il login o confermato nella schermata
  // informativa: se Future Mode è già aperto, tenta ora l'avvio automatico.
  document.addEventListener("enclave:voice-consent-change", event => {
    if (event.detail?.granted === true) scheduleAutoStart();
  });

  window.EnclaveVoice = Object.freeze({
    speak,
    start: startVoice,
    // Chiamato sincronicamente dal pulsante di conferma privacy: conserva il gesto utente
    // necessario a iOS per richiedere il microfono e inizializzare la sintesi vocale.
    activateFromConsentGesture: () => startStandby({ fromUserGesture: true }),
    stop: stopVoice,
    toggle: toggleVoice,
    get isListening() { return state.listening; },
    get isActive() { return state.enabled; },
    get isInConversation() { return state.inConversation; },
    get isBusy() { return state.busy; },
    get lastTranscript() { return state.lastTranscript; },
    get lastError() { return state.lastError; },
    get capabilities() {
      return { mediaRecorder: !!window.MediaRecorder, transcription: !!window.EnclaveAI?.transcribeFromVoice, speechSynthesis: speechAvailable, remoteTTS: false, localBrowserTTS: speechAvailable, secureContext: !!window.isSecureContext };
    }
  });
  }

  // Inizializza subito Enclave Voice: la modalità normale non aspetta FUTURE.
  // L'eventuale hub FUTURE viene collegato in modo indipendente più avanti.
  initializeEnclaveVoice();
})();
