/* EnclaveVoice — interfaccia vocale per il runtime EnclaveAI condiviso. */
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js";
import { auth } from "./firebase.js";

(() => {
  "use strict";
  if (window.__enclaveVoiceInitialized) return;
  window.__enclaveVoiceInitialized = true;

  const STYLE_ID = "enclaveVoiceOverlay";
  const CONSENT_KEY = "enclaveVoiceConsent_v1";
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let overlay, statusNode, transcriptNode, orb, startButton, pauseButton, interruptButton;
  let enabled = false, paused = false, busy = false, session = 0;
  let recognition = null, pendingCommand = "", history = [];
  let activeMode = "wake";

  const normalize = value => String(value || "").toLocaleLowerCase("it")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

  function wakeMatch(value) {
    const text = normalize(value);
    const match = text.match(/\b(?:ehi|hey|ei|hei|e)\s*(?:enclave|en clave|enclav)\b/i);
    if (!match) return null;
    return text.slice(match.index + match[0].length).trim();
  }

  function setState(state, message) {
    if (!overlay) return;
    overlay.dataset.state = state;
    statusNode.textContent = message;
    orb.classList.toggle("is-listening", state === "wake" || state === "command");
    orb.classList.toggle("is-thinking", state === "thinking");
    orb.classList.toggle("is-speaking", state === "speaking");
    pauseButton.textContent = paused ? "Riprendi ascolto" : "Pausa";
    pauseButton.setAttribute("aria-label", paused ? "Riprendi ascolto" : "Metti in pausa");
  }

  function createUI() {
    if (overlay) return;
    overlay = document.createElement("section");
    overlay.id = STYLE_ID;
    overlay.className = "enclave-voice-overlay";
    overlay.hidden = true;
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "enclaveVoiceTitle");
    overlay.innerHTML = `
      <div class="enclave-voice-panel">
        <header class="enclave-voice-header">
          <div><span class="enclave-voice-eyebrow">PRIVATE · CONNECTED</span><h2 id="enclaveVoiceTitle">EnclaveVoice</h2></div>
          <button class="enclave-voice-close" type="button" aria-label="Chiudi EnclaveVoice">×</button>
        </header>
        <div class="enclave-voice-core">
          <div class="enclave-voice-orb" aria-hidden="true"><span></span><i></i></div>
          <div class="enclave-voice-status" role="status" aria-live="polite">Pronto</div>
          <p class="enclave-voice-transcript" aria-live="polite">Di' «Ehi Enclave» per iniziare.</p>
        </div>
        <div class="enclave-voice-controls">
          <button class="enclave-voice-primary" type="button">Avvia ascolto</button>
          <button class="enclave-voice-pause" type="button" disabled>Pausa</button>
          <button class="enclave-voice-interrupt" type="button" disabled>Interrompi voce</button>
        </div>
        <p class="enclave-voice-footnote">Ascolto attivo solo mentre Enclave è aperto e in primo piano.</p>
      </div>
      <div class="enclave-voice-consent" hidden>
        <div class="enclave-voice-consent-card" role="alertdialog" aria-modal="true" aria-labelledby="enclaveVoiceConsentTitle">
          <span class="enclave-voice-eyebrow">ATTIVAZIONE VOCALE</span>
          <h3 id="enclaveVoiceConsentTitle">Consenti a EnclaveVoice di ascoltare?</h3>
          <p>Per funzionare, EnclaveVoice usa il microfono e il riconoscimento vocale del browser. Il servizio di riconoscimento del browser potrebbe elaborare l'audio tramite i propri sistemi esterni. Il testo riconosciuto viene inviato a EnclaveAI per elaborare la richiesta; la risposta può essere letta ad alta voce dal browser.</p>
          <p>L'ascolto continuo funziona soltanto con Enclave aperto e in primo piano. Non viene garantito in background o quando il browser sospende la pagina. La scelta viene salvata in questo browser e puoi revocarla dalle impostazioni del browser o cancellando i dati del sito.</p>
          <div class="enclave-voice-consent-actions">
            <button class="enclave-voice-consent-cancel" type="button">Non ora</button>
            <button class="enclave-voice-consent-accept" type="button">Acconsento e attiva</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    statusNode = overlay.querySelector(".enclave-voice-status");
    transcriptNode = overlay.querySelector(".enclave-voice-transcript");
    orb = overlay.querySelector(".enclave-voice-orb");
    startButton = overlay.querySelector(".enclave-voice-primary");
    pauseButton = overlay.querySelector(".enclave-voice-pause");
    interruptButton = overlay.querySelector(".enclave-voice-interrupt");
    overlay.querySelector(".enclave-voice-close").addEventListener("click", close);
    overlay.querySelector(".enclave-voice-consent-cancel").addEventListener("click", () => {
      overlay.querySelector(".enclave-voice-consent").hidden = true;
      setState("idle", "Attivazione annullata");
    });
    overlay.querySelector(".enclave-voice-consent-accept").addEventListener("click", () => {
      try { localStorage.setItem(CONSENT_KEY, "accepted"); } catch (_) {}
      overlay.querySelector(".enclave-voice-consent").hidden = true;
      begin();
    });
    startButton.addEventListener("click", () => {
      if (!SpeechRecognition) { setState("error", "Il riconoscimento vocale non è supportato da questo browser. Prova Chrome o Edge."); return; }
      if (!window.EnclaveAIForVoice?.isAuthenticated()) { setState("error", "Accedi a Enclave con un account verificato."); return; }
      let accepted = false;
      try { accepted = localStorage.getItem(CONSENT_KEY) === "accepted"; } catch (_) {}
      if (!accepted) overlay.querySelector(".enclave-voice-consent").hidden = false;
      else begin();
    });
    pauseButton.addEventListener("click", () => {
      if (paused) { paused = false; enabled = true; begin(); }
      else { paused = true; enabled = false; stopRecognition(); window.speechSynthesis?.cancel(); setState("paused", "Ascolto in pausa"); }
    });
    interruptButton.addEventListener("click", () => {
      window.speechSynthesis?.cancel();
      if (enabled && !paused) startWake();
      setState("wake", "Ti ascolto");
    });
    overlay.addEventListener("click", event => { if (event.target === overlay) close(); });
  }

  function stopRecognition() {
    const old = recognition;
    recognition = null;
    if (old) {
      old.onresult = old.onerror = old.onend = null;
      try { old.stop(); } catch (_) {}
    }
  }

  function recognitionFor(mode, token) {
    const instance = new SpeechRecognition();
    recognition = instance;
    activeMode = mode;
    instance.lang = "it-IT";
    instance.continuous = false;
    instance.interimResults = true;
    instance.maxAlternatives = 3;
    let finalText = "";
    instance.onresult = event => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const phrase = event.results[i][0]?.transcript || "";
        if (event.results[i].isFinal) finalText += " " + phrase;
        else interim += phrase;
      }
      const visible = (finalText + " " + interim).trim();
      if (visible) transcriptNode.textContent = visible;
      if (mode === "wake") {
        const command = wakeMatch(visible);
        if (command !== null) {
          pendingCommand = command;
          stopRecognition();
          if (pendingCommand) runCommand(pendingCommand, token);
          else setTimeout(() => { if (enabled && !paused && token === session) startCommand(token); }, 180);
        }
      }
    };
    instance.onerror = event => {
      if (token !== session || !enabled || paused) return;
      if (event.error === "no-speech" || event.error === "aborted") return;
      setState("error", event.error === "not-allowed" || event.error === "service-not-allowed"
        ? "Accesso al microfono negato. Controlla i permessi del browser."
        : "Riconoscimento vocale non disponibile: " + event.error);
      enabled = false;
      stopRecognition();
      syncControls();
    };
    instance.onend = () => {
      if (recognition === instance) recognition = null;
      if (token !== session || !enabled || paused || busy) return;
      if (mode === "command") {
        if (finalText.trim()) runCommand(finalText.trim(), token);
        else startWake();
      } else if (mode === "wake") {
        startWake();
      }
    };
    try { instance.start(); }
    catch (error) {
      if (token === session) {
        setState("error", "Non riesco ad avviare il microfono. Riprova tra qualche secondo.");
        console.warn("[EnclaveVoice] start recognition:", error);
      }
    }
  }

  function syncControls() {
    if (!startButton || !pauseButton || !interruptButton) return;
    startButton.disabled = enabled && !paused;
    pauseButton.disabled = !enabled && !paused;
    interruptButton.disabled = !busy && !window.speechSynthesis?.speaking;
    startButton.textContent = enabled ? "Ascolto attivo" : "Avvia ascolto";
  }

  function startWake() {
    if (!enabled || paused || busy || document.hidden) return;
    stopRecognition();
    setState("wake", "In ascolto · dì «Ehi Enclave»");
    recognitionFor("wake", session);
    syncControls();
  }

  function startCommand(token = session) {
    if (!enabled || paused || token !== session) return;
    stopRecognition();
    setState("command", "Dimmi pure");
    recognitionFor("command", token);
  }

  async function runCommand(command, token) {
    const clean = String(command || "").trim();
    if (!clean || token !== session || busy) { if (enabled && !paused) startWake(); return; }
    busy = true;
    stopRecognition();
    transcriptNode.textContent = clean;
    setState("thinking", "EnclaveAI sta elaborando");
    syncControls();
    try {
      if (!window.EnclaveAIForVoice?.isAuthenticated()) throw new Error("La sessione Enclave non è più attiva. Accedi di nuovo.");
      history.push({ role: "user", content: clean });
      history = history.slice(-12);
      const result = await window.EnclaveAIForVoice.chat(history);
      if (token !== session) return;
      const answer = String(result?.answer || "").trim();
      if (!answer) throw new Error("EnclaveAI non ha restituito una risposta.");
      history.push({ role: "assistant", content: answer });
      history = history.slice(-12);
      speak(answer, token);
    } catch (error) {
      if (token === session) {
        setState("error", error?.message || "Non riesco a completare la richiesta.");
        transcriptNode.textContent = "Richiesta non completata";
        if (enabled && !paused) setTimeout(() => startWake(), 1200);
      }
    } finally {
      busy = false;
      syncControls();
    }
  }

  function speak(text, token) {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      setState("error", "La sintesi vocale non è supportata da questo browser.");
      if (enabled && !paused) setTimeout(startWake, 1200);
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "it-IT";
    utterance.rate = 1.02;
    utterance.pitch = 1;
    utterance.onstart = () => { if (token === session) { setState("speaking", "Enclave sta parlando"); syncControls(); } };
    utterance.onend = () => {
      if (token !== session) return;
      if (enabled && !paused) startWake();
      else setState("paused", "Risposta completata");
      syncControls();
    };
    utterance.onerror = () => {
      if (token === session && enabled && !paused) startWake();
      syncControls();
    };
    window.speechSynthesis.speak(utterance);
  }

  function begin() {
    if (!SpeechRecognition) { setState("error", "Il riconoscimento vocale non è supportato da questo browser. Prova Chrome o Edge."); return; }
    if (!window.EnclaveAIForVoice?.isAuthenticated()) { setState("error", "Accedi a Enclave con un account verificato."); return; }
    session++;
    enabled = true;
    paused = false;
    busy = false;
    history = [];
    setState("wake", "In ascolto · dì «Ehi Enclave»");
    syncControls();
    startWake();
  }

  function pauseAndStop() {
    session++;
    enabled = false;
    paused = false;
    busy = false;
    stopRecognition();
    window.speechSynthesis?.cancel();
    syncControls();
  }

  function close() {
    pauseAndStop();
    if (overlay) overlay.hidden = true;
    document.dispatchEvent(new CustomEvent("enclave:voice-closed"));
  }

  function open() {
    createUI();
    if (!window.EnclaveAIForVoice?.isAuthenticated()) {
      overlay.hidden = false;
      setState("error", "Accedi a Enclave con un account verificato per usare EnclaveVoice.");
      return;
    }
    overlay.hidden = false;
    setState("idle", "Pronto");
    syncControls();
  }

  onAuthStateChanged(auth, user => {
    if (!user) {
      pauseAndStop();
      if (overlay && !overlay.hidden) setState("error", "Sessione terminata. Accedi di nuovo.");
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && enabled) {
      pauseAndStop();
      setState("paused", "Ascolto sospeso: riattivalo quando Enclave è in primo piano.");
    }
  });
  window.addEventListener("pagehide", pauseAndStop);

  window.EnclaveVoice = Object.freeze({ open, close, isActive: () => enabled });
})();
