/**
 * Enclave Voice v2 — independent transport client.
 *
 * Push-to-talk foundation: microphone capture -> Gateway Whisper -> shared AI Core
 * -> browser speech synthesis. No EnclaveAI panel, legacy Voice Worker, or orb
 * implementation is required by this module.
 */
export class EnclaveVoiceClient extends EventTarget {
  constructor({ auth, agent, endpoint = "https://enclave-ai-gateway.gpvyw7wnf8.workers.dev" } = {}) {
    super();
    if (!auth || !agent || typeof agent.run !== "function") throw new TypeError("EnclaveVoiceClient requires auth and an EnclaveAIAgent.");
    this.auth = auth;
    this.agent = agent;
    this.endpoint = endpoint.replace(/\/+$/, "");
    this.state = "idle";
    this.stream = null;
    this.recorder = null;
    this.chunks = [];
    this.busy = false;
    this.session = 0;
  }

  emitState(state, detail = {}) {
    this.state = state;
    this.dispatchEvent(new CustomEvent("statechange", { detail: { state, ...detail } }));
    document.dispatchEvent(new CustomEvent("enclave:voice-state", { detail: { state, ...detail } }));
    const orbState = state === "listening" ? "listening"
      : state === "thinking" || state === "transcribing" ? "thinking"
      : state === "speaking" ? "speaking" : "idle";
    document.dispatchEvent(new CustomEvent("enclave:mini-orb-state", { detail: { state: orbState } }));
    document.dispatchEvent(new CustomEvent("enclave:mini-orb", { detail: { show: state !== "idle" && state !== "error" } }));
  }

  async startRecording() {
    if (this.busy || this.recorder?.state === "recording") return false;
    const user = this.auth.currentUser;
    if (!user || !user.emailVerified) throw this.fail("AUTH_REQUIRED", "Accedi a Enclave con un account verificato.");
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      throw this.fail("MICROPHONE_UNSUPPORTED", "Questo browser non supporta la registrazione vocale richiesta.");
    }

    const currentSession = ++this.session;
    this.emitState("requesting-permission");
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      if (currentSession !== this.session) {
        this.stream.getTracks().forEach(track => track.stop());
        return false;
      }
      const mimeType = this.chooseMimeType();
      this.recorder = mimeType ? new MediaRecorder(this.stream, { mimeType }) : new MediaRecorder(this.stream);
      this.chunks = [];
      this.recorder.addEventListener("dataavailable", event => {
        if (event.data?.size) this.chunks.push(event.data);
      });
      this.recorder.addEventListener("stop", () => {
        const blob = new Blob(this.chunks, { type: this.recorder?.mimeType || "audio/webm" });
        this.releaseMicrophone();
        void this.processRecording(blob, currentSession);
      }, { once: true });
      this.recorder.start(250);
      this.emitState("listening");
      return true;
    } catch (error) {
      this.releaseMicrophone();
      this.emitState("error", { code: error.code || "MICROPHONE_START_FAILED", message: error.message });
      throw error;
    }
  }

  async stopRecording() {
    if (this.recorder?.state !== "recording") return false;
    this.emitState("transcribing");
    this.recorder.stop();
    return true;
  }

  async toggleRecording() {
    return this.recorder?.state === "recording" ? this.stopRecording() : this.startRecording();
  }

  stop() {
    this.session += 1;
    if (this.recorder?.state === "recording") {
      this.recorder.onstop = null;
      try { this.recorder.stop(); } catch (_) {}
    }
    this.releaseMicrophone();
    this.cancelSpeech();
    this.busy = false;
    this.emitState("idle");
  }

  chooseMimeType() {
    if (!window.MediaRecorder?.isTypeSupported) return "";
    return ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"]
      .find(type => MediaRecorder.isTypeSupported(type)) || "";
  }

  releaseMicrophone() {
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    this.recorder = null;
  }

  async processRecording(blob, session) {
    if (session !== this.session || !blob || blob.size < 256) {
      if (session === this.session) this.emitState("error", { code: "INVALID_AUDIO", message: "Registrazione troppo breve." });
      return;
    }
    this.busy = true;
    try {
      this.emitState("transcribing");
      const transcript = await this.transcribe(blob);
      if (session !== this.session) return;
      this.dispatchEvent(new CustomEvent("transcript", { detail: { transcript } }));
      document.dispatchEvent(new CustomEvent("enclave:voice-transcript", { detail: { transcript } }));

      this.emitState("thinking");
      const result = await this.agent.run(transcript, { mode: "voice" });
      if (session !== this.session) return;
      this.dispatchEvent(new CustomEvent("answer", { detail: result }));
      document.dispatchEvent(new CustomEvent("enclave:voice-answer", { detail: result }));
      await this.speak(result.answer, session);
    } catch (error) {
      if (session === this.session) {
        this.emitState("error", { code: error.code || "VOICE_REQUEST_FAILED", message: error.message || "Errore durante la richiesta vocale." });
        this.dispatchEvent(new CustomEvent("error", { detail: { code: error.code, message: error.message } }));
        document.dispatchEvent(new CustomEvent("enclave:voice-error", { detail: { code: error.code, message: error.message } }));
      }
    } finally {
      this.busy = false;
      if (session === this.session && this.state !== "speaking") this.emitState("idle");
    }
  }

  async transcribe(blob) {
    const user = this.auth.currentUser;
    if (!user || !user.emailVerified) throw this.fail("AUTH_REQUIRED", "Accedi a Enclave con un account verificato.");
    if (blob.size > 8 * 1024 * 1024) throw this.fail("AUDIO_TOO_LARGE", "Registrazione troppo grande. Prova con una frase più breve.");
    const idToken = await user.getIdToken();
    const form = new FormData();
    const extension = blob.type.includes("mp4") ? "mp4" : blob.type.includes("ogg") ? "ogg" : "webm";
    form.append("audio", blob, `enclave-voice.${extension}`);
    const response = await fetch(`${this.endpoint}/v1/transcribe`, {
      method: "POST",
      headers: { "Authorization": `Bearer ${idToken}` },
      body: form
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw this.fail(result.code || `TRANSCRIPTION_HTTP_${response.status}`, result.error || "Trascrizione non disponibile.", response.status);
    if (typeof result.transcript !== "string" || !result.transcript.trim()) {
      throw this.fail("EMPTY_TRANSCRIPT", "Non ho riconosciuto parole nell'audio.");
    }
    return result.transcript.trim();
  }

  async speak(text, session) {
    if (!("speechSynthesis" in window) || !window.SpeechSynthesisUtterance) {
      this.emitState("idle", { answerText: text });
      return;
    }
    this.cancelSpeech();
    const utterance = new SpeechSynthesisUtterance(String(text || ""));
    utterance.lang = "it-IT";
    const italian = speechSynthesis.getVoices().find(voice => /^it(?:-|$)/i.test(voice.lang));
    if (italian) utterance.voice = italian;
    utterance.onstart = () => { if (session === this.session) this.emitState("speaking"); };
    utterance.onend = () => { if (session === this.session) this.emitState("idle"); };
    utterance.onerror = () => { if (session === this.session) this.emitState("idle"); };
    speechSynthesis.speak(utterance);
  }

  cancelSpeech() {
    try { window.speechSynthesis?.cancel(); } catch (_) {}
  }

  fail(code, message, status = null) {
    const error = new Error(message);
    error.code = code;
    error.status = status;
    return error;
  }
}
