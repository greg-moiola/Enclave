/* EnclaveVoice — sessione vocale con wake phrase sul runtime EnclaveAI condiviso. */
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js";
import { auth } from "./firebase.js";

(() => {
  "use strict";
  if (window.__enclaveVoiceInitialized) return;
  window.__enclaveVoiceInitialized = true;

  const CONSENT_KEY = "enclaveVoiceConsent_v2";
  const POSITION_KEY = "enclaveVoiceFloatPosition_v4";
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let overlay, orbCanvas, orbCtx, statusNode, transcriptNode, micButton, consentLayer;
  let floatingButton, recognition = null, mediaRecorder = null, mediaStream = null, mediaChunks = [], recordingTimer = null, recording = false, busy = false, speaking = false, userMovedFloat = false;
  let session = 0, history = [], animationFrame = 0, particles = [], drag = null;
  let voiceSessionActive = false, wakePhraseRecognized = false, voiceSessionStartedAt = 0, speechCancelledByUser = false;
  let voiceActivityContext = null, voiceActivityAnalyser = null, voiceActivityFrame = 0, voiceActivityDetected = false;
  let currentState = "idle";
  let diagnosticToggle, diagnosticPanel, diagnosticOutput;
  const diagnosticEntries = [];
  function debugLog(event, details = {}) {
    const entry = { time: new Date().toISOString(), event, details };
    diagnosticEntries.push(entry);
    if (diagnosticEntries.length > 70) diagnosticEntries.shift();
    console.info("[EnclaveVoice][DIAGNOSTIC]", event, details);
    if (diagnosticOutput) diagnosticOutput.textContent = diagnosticEntries
      .map(item => item.time + "  " + item.event + "\n" + JSON.stringify(item.details))
      .join("\n\n");
  }
  window.__EnclaveVoiceDebugLog = debugLog;

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const normalize = value => String(value || "").trim();
  function extractWakeCommand(value) {
    const original = normalize(value);
    const folded = original.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const match = folded.match(/^\s*(?:(?:ehi|hey|hei|ei|ahi)[\s,.:;!?-]+)?(?:enclave|enclav|enclive|enclayv|encleiv)\b[\s,:;.!?—-]*/i);
    if (!match) return { detected: false, command: original };
    return { detected: true, command: original.slice(match[0].length).trim() };
  }
  function getVoiceEnvironment() {
    const ua = navigator.userAgent || "";
    const platform = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
      ? "ios" : /Android/i.test(ua) ? "android" : "desktop";
    const browser = /Edg\//i.test(ua) ? "edge"
      : /CriOS|Chrome\//i.test(ua) ? "chrome"
      : /FxiOS|Firefox\//i.test(ua) ? "firefox"
      : /Safari\//i.test(ua) ? "safari" : "other";
    const displayMode = navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches
      ? "pwa" : "browser";
    return { platform, browser, displayMode };
  }
  function sendVoiceTelemetry(type, status, durationMs = 0, details = {}) {
    const send = window.EnclaveAIForVoice?.telemetry;
    if (typeof send !== "function") return;
    Promise.resolve(send({
      type, status, durationMs, component: "enclave-voice",
      stage: details.stage || "voice", code: details.code || "",
      ...getVoiceEnvironment()
    })).catch(error => {
      debugLog("telemetry.error", { name: error?.name, code: "VOICE_TELEMETRY_FAILED" });
    });
  }

  function restartListening(token, delay = 350) {
    if (!voiceSessionActive || token !== session) return;
    setTimeout(() => {
      if (voiceSessionActive && token === session && overlay && !overlay.hidden && !busy && !speaking) startListening();
    }, delay);
  }
  async function handleTranscript(transcript, token, options = {}) {
    if (token !== session || !voiceSessionActive) return;
    // Voice è già una zona esplicita dell'app: non serve una wake phrase.
    // Ogni frase riconosciuta viene inoltrata direttamente a EnclaveAI.
    const command = normalize(transcript);
    if (!command) {
      setState("listening", "Non ho capito. Ti ascolto.");
      restartListening(token, 450);
      return;
    }
    debugLog("speech.command", { commandLength: command.length });
    await runCommand(command, token, options);
  }
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function setState(state, message) {
    currentState = state;
    if (!overlay) return;
    overlay.dataset.state = state;
    statusNode.textContent = message;
    micButton.classList.toggle("is-listening", state === "listening");
    micButton.classList.toggle("is-thinking", state === "thinking");
    micButton.classList.toggle("is-speaking", state === "speaking");
    micButton.disabled = state === "thinking";
    micButton.setAttribute("aria-label",
      state === "listening" ? "Termina ascolto" :
      state === "thinking" ? "EnclaveAI sta elaborando" :
      state === "speaking" ? "EnclaveAI sta parlando" : "Avvia microfono");
    statusNode.textContent = message || " ";
    // Keep diagnostics reachable during the mobile "thinking" hang.
    if (diagnosticToggle) diagnosticToggle.hidden = !["thinking", "error"].includes(state);
    if (state !== "thinking" && state !== "error" && diagnosticPanel) diagnosticPanel.hidden = true;
    debugLog("state", { state, message: message || "" });
    drawOrbState();
  }

  function createUI() {
    if (overlay) return;
    overlay = document.createElement("section");
    overlay.id = "enclaveVoiceOverlay";
    overlay.className = "enclave-voice-overlay";
    overlay.hidden = true;
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "enclaveVoiceTitle");
    overlay.innerHTML = `
      <div class="enclave-voice-panel">
        <header class="enclave-voice-header">
          <div class="enclave-voice-brand"><span class="enclave-voice-eyebrow">PRIVATE · CONNECTED</span><h2 id="enclaveVoiceTitle">EnclaveVoice</h2></div>
          <button class="enclave-voice-close" type="button" aria-label="Termina sessione e chiudi EnclaveVoice">×</button>
        </header>
        <main class="enclave-voice-main">
          <div class="enclave-voice-orb-wrap"><canvas class="enclave-voice-orb" aria-hidden="true"></canvas></div>
          <div class="enclave-voice-status" role="status" aria-live="polite">Pronto per parlare</div>
          <button class="enclave-voice-debug-toggle" type="button" hidden>Mostra diagnostica</button>
          <section class="enclave-voice-debug-panel" hidden aria-label="Diagnostica temporanea">
            <div class="enclave-voice-debug-actions">
              <strong>Diagnostica EnclaveVoice</strong>
              <button class="enclave-voice-debug-copy" type="button">Copia log</button>
            </div>
            <pre class="enclave-voice-debug-output"></pre>
          </section>
          <p class="enclave-voice-transcript" aria-live="off" hidden></p>
        </main>
        <footer class="enclave-voice-footer">
          <button class="enclave-voice-mic" type="button" aria-label="Avvia microfono">
            <span class="enclave-voice-mic-glyph" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="9" y="2.5" width="6" height="12" rx="3"/><path d="M5 10.5v1a7 7 0 0 0 14 0v-1M12 18.5v3M8.5 21.5h7"/></svg></span>
            <span class="enclave-voice-dots" aria-hidden="true"><i></i><i></i><i></i></span>
          </button>
          <span class="enclave-voice-hint">Microfono per inviare · chiudi per terminare</span>
        </footer>
      </div>
      <div class="enclave-voice-consent" hidden>
        <div class="enclave-voice-consent-card" role="alertdialog" aria-modal="true" aria-labelledby="enclaveVoiceConsentTitle">
          <span class="enclave-voice-eyebrow">MICROFONO</span>
          <h3 id="enclaveVoiceConsentTitle">Attiva EnclaveVoice</h3>
          <p>EnclaveVoice usa il microfono e il riconoscimento vocale del browser quando premi il pulsante. Dopo l'attivazione, resta in ascolto mentre la schermata è aperta. Quando apri EnclaveVoice puoi parlare direttamente. Il browser potrebbe elaborare l'audio tramite i propri servizi. Il testo riconosciuto viene inviato a EnclaveAI; la risposta viene letta ad alta voce.</p>
          <div class="enclave-voice-consent-actions">
            <button class="enclave-voice-consent-cancel" type="button">Annulla</button>
            <button class="enclave-voice-consent-accept" type="button">Continua</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    orbCanvas = overlay.querySelector(".enclave-voice-orb");
    orbCtx = orbCanvas.getContext("2d", { alpha: true });
    statusNode = overlay.querySelector(".enclave-voice-status");
    transcriptNode = overlay.querySelector(".enclave-voice-transcript");
    micButton = overlay.querySelector(".enclave-voice-mic");
    consentLayer = overlay.querySelector(".enclave-voice-consent");
    diagnosticToggle = overlay.querySelector(".enclave-voice-debug-toggle");
    diagnosticPanel = overlay.querySelector(".enclave-voice-debug-panel");
    diagnosticOutput = overlay.querySelector(".enclave-voice-debug-output");
    diagnosticToggle.addEventListener("click", () => {
      diagnosticPanel.hidden = !diagnosticPanel.hidden;
      diagnosticToggle.textContent = diagnosticPanel.hidden ? "Mostra diagnostica" : "Nascondi diagnostica";
    });
    overlay.querySelector(".enclave-voice-debug-copy").addEventListener("click", async () => {
      const report = diagnosticEntries.map(item => JSON.stringify(item)).join("\n");
      try {
        await navigator.clipboard.writeText(report);
        debugLog("diagnostic.copy", { success: true });
      } catch (error) {
        debugLog("diagnostic.copy", { success: false, name: error?.name, message: error?.message });
      }
    });
    debugLog("environment", {
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      secureContext: window.isSecureContext,
      mediaDevices: Boolean(navigator.mediaDevices),
      getUserMedia: Boolean(navigator.mediaDevices?.getUserMedia),
      mediaRecorder: Boolean(window.MediaRecorder),
      speechRecognition: Boolean(SpeechRecognition)
    });

    overlay.querySelector(".enclave-voice-close").addEventListener("click", close);
    overlay.querySelector(".enclave-voice-consent-cancel").addEventListener("click", () => {
      consentLayer.hidden = true;
      setState("idle", " ");
    });
    overlay.querySelector(".enclave-voice-consent-accept").addEventListener("click", () => {
      try { localStorage.setItem(CONSENT_KEY, "accepted"); } catch (_) {}
      consentLayer.hidden = true;
      startListening();
    });
    micButton.addEventListener("click", toggleListening);
    overlay.addEventListener("click", event => { if (event.target === overlay) close(); });
    window.addEventListener("keydown", event => {
      if (event.key === "Escape" && overlay && !overlay.hidden) close();
    });
    resizeOrb();
    seedOrb();
    startOrbAnimation();
    new ResizeObserver(resizeOrb).observe(overlay.querySelector(".enclave-voice-orb-wrap"));
  }

  // Mini Orb launcher: stessa sfera a particelle blu di FUTURE, ridotta
  // e resa leggera per il pulsante flottante.
  let launcherOrbFrame = 0;
  let launcherOrbParticles = [];
  let launcherAccent = { r: 22, g: 143, b: 255 };
  function refreshLauncherAccent() {
    const value = getComputedStyle(document.documentElement).getPropertyValue("--enclave-ai-accent").trim();
    const match = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!match) return;
    let hex = match[1];
    if (hex.length === 3) hex = hex.split("").map(char => char + char).join("");
    launcherAccent = {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16)
    };
  }
  function initLauncherOrb() {
    const canvas = floatingButton?.querySelector("canvas");
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    refreshLauncherAccent();
    const accentObserver = new MutationObserver(refreshLauncherAccent);
    accentObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    const count = 156, golden = Math.PI * (3 - Math.sqrt(5));
    launcherOrbParticles = Array.from({ length: count }, (_, i) => {
      const y = 1 - (i / (count - 1)) * 2;
      const radius = Math.sqrt(1 - y * y);
      const theta = golden * i;
      return { x: Math.cos(theta) * radius, y, z: Math.sin(theta) * radius,
        size: 1.0 + Math.random() * .75, seed: Math.random() * Math.PI * 2 };
    });
    const draw = now => {
      if (!floatingButton || !canvas.isConnected) { launcherOrbFrame = 0; return; }
      // Disegna il primo frame anche mentre il launcher è nascosto:
      // verrà mostrato solo dopo che il canvas contiene già l'orb.
      if (document.hidden) {
        launcherOrbFrame = requestAnimationFrame(draw);
        return;
      }
      const w = canvas.width, h = canvas.height, cx = w / 2, cy = h / 2;
      ctx.clearRect(0, 0, w, h);
      const rot = now * .00024, radius = 40, pulse = 1 + .035 * Math.sin(now * .0011);
      ctx.globalCompositeOperation = "lighter";
      for (const p of launcherOrbParticles) {
        const x = p.x * Math.cos(rot) - p.z * Math.sin(rot);
        const z = p.x * Math.sin(rot) + p.z * Math.cos(rot);
        const depth = 1 / (1.8 - z * .52);
        const front = (z + 1) / 2;
        const px = cx + x * radius * pulse * depth;
        const py = cy + p.y * radius * pulse * depth;
        const r = p.size * (.72 + front * .42);
        ctx.globalAlpha = (.22 + front * .78);
        // Orb interna bianca: resta leggibile su qualsiasi colore del launcher.
        ctx.fillStyle = "rgba(255,255,255," + (0.72 + front * 0.28) + ")";
        ctx.shadowBlur = 3 + front * 5;
        ctx.shadowColor = "rgba(255,255,255,.95)";
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
      if (floatingButton.hidden && floatingButton.dataset.orbReady !== "true") {
        floatingButton.dataset.orbReady = "true";
        syncModeVisibility();
      }
      launcherOrbFrame = requestAnimationFrame(draw);
    };
    if (!launcherOrbFrame) launcherOrbFrame = requestAnimationFrame(draw);
  }

  function createFloatingButton() {
    if (floatingButton) return;
    floatingButton = document.createElement("button");
    floatingButton.type = "button";
    floatingButton.id = "enclaveVoiceFloat";
    floatingButton.className = "enclave-voice-float";
    // Nascondilo prima ancora di inserirlo nel DOM: in FUTURE non deve
    // comparire nemmeno per un frame mentre viene inizializzato l'orb.
    floatingButton.hidden = true;
    floatingButton.setAttribute("aria-label", "Apri EnclaveVoice");
    floatingButton.title = "EnclaveVoice";
    floatingButton.innerHTML = '<canvas class="enclave-voice-float-orb" width="96" height="96" aria-hidden="true"></canvas>';
    document.body.appendChild(floatingButton);
    initLauncherOrb();
    userMovedFloat = false;
    try { localStorage.removeItem("enclaveVoiceFloatPosition_v3"); } catch (_) {}
    restoreFloatPosition();
    floatingButton.hidden = true;
    floatingButton.addEventListener("pointerdown", beginDrag);
    floatingButton.addEventListener("pointermove", moveDrag);
    floatingButton.addEventListener("pointerup", endDrag);
    floatingButton.addEventListener("pointercancel", endDrag);
    floatingButton.addEventListener("click", event => {
      if (floatingButton.dataset.dragged === "true") {
        event.preventDefault();
        floatingButton.dataset.dragged = "false";
        return;
      }
      open();
    });
    syncModeVisibility();
    new MutationObserver(syncModeVisibility).observe(document.documentElement, { attributes: true, attributeFilter: ["data-enclave-mode"] });
    new MutationObserver(syncModeVisibility).observe(document.body, { attributes: true, attributeFilter: ["class"] });
    const startup = document.getElementById("startupScreen");
    const home = document.getElementById("homeScreen");
    if (startup) new MutationObserver(syncModeVisibility).observe(startup, { attributes: true, attributeFilter: ["class"] });
    if (home) new MutationObserver(syncModeVisibility).observe(home, { attributes: true, attributeFilter: ["class"] });
    window.addEventListener("resize", () => { if (!userMovedFloat) requestAnimationFrame(positionFloatAboveSettings); });
    const profileFooter = document.querySelector(".sidebar-profile");
    if (profileFooter) new ResizeObserver(() => {
      if (!userMovedFloat && !floatingButton.hidden) positionFloatAboveSettings();
    }).observe(profileFooter);
  }

  function restoreFloatPosition() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(POSITION_KEY) || "null"); } catch (_) {}
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      userMovedFloat = true;
      floatingButton.style.left = clamp(saved.x, 8, innerWidth - 64) + "px";
      floatingButton.style.top = clamp(saved.y, 8, innerHeight - 64) + "px";
      floatingButton.style.right = "auto";
      floatingButton.style.bottom = "auto";
    }
  }

  function beginDrag(event) {
    if (event.button !== undefined && event.button !== 0) return;
    const rect = floatingButton.getBoundingClientRect();
    floatingButton.dataset.dragged = "false";
    drag = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, left: rect.left, top: rect.top, moved: false };
    floatingButton.setPointerCapture?.(event.pointerId);
  }
  function moveDrag(event) {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY;
    if (Math.abs(dx) + Math.abs(dy) > 5) drag.moved = true;
    if (!drag.moved) return;
    const size = floatingButton.offsetWidth;
    const x = clamp(drag.left + dx, 8, innerWidth - size - 8);
    const y = clamp(drag.top + dy, 8, innerHeight - size - 8);
    floatingButton.style.left = x + "px";
    floatingButton.style.top = y + "px";
    floatingButton.style.right = "auto";
    floatingButton.style.bottom = "auto";
  }
  function endDrag(event) {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const size = floatingButton.offsetWidth;
    if (drag.moved) {
      const rect = floatingButton.getBoundingClientRect();
      const left = rect.left + rect.width / 2 < innerWidth / 2 ? 8 : innerWidth - size - 8;
      const top = clamp(rect.top, 8, innerHeight - size - 8);
      const right = clamp(rect.left, 8, innerWidth - size - 8);
      const bottom = rect.top + rect.height / 2 < innerHeight / 2 ? 8 : innerHeight - size - 8;
      const candidates = [
        { edge: "left", distance: rect.left, x: 8, y: top },
        { edge: "right", distance: innerWidth - rect.right, x: innerWidth - size - 8, y: top },
        { edge: "top", distance: rect.top, x: right, y: 8 },
        { edge: "bottom", distance: innerHeight - rect.bottom, x: right, y: innerHeight - size - 8 }
      ].sort((a,b) => a.distance - b.distance);
      const snap = candidates[0];
      floatingButton.style.left = snap.x + "px";
      floatingButton.style.top = snap.y + "px";
      floatingButton.style.right = "auto";
      floatingButton.style.bottom = "auto";
      floatingButton.dataset.dragged = "true";
      userMovedFloat = true;
      try { localStorage.setItem(POSITION_KEY, JSON.stringify({ x: snap.x, y: snap.y })); } catch (_) {}
    }
    drag = null;
  }

  function positionFloatAboveSettings() {
    if (!floatingButton || userMovedFloat) return;
    const size = floatingButton.offsetWidth || 52;
    const profileFooter = document.querySelector(".sidebar-profile");
    const footerRect = profileFooter?.getBoundingClientRect();
    if (!footerRect || footerRect.height < 1) return false;
    const sidebarRect = profileFooter.closest(".chat-sidebar")?.getBoundingClientRect();
    const rightEdge = sidebarRect?.width ? sidebarRect.right : innerWidth;
    const x = clamp(rightEdge - size - 14, 8, innerWidth - size - 8);
    const y = clamp(footerRect.top - size - 8, 8, innerHeight - size - 8);
    floatingButton.style.left = x + "px";
    floatingButton.style.top = y + "px";
    floatingButton.style.right = "auto";
    floatingButton.style.bottom = "auto";
    return true;
  }
  function syncModeVisibility() {
    if (!floatingButton) return;
    const startup = document.getElementById("startupScreen");
    const home = document.getElementById("homeScreen");
    const appReady = window.__enclaveHomeReady === true && (!startup || startup.classList.contains("hidden")) && home && !home.classList.contains("hidden");
    const orbReady = floatingButton.dataset.orbReady === "true";
    floatingButton.hidden = !(appReady && orbReady);
    if (!floatingButton.hidden && !userMovedFloat && !positionFloatAboveSettings()) {
      requestAnimationFrame(() => positionFloatAboveSettings());
    }
  }

  document.addEventListener("enclave:home-ready", syncModeVisibility);
  function resizeOrb() {
    if (!orbCanvas || !orbCtx) return;
    const rect = orbCanvas.getBoundingClientRect();
    const dpr = Math.min(devicePixelRatio || 1, 1.5);
    orbCanvas.width = Math.max(1, Math.round(rect.width * dpr));
    orbCanvas.height = Math.max(1, Math.round(rect.height * dpr));
    orbCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  function seedOrb() {
    const count = 260, golden = Math.PI * (3 - Math.sqrt(5));
    particles = [];
    for (let i = 0; i < count; i++) {
      const y = 1 - (i / (count - 1)) * 2;
      const radius = Math.sqrt(1 - y * y), theta = golden * i;
      particles.push({
        x: Math.cos(theta) * radius, y, z: Math.sin(theta) * radius,
        size: .65 + Math.random() * 1.15, seed: Math.random() * Math.PI * 2
      });
    }
  }
  function drawOrbState() {
    if (!orbCanvas) return;
    orbCanvas.dataset.state = currentState;
  }
  function drawOrb(now) {
    if (!orbCtx || !orbCanvas || overlay.hidden) { animationFrame = 0; return; }
    const rect = orbCanvas.getBoundingClientRect(), w = rect.width, h = rect.height;
    orbCtx.clearRect(0, 0, w, h);
    const cx = w / 2, cy = h / 2, base = Math.min(w, h) * .34;
    const speed = currentState === "listening" ? .00065 : currentState === "speaking" ? .00048 : .00022;
    const rot = now * speed, pulse = currentState === "speaking" ? 1 + .10 * Math.sin(now * .006) : currentState === "listening" ? 1 + .07 * Math.sin(now * .004) : 1 + .025 * Math.sin(now * .001);
    const projected = [];
    for (const p of particles) {
      const x = p.x * Math.cos(rot) - p.z * Math.sin(rot);
      const z = p.x * Math.sin(rot) + p.z * Math.cos(rot);
      const depth = 1 / (1.65 - z * .42);
      projected.push({ x: cx + x * base * pulse * depth, y: cy + p.y * base * pulse * depth, z, size: p.size, seed: p.seed });
    }
    orbCtx.save();
    orbCtx.globalCompositeOperation = "lighter";
    for (const p of projected) {
      const front = (p.z + 1) / 2;
      const alpha = (.24 + front * .7) * (.78 + .22 * Math.sin(now * .0015 + p.seed));
      orbCtx.globalAlpha = alpha;
      orbCtx.fillStyle = front > .55 ? "#65dfff" : "#168cff";
      orbCtx.shadowBlur = 3 + front * 3;
      orbCtx.shadowColor = "#159dff";
      orbCtx.beginPath();
      orbCtx.arc(p.x, p.y, p.size * (.65 + front * .45), 0, Math.PI * 2);
      orbCtx.fill();
    }
    orbCtx.restore();
    animationFrame = reducedMotion ? 0 : requestAnimationFrame(drawOrb);
  }
  function startOrbAnimation() {
    if (animationFrame) return;
    drawOrb(performance.now());
  }

  function stopVoiceActivityMonitor() {
    if (voiceActivityFrame) cancelAnimationFrame(voiceActivityFrame);
    voiceActivityFrame = 0;
    try { voiceActivityAnalyser?.disconnect(); } catch (_) {}
    voiceActivityAnalyser = null;
    if (voiceActivityContext && voiceActivityContext.state !== "closed") {
      voiceActivityContext.close().catch(() => {});
    }
    voiceActivityContext = null;
  }

  function startVoiceActivityMonitor(token) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass || !mediaStream) {
      voiceActivityDetected = true; // Fallback: preserve the existing bounded 20-second capture.
      debugLog("vad.unavailable", { audioContext: Boolean(AudioContextClass) });
      return;
    }
    try {
      voiceActivityContext = new AudioContextClass();
      voiceActivityAnalyser = voiceActivityContext.createAnalyser();
      voiceActivityAnalyser.fftSize = 512;
      const source = voiceActivityContext.createMediaStreamSource(mediaStream);
      source.connect(voiceActivityAnalyser);
      const samples = new Uint8Array(voiceActivityAnalyser.fftSize);
      let activeFrames = 0;
      let lastSpeechAt = 0;
      const sample = () => {
        if (token !== session || !voiceSessionActive || !voiceActivityAnalyser ||
            !mediaRecorder || mediaRecorder.state === "inactive") return;
        voiceActivityAnalyser.getByteTimeDomainData(samples);
        let energy = 0;
        for (let i = 0; i < samples.length; i++) {
          const value = (samples[i] - 128) / 128;
          energy += value * value;
        }
        const rms = Math.sqrt(energy / samples.length);
        if (rms > 0.022) {
          activeFrames = Math.min(activeFrames + 1, 6);
          if (voiceActivityDetected) lastSpeechAt = performance.now();
        } else {
          activeFrames = Math.max(0, activeFrames - 1);
        }
        if (!voiceActivityDetected && activeFrames >= 3) {
          voiceActivityDetected = true;
          lastSpeechAt = performance.now();
          debugLog("vad.voice_detected", { rms: Number(rms.toFixed(3)) });
        }
        // Chiude il segmento poco dopo la fine della frase, senza attendere
        // il timeout massimo di 20 secondi prima di inviare l'audio a Whisper.
        if (voiceActivityDetected && lastSpeechAt &&
            performance.now() - lastSpeechAt >= 750) {
          debugLog("vad.speech_ended", { silenceMs: 750 });
          if (mediaRecorder && mediaRecorder.state !== "inactive") mediaRecorder.stop();
          return;
        }
        voiceActivityFrame = requestAnimationFrame(sample);
      };
      if (voiceActivityContext.state === "suspended") {
        const context = voiceActivityContext;
        context.resume().catch(error => {
          if (token !== session || context !== voiceActivityContext) return;
          voiceActivityDetected = true;
          debugLog("vad.resume_failed", { name: error?.name, message: error?.message });
        });
        setTimeout(() => {
          if (token === session && context === voiceActivityContext && context.state !== "running") {
            voiceActivityDetected = true;
            debugLog("vad.resume_timeout_fallback", { state: context.state });
          }
        }, 1200);
      }
      voiceActivityFrame = requestAnimationFrame(sample);
      debugLog("vad.started", { threshold: 0.022 });
    } catch (error) {
      stopVoiceActivityMonitor();
      voiceActivityDetected = true;
      debugLog("vad.unavailable", { name: error?.name, message: error?.message });
    }
  }

  function stopRecognition() {
    const active = recognition;
    recognition = null;
    if (active) {
      active.onresult = active.onerror = active.onend = null;
      try { active.stop(); } catch (_) {}
    }
  }

  function toggleListening() {
    if (busy) return;
    if (currentState === "speaking") {
      speechCancelledByUser = true;
      window.speechSynthesis?.cancel();
      speaking = false;
      setState("listening", "Ti ascolto.");
      startListening();
      return;
    }
    if (recording) {
      if (recognition) {
        setState("thinking", " ");
        try { recognition.stop(); } catch (_) {}
      } else if (mediaRecorder && mediaRecorder.state !== "inactive") {
        setState("thinking", " ");
        try { mediaRecorder.stop(); } catch (_) {}
      }
      return;
    }
    let accepted = false;
    try { accepted = localStorage.getItem(CONSENT_KEY) === "accepted"; } catch (_) {}
    if (!accepted) { consentLayer.hidden = false; return; }
    startListening();
  }

  async function startMediaRecorderListening() {
    debugLog("recording.start.requested", { busy, recording });
    if (busy || recording) return;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      setState("error", "Questo browser non permette la registrazione vocale. Verifica i permessi del microfono.");
      return;
    }
    if (!window.EnclaveAIForVoice?.transcribe) {
      setState("error", "Trascrizione mobile non disponibile in questa versione.");
      return;
    }
    const token = ++session;
    try {
      debugLog("microphone.permission.request");
      mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false
      });
      debugLog("microphone.permission.granted", {
        tracks: mediaStream.getAudioTracks().map(track => ({ enabled: track.enabled, muted: track.muted, readyState: track.readyState, settings: track.getSettings?.() }))
      });
      if (token !== session || overlay.hidden) {
        mediaStream.getTracks().forEach(track => track.stop());
        mediaStream = null;
        return;
      }
      const mimeCandidates = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
      const mimeType = mimeCandidates.find(type => MediaRecorder.isTypeSupported?.(type)) || "";
      debugLog("recorder.mime.support", {
        candidates: mimeCandidates.map(type => ({ type, supported: Boolean(MediaRecorder.isTypeSupported?.(type)) })),
        selected: mimeType || "browser-default"
      });
      mediaRecorder = mimeType ? new MediaRecorder(mediaStream, { mimeType, audioBitsPerSecond: 32000 }) : new MediaRecorder(mediaStream);
      debugLog("recorder.created", { mimeType: mediaRecorder.mimeType, state: mediaRecorder.state });
      mediaChunks = [];
      recording = true;
      speaking = false;
      setState("listening", "Ti ascolto.");
      mediaRecorder.ondataavailable = event => {
        if (event.data?.size) {
          mediaChunks.push(event.data);
          debugLog("recorder.chunk", { bytes: event.data.size, type: event.data.type });
        }
      };
      mediaRecorder.onerror = event => {
        sendVoiceTelemetry("client_error", "error", 0, { stage: "media_recorder", code: event.error?.name || "MEDIA_RECORDER_ERROR" });
        console.warn("[EnclaveVoice] MediaRecorder error:", event.error || event);
        debugLog("recorder.error", { name: event.error?.name, message: event.error?.message, eventType: event.type });
        if (token === session) setState("error", "Errore durante la registrazione. Riprova.");
      };
      mediaRecorder.onstop = async () => {
        stopVoiceActivityMonitor();
        const recorder = mediaRecorder;
        mediaRecorder = null;
        debugLog("recorder.stopped", { chunks: mediaChunks.length, recorderMimeType: recorder?.mimeType, state: recorder?.state });
        if (recordingTimer) clearTimeout(recordingTimer);
        recordingTimer = null;
        const chunks = mediaChunks;
        mediaChunks = [];
        const blob = new Blob(chunks, { type: recorder?.mimeType || mimeType || "audio/mp4" });
        mediaStream?.getTracks().forEach(track => track.stop());
        mediaStream = null;
        recording = false;
        if (token !== session || overlay.hidden) return;
        debugLog("audio.blob.ready", { bytes: blob.size, type: blob.type, chunks: chunks.length, voiceActivityDetected });
        if (!voiceActivityDetected) {
          setState("listening", "Ti ascolto.");
          restartListening(token, 250);
          return;
        }
        if (blob.size < 256) {
          setState("listening", "Ti ascolto.");
          restartListening(token, 500);
          return;
        }
        try {
          setState("thinking", " ");
          const extension = blob.type.includes("mp4") ? "mp4" : blob.type.includes("ogg") ? "ogg" : "webm";
          const transcriptionStartedAt = performance.now();
          sendVoiceTelemetry("transcription_client", "started", 0, { stage: "mobile_whisper", code: "media_recorder" });
          const transcript = await window.EnclaveAIForVoice.transcribe(blob, "enclave-voice." + extension);
          sendVoiceTelemetry("transcription_client", "completed", Math.round(performance.now() - transcriptionStartedAt), { stage: "mobile_whisper" });
          if (token !== session) return;
          await handleTranscript(transcript, token, { mobileRecorder: true });
        } catch (error) {
          if (token === session) {
            sendVoiceTelemetry("transcription_client", "error", 0, { stage: "mobile_whisper", code: error?.code || error?.name || "TRANSCRIPTION_CLIENT_FAILED" });
            sendVoiceTelemetry("client_error", "error", 0, { stage: "transcription_client", code: error?.code || error?.name || "TRANSCRIPTION_CLIENT_FAILED" });
            console.warn("[EnclaveVoice] mobile transcription:", error);
            debugLog("transcription.error", {
              name: error?.name, message: error?.message, code: error?.code,
              status: error?.status, stack: error?.stack
            });
            if (/non ho riconosciuto parole/i.test(String(error?.message || ""))) {
              setState("listening", "Non ho capito. Ti ascolto.");
              restartListening(token, 700);
            } else {
              setState("error", error?.message || "Non sono riuscito a trascrivere l'audio.");
            }
          }
        }
      };
      voiceActivityDetected = false;
      mediaRecorder.start(150);
      startVoiceActivityMonitor(token);
      debugLog("recorder.started", { mimeType: mediaRecorder.mimeType, state: mediaRecorder.state });
      // Limite di sicurezza: evita che il microfono resti aperto indefinitamente.
      recordingTimer = setTimeout(() => {
        if (mediaRecorder && mediaRecorder.state !== "inactive") mediaRecorder.stop();
      }, 20000);
    } catch (error) {
      recording = false;
      mediaStream?.getTracks().forEach(track => track.stop());
      mediaStream = null;
      sendVoiceTelemetry("client_error", "error", 0, { stage: "microphone_permission", code: error?.name || "MICROPHONE_START_FAILED" });
      console.warn("[EnclaveVoice] mobile microphone:", error);
      debugLog("microphone.error", { name: error?.name, message: error?.message, constraint: error?.constraint, stack: error?.stack });
      const message = error?.name === "NotAllowedError"
        ? "Permesso microfono negato. Abilitalo nelle impostazioni del browser."
        : "Non riesco ad avviare il microfono su questo dispositivo.";
      setState("error", message);
    }
  }

  function startListening() {
    if (busy) return;
    const isNewSession = !voiceSessionActive;
    voiceSessionActive = true;
    if (!window.EnclaveAIForVoice?.isAuthenticated()) {
      voiceSessionActive = false;
      setState("error", "Accedi a Enclave con un account verificato.");
      return;
    }
    if (isNewSession) {
      voiceSessionStartedAt = Date.now();
      sendVoiceTelemetry("voice_session", "started");
    }
    // Su dispositivi touch preferiamo la registrazione nativa: Web Speech può
    // risultare assente o instabile su Safari/iOS anche quando espone il prefisso webkit.
    if (!SpeechRecognition || window.matchMedia("(pointer: coarse)").matches) {
      startMediaRecorderListening();
      return;
    }
    if (!window.EnclaveAIForVoice?.isAuthenticated()) { setState("error", "Accedi a Enclave con un account verificato."); return; }
    stopRecognition();
    window.speechSynthesis?.cancel();
    const token = ++session;
    const instance = new SpeechRecognition();
    recognition = instance;
    instance.lang = "it-IT";
    instance.continuous = false;
    instance.interimResults = true;
    instance.maxAlternatives = 1;
    let finalText = "";
    recording = true;
    speaking = false;
    setState("listening", "Ti ascolto.");
    transcriptNode.textContent = "Parla pure.";
    instance.onresult = event => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const phrase = event.results[i][0]?.transcript || "";
        if (event.results[i].isFinal) finalText += " " + phrase;
        else interim += phrase;
      }
      const visible = (finalText + " " + interim).trim();
      if (visible) transcriptNode.textContent = visible;
    };
    instance.onerror = event => {
      if (token !== session) return;
      sendVoiceTelemetry("client_error", "error", 0, { stage: "speech_recognition", code: event.error || "SPEECH_RECOGNITION_ERROR" });
      recording = false;
      const message = event.error === "not-allowed" || event.error === "service-not-allowed"
        ? "Permesso microfono negato. Controlla le autorizzazioni del browser."
        : event.error === "no-speech" ? "Non ho sentito nulla. Riprovo ad ascoltare."
        : "Problema con il microfono: " + event.error;
      if (event.error === "no-speech" && voiceSessionActive) {
        setState("listening", message);
        restartListening(token, 700);
      } else {
        setState("error", message);
      }
    };
    instance.onend = () => {
      if (token !== session) return;
      if (recognition === instance) recognition = null;
      recording = false;
      const command = normalize(finalText);
      if (command) handleTranscript(command, token);
      else if (currentState !== "error") { setState("listening", "Ti ascolto."); restartListening(token, 500); }
    };
    try { instance.start(); }
    catch (error) {
      recording = false;
      setState("error", "Non riesco ad avviare il microfono. Riprova.");
      console.warn("[EnclaveVoice] microphone start:", error);
    }
  }

  function getQuickVoiceAnswer(command) {
    const value = command.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim()
      .replace(/[!?.,;:]+/g, " ").replace(/\s+/g, " ");
    if (/^(ciao|salve|buongiorno|buonasera|ehi enclave|hey enclave)( enclave)?$/.test(value)) {
      return "Ciao! Sono qui, dimmi pure cosa ti serve.";
    }
    if (/^(cosa puoi fare|che cosa puoi fare|cosa sai fare|quali sono le tue funzioni|cosa posso chiederti)( enclave)?$/.test(value)) {
      return "Posso aiutarti a usare Enclave: parlare con EnclaveAI, gestire chat e gruppi, consultare o organizzare calendario e promemoria, modificare alcune impostazioni e usare NEXUS per analizzare immagini. Posso anche cercare informazioni e aiutarti con le attività disponibili nell'app. Dimmi cosa vuoi fare.";
    }
    return "";
  }

  async function runCommand(command, token, options = {}) {
    if (token !== session || busy) return;
    const quickAnswer = getQuickVoiceAnswer(command);
    if (quickAnswer) {
      busy = true;
      history.push({ role: "user", content: command }, { role: "assistant", content: quickAnswer });
      history = history.slice(-12);
      transcriptNode.textContent = "";
      speak(quickAnswer, token);
      busy = false;
      return;
    }
    busy = true;
    setState("thinking", "Sto elaborando la richiesta…");
    const startedAt = performance.now();
    const requestId = crypto.randomUUID();
    sendVoiceTelemetry("ai_request", "started", 0, { stage: "enclave_ai", code: requestId });
    try {
      if (!window.EnclaveAIForVoice?.isAuthenticated()) throw new Error("La sessione Enclave non è attiva. Accedi di nuovo.");
      history.push({ role: "user", content: command });
      history = history.slice(-12);
      debugLog("ai_request.dispatched", { requestId, mobileRecorder: options.mobileRecorder === true });
      const result = await window.EnclaveAIForVoice.chat(history, { stopOnFinalEvent: options.mobileRecorder === true });
      debugLog("ai_request.response_received", { requestId, elapsedMs: Math.round(performance.now() - startedAt), hasAnswer: Boolean(String(result?.answer || "").trim()) });
      if (token !== session) {
        sendVoiceTelemetry("ai_request", "interrupted", Math.round(performance.now() - startedAt), { stage: "enclave_ai", code: requestId });
        return;
      }
      const answer = String(result?.answer || "").trim();
      if (!answer) throw new Error("EnclaveAI non ha restituito una risposta.");
      history.push({ role: "assistant", content: answer });
      history = history.slice(-12);
      transcriptNode.textContent = "";
      sendVoiceTelemetry("ai_request", "completed", Math.round(performance.now() - startedAt), { stage: "enclave_ai", code: requestId });
      speak(answer, token);
    } catch (error) {
      const elapsed = Math.round(performance.now() - startedAt);
      const code = String(error?.code || error?.name || "VOICE_AI_REQUEST_FAILED").replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 64) || "VOICE_AI_REQUEST_FAILED";
      sendVoiceTelemetry("ai_request", /90 secondi|timeout|timed out/i.test(String(error?.message || "")) ? "timeout" : "error", elapsed, { stage: "enclave_ai", code: requestId + ":" + code });
      debugLog("ai_request.failed", { elapsedMs: elapsed, name: error?.name || "Error", code });
      if (token === session) setState("error", error?.message || "Non riesco a completare la richiesta.");
    } finally {
      busy = false;
    }
  }

  function cleanSpeechText(value) {
    return String(value || "")
      .replace(/```[\s\S]*?```/g, block => block.replace(/^```[^\n]*\n?/, "").replace(/```$/, ""))
      .replace(/!?\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
      .replace(/^\s{0,3}#{1,6}\s+/gm, "")
      .replace(/^\s*[-*+]\s+/gm, "")
      .replace(/^\s*\d+[.)]\s+/gm, "")
      .replace(/\*{1,3}([^*]+)\*{1,3}/g, "$1")
      .replace(/_{1,3}([^_]+)_{1,3}/g, "$1")
      .replace(/~~([^~]+)~~/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/[*_~]/g, "")
      .replace(/:[a-z0-9_+-]{2,32}:/gi, " ")
      .replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\p{Regional_Indicator}\uFE0F\u200D\u20E3\u{1F3FB}-\u{1F3FF}]/gu, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ").trim();
  }

  function speak(text, token) {
    speechCancelledByUser = false;
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      setState("error", "La sintesi vocale non è supportata da questo browser.");
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(cleanSpeechText(text));
    utterance.lang = "it-IT";
    const italianVoices = window.speechSynthesis.getVoices().filter(voice => /^it(-|_)/i.test(voice.lang));
    const preferredVoice = italianVoices
      .map(voice => {
        const name = String(voice.name || "").toLowerCase();
        let score = 0;
        if (/natural|neural|online/.test(name)) score += 5;
        if (/google/.test(name)) score += 4;
        if (/microsoft/.test(name)) score += 3;
        if (/desktop|compact/.test(name)) score -= 2;
        return { voice, score };
      })
      .sort((a, b) => b.score - a.score)[0]?.voice;
    if (preferredVoice) utterance.voice = preferredVoice;
    utterance.rate = 1;
    utterance.pitch = 1;
    let speechStarted = false;
    const speechWatchdog = setTimeout(() => {
      if (token === session && !speechStarted && !speechCancelledByUser) {
        sendVoiceTelemetry("speech_output", "blocked", 8000, { stage: "speech_synthesis", code: "TTS_START_NOT_FIRED" });
        debugLog("speech_output.start_missing", { timeoutMs: 8000, voice: preferredVoice?.name || "browser-default" });
      }
    }, 8000);
    utterance.onstart = () => { if (token === session) { speechStarted = true; clearTimeout(speechWatchdog); speaking = true; sendVoiceTelemetry("speech_output", "started", 0, { stage: "speech_synthesis" }); setState("speaking", " "); } };
    utterance.onend = () => {
      clearTimeout(speechWatchdog);
      if (token === session) {
        speaking = false;
        if (speechCancelledByUser) { speechCancelledByUser = false; return; }
        sendVoiceTelemetry("speech_output", "completed", 0, { stage: "speech_synthesis" });
        if (voiceSessionActive) { setState("listening", "Ti ascolto."); startListening(); }
        else setState("idle", "Pronto per parlare");
      }
    };
    utterance.onerror = event => {
      clearTimeout(speechWatchdog);
      if (token === session) {
        speaking = false;
        if (speechCancelledByUser) {
          speechCancelledByUser = false;
          return;
        }
        sendVoiceTelemetry("speech_output", "error", 0, { stage: "speech_synthesis", code: event.error || "TTS_ERROR" });
        console.warn("[EnclaveVoice] TTS error:", event.error);
        setState("error", "Non riesco a riprodurre la voce. Controlla l'audio del browser.");
      }
    };
    window.speechSynthesis.speak(utterance);
  }

  function open(options = {}) {
    createUI();
    createFloatingButton();
    overlay.hidden = false;
    setState("idle", "Pronto per parlare");
    if (!window.EnclaveAIForVoice?.isAuthenticated()) {
      setState("error", "Accedi a Enclave con un account verificato per usare EnclaveVoice.");
      return;
    }
    if (options.autoStart) {
      let accepted = false;
      try { accepted = localStorage.getItem(CONSENT_KEY) === "accepted"; } catch (_) {}
      if (accepted) startListening();
      else consentLayer.hidden = false;
    }
    if (!animationFrame && !reducedMotion) startOrbAnimation();
  }

  function close() {
    if (voiceSessionActive) {
      sendVoiceTelemetry("voice_session", "closed", Math.max(0, Date.now() - voiceSessionStartedAt));
    }
    voiceSessionStartedAt = 0;
    session++;
    voiceSessionActive = false;
    wakePhraseRecognized = false;
    stopRecognition();
    if (recordingTimer) clearTimeout(recordingTimer);
    recordingTimer = null;
    stopVoiceActivityMonitor();
    if (mediaRecorder && mediaRecorder.state !== "inactive") { try { mediaRecorder.stop(); } catch (_) {} }
    mediaRecorder = null;
    mediaStream?.getTracks().forEach(track => track.stop());
    mediaStream = null;
    mediaChunks = [];
    recording = busy = speaking = false;
    window.speechSynthesis?.cancel();
    if (overlay) overlay.hidden = true;
    if (animationFrame) { cancelAnimationFrame(animationFrame); animationFrame = 0; }
    document.dispatchEvent(new CustomEvent("enclave:voice-closed"));
  }

  onAuthStateChanged(auth, user => {
    if (!user && overlay && !overlay.hidden) {
      session++;
      voiceSessionActive = false;
      wakePhraseRecognized = false;
      stopRecognition();
      if (recordingTimer) clearTimeout(recordingTimer);
      recordingTimer = null;
      stopVoiceActivityMonitor();
      if (mediaRecorder && mediaRecorder.state !== "inactive") { try { mediaRecorder.stop(); } catch (_) {} }
      mediaRecorder = null;
      mediaStream?.getTracks().forEach(track => track.stop());
      mediaStream = null;
      mediaChunks = [];
      window.speechSynthesis?.cancel();
      recording = busy = speaking = false;
      setState("error", "Sessione terminata. Accedi di nuovo.");
    }
  });
  window.addEventListener("resize", () => {
    if (floatingButton && userMovedFloat && floatingButton.style.left) {
      const rect = floatingButton.getBoundingClientRect(), size = floatingButton.offsetWidth;
      floatingButton.style.left = clamp(rect.left, 8, innerWidth - size - 8) + "px";
      floatingButton.style.top = clamp(rect.top, 8, innerHeight - size - 8) + "px";
    }
    resizeOrb();
  });
  window.addEventListener("pagehide", () => {
    if (voiceSessionActive) {
      sendVoiceTelemetry("voice_session", "closed", Math.max(0, Date.now() - voiceSessionStartedAt));
    }
    voiceSessionStartedAt = 0;
    session++;
    voiceSessionActive = false;
    wakePhraseRecognized = false;
    stopRecognition();
    if (recordingTimer) clearTimeout(recordingTimer);
    recordingTimer = null;
    stopVoiceActivityMonitor();
    if (mediaRecorder && mediaRecorder.state !== "inactive") { try { mediaRecorder.stop(); } catch (_) {} }
    mediaRecorder = null;
    mediaStream?.getTracks().forEach(track => track.stop());
    mediaStream = null;
    mediaChunks = [];
    window.speechSynthesis?.cancel();
  });

  window.EnclaveVoice = Object.freeze({ open, close, isActive: () => recording || busy || speaking });
  createFloatingButton();
})();
