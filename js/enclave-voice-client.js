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
    this.audioContext = null;
    this.analyser = null;
    this.vadFrame = 0;
    this.vadData = null;
    this.vadStartedAt = 0;
    this.vadSpeechStartedAt = 0;
    this.vadSilenceStartedAt = 0;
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
      void this.startSilenceDetection(currentSession);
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
    if (["requesting-permission", "transcribing", "thinking"].includes(this.state)) return false;
    if (this.recorder?.state === "recording") return this.stopRecording();
    if (this.state === "speaking") {
      this.cancelSpeech();
      this.emitState("idle");
      this.busy = false;
      return true;
    }
    return this.startRecording();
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

  async startSilenceDetection(session) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass || !this.stream) return;
    try {
      this.audioContext = new AudioContextClass();
      await this.audioContext.resume();
      if (session !== this.session || !this.stream) return;
      const source = this.audioContext.createMediaStreamSource(this.stream);
      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 1024;
      source.connect(this.analyser);
      this.vadData = new Float32Array(this.analyser.fftSize);
      this.vadStartedAt = Date.now();
      this.vadSpeechStartedAt = 0;
      this.vadSilenceStartedAt = 0;

      const inspect = () => {
        this.vadFrame = 0;
        if (session !== this.session || this.recorder?.state !== "recording" || !this.analyser) return;
        this.analyser.getFloatTimeDomainData(this.vadData);
        let energy = 0;
        for (let i = 0; i < this.vadData.length; i++) energy += this.vadData[i] * this.vadData[i];
        const rms = Math.sqrt(energy / this.vadData.length);
        const now = Date.now();
        if (rms > 0.012) {
          if (!this.vadSpeechStartedAt) this.vadSpeechStartedAt = now;
          this.vadSilenceStartedAt = 0;
        } else if (this.vadSpeechStartedAt) {
          if (!this.vadSilenceStartedAt) this.vadSilenceStartedAt = now;
          if (now - this.vadSilenceStartedAt >= 1450) {
            void this.stopRecording();
            return;
          }
        }
        if (!this.vadSpeechStartedAt && now - this.vadStartedAt >= 8000) {
          this.emitState("error", { code: "NO_SPEECH", message: "Non ho rilevato una richiesta vocale. Riprova." });
          void this.stopRecording();
          return;
        }
        if (now - this.vadStartedAt >= 30000) {
          void this.stopRecording();
          return;
        }
        this.vadFrame = requestAnimationFrame(inspect);
      };
      this.vadFrame = requestAnimationFrame(inspect);
    } catch (error) {
      // If Web Audio is unavailable, the user can still stop the recording manually.
      console.warn("Enclave Voice VAD unavailable; using manual stop:", error);
    }
  }

  releaseMicrophone() {
    if (this.vadFrame) cancelAnimationFrame(this.vadFrame);
    this.vadFrame = 0;
    this.analyser = null;
    this.vadData = null;
    if (this.audioContext) {
      try { void this.audioContext.close(); } catch (_) {}
    }
    this.audioContext = null;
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
      await this.processTranscript(transcript, session);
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

  async acceptTranscript(text) {
    const session = ++this.session;
    try {
      return await this.processTranscript(text, session);
    } catch (error) {
      if (session === this.session) this.emitState("error", { code: error.code || "VOICE_REQUEST_FAILED", message: error.message });
      throw error;
    } finally {
      if (session === this.session && this.state !== "speaking") this.emitState("idle");
    }
  }

  async processTranscript(text, session) {
    const transcript = typeof text === "string" ? text.trim().slice(0, 4000) : "";
    if (!transcript) throw this.fail("EMPTY_TRANSCRIPT", "Non ho ricevuto una richiesta vocale valida.");
    this.busy = true;
    try {
      this.dispatchEvent(new CustomEvent("transcript", { detail: { transcript } }));
      document.dispatchEvent(new CustomEvent("enclave:voice-transcript", { detail: { transcript } }));
      this.emitState("thinking");
      const result = await this.agent.run(transcript, { mode: "voice" });
      if (session !== this.session) return null;
      this.dispatchEvent(new CustomEvent("answer", { detail: result }));
      document.dispatchEvent(new CustomEvent("enclave:voice-answer", { detail: result }));
      await this.speak(result.answer, session);
      return result;
    } finally {
      this.busy = false;
    }
  }

  async transcribe(blob) {
    const user = this.auth.currentUser;
    if (!user || !user.emailVerified) throw this.fail("AUTH_REQUIRED", "Accedi a Enclave con un account verificato.");
    if (blob.size > 8 * 1024 * 1024) throw this.fail("AUDIO_TOO_LARGE", "Registrazione troppo grande. Prova con una frase più breve.");
    const idToken = await user.getIdToken(true);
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
    await new Promise(resolve => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (session === this.session) this.emitState("idle");
        resolve();
      };
      utterance.onstart = () => { if (session === this.session) this.emitState("speaking"); };
      utterance.onend = finish;
      utterance.onerror = finish;
      speechSynthesis.speak(utterance);
      window.setTimeout(finish, Math.max(10000, String(text || "").length * 110));
    });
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
