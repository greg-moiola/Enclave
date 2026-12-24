/**
 * Enclave Voice UI adapter v2.
 * Reuses the existing Future Mode button and mini-orb artwork.
 * Wake-word recognition is optional and enabled only by the user's saved consent.
 */
(() => {
  "use strict";

  const voice = window.EnclaveVoiceV2;
  if (!voice) {
    console.error("Enclave Voice v2: client non inizializzato.");
    return;
  }

  let recognition = null;
  let wakeEnabled = false;
  let wakeSuspended = false;
  let restartTimer = 0;

  const autoStandbyAllowed = () => window.EnclaveLegal?.voiceAutoListenAllowed === true;
  const isFutureMode = () => {
    try { return localStorage.getItem("enclaveFutureMode") === "true"; }
    catch (_) { return false; }
  };
  const busyStates = new Set(["requesting-permission", "listening", "transcribing", "thinking", "speaking"]);

  function isCallActive() {
    const overlay = document.getElementById("voiceCallOverlay");
    return !!overlay && !overlay.classList.contains("hidden");
  }

  function showStandbyOrb() {
    if (!autoStandbyAllowed() || document.hidden || isCallActive() || isFutureMode()) {
      document.dispatchEvent(new CustomEvent("enclave:mini-orb", { detail: { show: false } }));
      return;
    }
    document.dispatchEvent(new CustomEvent("enclave:mini-orb", { detail: { show: true } }));
    document.dispatchEvent(new CustomEvent("enclave:mini-orb-state", { detail: { state: "listening" } }));
  }

  function reportError(error) {
    const detail = {
      code: error?.code || "VOICE_UI_ERROR",
      message: error?.message || "Enclave Voice non è disponibile."
    };
    console.error("Enclave Voice v2:", detail);
    document.dispatchEvent(new CustomEvent("enclave:voice-error", { detail }));
  }

  function suspendWakeRecognition() {
    wakeSuspended = true;
    if (restartTimer) window.clearTimeout(restartTimer);
    restartTimer = 0;
    try { recognition?.stop(); } catch (_) {}
  }

  function scheduleWakeRestart(delay = 600) {
    if (restartTimer) window.clearTimeout(restartTimer);
    restartTimer = window.setTimeout(() => {
      restartTimer = 0;
      startWakeRecognition();
    }, delay);
  }

  function startWakeRecognition({ fromConsentGesture = false } = {}) {
    if (!wakeEnabled || (!fromConsentGesture && !autoStandbyAllowed()) || document.hidden || isCallActive()) return false;
    if (busyStates.has(voice.state)) return false;
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      showStandbyOrb();
      return false;
    }
    if (recognition) {
      try { recognition.stop(); } catch (_) {}
      recognition = null;
    }

    try {
      const instance = new Recognition();
      recognition = instance;
      instance.lang = "it-IT";
      instance.continuous = true;
      instance.interimResults = true;
      instance.maxAlternatives = 1;

      instance.onresult = event => {
        for (let index = event.resultIndex; index < event.results.length; index++) {
          const result = event.results[index];
          if (!result?.isFinal) continue;
          const transcript = String(result[0]?.transcript || "").trim();
          if (!transcript) continue;

          // In Future Mode the active orb is the wake surface: natural speech
          // is interpreted directly, without requiring "Ehi Enclave".
          if (isFutureMode()) {
            suspendWakeRecognition();
            void voice.acceptTranscript(transcript).catch(reportError);
            break;
          }

          const match = transcript.match(/(?:ehi|hey)[\s,.:;!?-]+en[\s-]?clave\b[\s,.:;!?-]*(.*)$/i);
          if (!match) continue;

          suspendWakeRecognition();
          const command = match[1].trim();
          if (command) {
            void voice.acceptTranscript(command).catch(reportError);
          } else {
            window.setTimeout(() => {
              if (wakeEnabled && !document.hidden && !isCallActive()) {
                void voice.startRecording().catch(reportError);
              }
            }, 300);
          }
          break;
        }
      };

      instance.onerror = event => {
        if (event.error === "not-allowed" || event.error === "service-not-allowed") {
          wakeEnabled = false;
          reportError({ code: "WAKE_PERMISSION_DENIED", message: "Il browser non consente il riconoscimento della parola di attivazione. Puoi usare il pulsante di Future Mode." });
        }
      };

      instance.onend = () => {
        if (recognition === instance) recognition = null;
        if (wakeEnabled && !wakeSuspended && voice.state === "idle") scheduleWakeRestart(700);
      };

      instance.start();
      showStandbyOrb();
      return true;
    } catch (error) {
      recognition = null;
      showStandbyOrb();
      return false;
    }
  }

  function resumeWakeRecognition() {
    if (!autoStandbyAllowed() || document.hidden || isCallActive()) return;
    wakeEnabled = true;
    wakeSuspended = false;
    if (!recognition && !restartTimer) scheduleWakeRestart(450);
    showStandbyOrb();
  }

  function stopWakeRecognition(disable = false) {
    if (disable) {
      wakeEnabled = false;
      wakeSuspended = true;
    }
    if (restartTimer) window.clearTimeout(restartTimer);
    restartTimer = 0;
    try { recognition?.stop(); } catch (_) {}
    recognition = null;
  }

  async function toggleVoice() {
    if (isCallActive()) {
      reportError({ code: "VOICE_PAUSED_DURING_CALL", message: "Enclave Voice è in pausa durante una chiamata." });
      return;
    }
    suspendWakeRecognition();
    try {
      await voice.toggleRecording();
    } catch (error) {
      reportError(error);
    }
  }

  function bindFutureButton(button) {
    if (!button || button.dataset.enclaveVoiceBound === "true") return;
    button.dataset.enclaveVoiceBound = "true";
    button.addEventListener("click", event => {
      event.preventDefault();
      void toggleVoice();
    });
  }

  function bindMiniOrb(orb) {
    if (!orb || orb.dataset.enclaveVoiceBound === "true") return;
    orb.dataset.enclaveVoiceBound = "true";
    orb.style.pointerEvents = "auto";
    orb.style.cursor = "pointer";
    orb.setAttribute("aria-hidden", "false");
    orb.setAttribute("role", "button");
    orb.setAttribute("tabindex", "0");
    orb.setAttribute("aria-label", "Attiva o interrompi Enclave Voice");
    const toggle = event => {
      event?.preventDefault?.();
      void toggleVoice();
    };
    orb.addEventListener("click", toggle);
    orb.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") toggle(event);
    });
  }

  function syncControls(state) {
    const button = document.getElementById("futureVoiceButton");
    if (button) {
      const recording = state === "listening";
      button.classList.toggle("is-listening", recording);
      button.setAttribute("aria-label", recording ? "Interrompi Enclave Voice" : "Attiva Enclave Voice");
      button.setAttribute("aria-pressed", recording ? "true" : "false");
    }

    const futureHub = document.getElementById("futureHub");
    futureHub?.classList.toggle("is-speaking", state === "speaking");

    if (state === "idle") {
      wakeSuspended = false;
      if (autoStandbyAllowed() && !isCallActive()) {
        showStandbyOrb();
        scheduleWakeRestart(500);
      }
    }
  }

  document.addEventListener("enclave:voice-state", event => {
    syncControls(event.detail?.state || "idle");
  });

  document.addEventListener("enclave:future-mode-change", event => {
    if (!autoStandbyAllowed()) return;
    if (event.detail?.enabled) {
      document.dispatchEvent(new CustomEvent("enclave:mini-orb", { detail: { show: false } }));
    } else {
      showStandbyOrb();
    }
    resumeWakeRecognition();
  });

  document.addEventListener("enclave:voice-consent-change", event => {
    if (event.detail?.granted === true) {
      wakeEnabled = true;
      resumeWakeRecognition();
    } else {
      stopWakeRecognition(true);
      document.dispatchEvent(new CustomEvent("enclave:mini-orb", { detail: { show: false } }));
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopWakeRecognition();
      if (voice.state === "listening") void voice.stopRecording();
    } else {
      resumeWakeRecognition();
    }
  });

  const callObserver = new MutationObserver(() => {
    if (isCallActive()) {
      stopWakeRecognition();
      document.dispatchEvent(new CustomEvent("enclave:mini-orb", { detail: { show: false } }));
    } else if (autoStandbyAllowed() && voice.state === "idle") {
      resumeWakeRecognition();
    }
  });

  function bindCallOverlay() {
    const overlay = document.getElementById("voiceCallOverlay");
    if (overlay && overlay.dataset.enclaveVoiceObserved !== "true") {
      overlay.dataset.enclaveVoiceObserved = "true";
      callObserver.observe(overlay, { attributes: true, attributeFilter: ["class"] });
    }
  }

  const observer = new MutationObserver(() => {
    bindFutureButton(document.getElementById("futureVoiceButton"));
    bindMiniOrb(document.getElementById("enclaveMiniOrb"));
    bindCallOverlay();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  // Compatibilità con il flusso di consenso già presente: l'avvio del
  // riconoscimento viene richiesto direttamente dal gesto esplicito dell'utente.
  window.EnclaveVoice = Object.freeze({
    activateFromConsentGesture() {
      wakeEnabled = true;
      wakeSuspended = false;
      return startWakeRecognition({ fromConsentGesture: true });
    },
    stop() {
      stopWakeRecognition(true);
      voice.stop();
      document.dispatchEvent(new CustomEvent("enclave:mini-orb", { detail: { show: false } }));
    }
  });

  bindFutureButton(document.getElementById("futureVoiceButton"));
  bindMiniOrb(document.getElementById("enclaveMiniOrb"));
  bindCallOverlay();
  if (autoStandbyAllowed()) resumeWakeRecognition();
})();
