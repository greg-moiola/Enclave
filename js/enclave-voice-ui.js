/**
 * Enclave Voice UI adapter v2.
 * Keeps the existing Future Mode button and mini-orb artwork; this file only
 * connects those visual controls to the new independent Voice client.
 */
(() => {
  "use strict";

  const voice = window.EnclaveVoiceV2;
  if (!voice) {
    console.error("Enclave Voice v2: client non inizializzato.");
    return;
  }

  const autoStandbyAllowed = () => window.EnclaveLegal?.voiceAutoListenAllowed === true;
  const busyStates = new Set(["requesting-permission", "transcribing", "thinking", "speaking"]);

  function showStandbyOrb() {
    if (!autoStandbyAllowed() || document.hidden) return;
    document.dispatchEvent(new CustomEvent("enclave:mini-orb-state", { detail: { state: "listening" } }));
    document.dispatchEvent(new CustomEvent("enclave:mini-orb", { detail: { show: true } }));
  }

  function bindFutureButton(button) {
    if (!button || button.dataset.enclaveVoiceBound === "true") return;
    button.dataset.enclaveVoiceBound = "true";
    button.addEventListener("click", async event => {
      event.preventDefault();
      if (busyStates.has(voice.state)) return;
      try {
        await voice.toggleRecording();
      } catch (error) {
        reportError(error);
      }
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
    const toggle = async event => {
      event?.preventDefault?.();
      if (busyStates.has(voice.state)) return;
      try {
        await voice.toggleRecording();
      } catch (error) {
        reportError(error);
      }
    };
    orb.addEventListener("click", toggle);
    orb.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") void toggle(event);
    });
  }

  function reportError(error) {
    const detail = {
      code: error?.code || "VOICE_UI_ERROR",
      message: error?.message || "Enclave Voice non è disponibile."
    };
    console.error("Enclave Voice v2:", detail);
    document.dispatchEvent(new CustomEvent("enclave:voice-error", { detail }));
  }

  function syncControls(state) {
    const button = document.getElementById("futureVoiceButton");
    if (button) {
      const recording = state === "listening";
      button.classList.toggle("is-listening", recording);
      button.setAttribute("aria-label", recording ? "Interrompi Enclave Voice" : "Attiva Enclave Voice");
      button.setAttribute("aria-pressed", recording ? "true" : "false");
    }
    if (state === "idle") {
      window.setTimeout(showStandbyOrb, 350);
    }
  }

  document.addEventListener("enclave:voice-state", event => {
    syncControls(event.detail?.state || "idle");
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && voice.state === "listening") {
      void voice.stopRecording();
    } else if (!document.hidden) {
      showStandbyOrb();
    }
  });

  const observer = new MutationObserver(() => {
    bindFutureButton(document.getElementById("futureVoiceButton"));
    bindMiniOrb(document.getElementById("enclaveMiniOrb"));
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  bindFutureButton(document.getElementById("futureVoiceButton"));
  bindMiniOrb(document.getElementById("enclaveMiniOrb"));
  showStandbyOrb();
})();
