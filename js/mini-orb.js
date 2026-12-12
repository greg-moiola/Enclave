/*
 * ENCLAVE — Bolla piccola di Enclave Voice per la modalità normale.
 *
 * Compare in basso al centro quando Enclave Voice riconosce «Ehi Enclave» e sparisce
 * dopo l'inattività o al tocco. È SOLO grafica: la logica vocale sta in enclave-voice.js,
 * che la comanda con due eventi:
 *   enclave:mini-orb        { show: boolean }
 *   enclave:mini-orb-state  { state: "listening" | "thinking" | "speaking" }
 * Stesso stile della sfera di Future Mode (particelle blu su sprite pre-renderizzati,
 * nessun shadowBlur/arc nel ciclo di disegno, DPR limitato a 1,5).
 */
(() => {
  const SIZE = 108;
  const COUNT = 260;
  const FRONT_STEPS = 6;
  const SPRITE_HALF = 10;
  const SPRITE_REF = 1.1;

  let host = null, canvas = null, ctx = null;
  let raf = 0, hideTimer = 0;
  let visible = false, mode = "listening";
  let dpr = 1, sprites = null, particles = null;

  function injectStyle() {
    if (document.getElementById("enclaveMiniOrbStyle")) return;
    const style = document.createElement("style");
    style.id = "enclaveMiniOrbStyle";
    style.textContent = `
#enclaveMiniOrb{position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 22px);width:${SIZE}px;height:${SIZE}px;margin-left:${-SIZE / 2}px;z-index:11500;pointer-events:none;opacity:0;transform:translateY(22px) scale(.55);transition:opacity .35s ease,transform .5s cubic-bezier(.2,.8,.25,1);will-change:opacity,transform;border-radius:50%;background:radial-gradient(circle,rgba(5,12,22,.94) 0 46%,rgba(5,12,22,.55) 62%,rgba(5,12,22,0) 74%)}
#enclaveMiniOrb.is-visible{opacity:1;transform:translateY(0) scale(1)}
#enclaveMiniOrb canvas{display:block;width:100%;height:100%}
@media (prefers-reduced-motion:reduce){#enclaveMiniOrb{transition:opacity .2s ease}}`;
    document.head.appendChild(style);
  }

  function buildSprites() {
    const scale = dpr, px = Math.ceil(SPRITE_HALF * 2 * scale);
    sprites = [];
    for (let i = 0; i < FRONT_STEPS; i++) {
      const f = (i + .5) / FRONT_STEPS;
      const c = document.createElement("canvas");
      c.width = c.height = px;
      const g = c.getContext("2d");
      g.translate(px / 2, px / 2);
      g.beginPath();
      g.fillStyle = `rgba(${Math.round(24 + 35 * f)},${Math.round(130 + 90 * f)},255,.1)`;
      g.shadowBlur = SPRITE_REF * 6 * scale;
      g.shadowColor = "rgba(34,174,255,.35)";
      g.arc(0, 0, SPRITE_REF * 6 * .2 * scale, 0, Math.PI * 2);
      g.fill();
      g.beginPath();
      g.fillStyle = `rgb(${Math.round(55 + 35 * f)},${Math.round(166 + 82 * f)},255)`;
      g.shadowBlur = (3 + f * 5) * scale;
      g.shadowColor = "rgba(28,164,255,.85)";
      g.arc(0, 0, SPRITE_REF * scale, 0, Math.PI * 2);
      g.fill();
      sprites.push(c);
    }
  }

  function buildParticles() {
    particles = [];
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < COUNT; i++) {
      const y = 1 - (i / (COUNT - 1)) * 2;
      const r = Math.sqrt(1 - y * y);
      const theta = golden * i;
      particles.push({
        x: Math.cos(theta) * r, y, z: Math.sin(theta) * r,
        seed: Math.random() * Math.PI * 2,
        size: .8 + Math.random() * .9,
        alpha: .55 + Math.random() * .45
      });
    }
  }

  function ensure() {
    if (host) return;
    injectStyle();
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    host = document.createElement("div");
    host.id = "enclaveMiniOrb";
    host.setAttribute("aria-hidden", "true");
    canvas = document.createElement("canvas");
    canvas.width = Math.round(SIZE * dpr);
    canvas.height = Math.round(SIZE * dpr);
    host.appendChild(canvas);
    document.body.appendChild(host);
    ctx = canvas.getContext("2d", { alpha: true });
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    buildSprites();
    buildParticles();
  }

  function draw(now) {
    raf = 0;
    if (!visible && !host.classList.contains("is-visible")) return;
    const speed = mode === "thinking" ? .0011 : mode === "speaking" ? .0006 : .00035;
    const rotY = now * speed, rotX = Math.sin(now * .0004) * .2;
    const base = SIZE * .3;
    const breathe = mode === "speaking" ? 1 + .09 * Math.sin(now * .011) : 1 + .03 * Math.sin(now * .002);
    const cx = SIZE / 2, cy = SIZE / 2;
    const cosY = Math.cos(rotY), sinY = Math.sin(rotY), cosX = Math.cos(rotX), sinX = Math.sin(rotX);

    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.globalCompositeOperation = "lighter";
    for (const p of particles) {
      const x0 = p.x * cosY - p.z * sinY;
      const z0 = p.x * sinY + p.z * cosY;
      const y1 = p.y * cosX - z0 * sinX;
      const z1 = p.y * sinX + z0 * cosX;
      const depth = 1 / (1.8 - z1 * .52);
      const radius = base * breathe * (1 + .05 * Math.sin(p.seed + now * .0008));
      const px = cx + x0 * radius * depth;
      const py = cy + y1 * radius * depth;
      const front = (z1 + 1) / 2;
      // Più tenue al bordo laterale (z≈0), come sulla sfera grande su telefono.
      const dim = .6 + .4 * Math.min(1, Math.abs(z1) * 1.6);
      ctx.globalAlpha = Math.min(1, (.22 + front * .78) * p.alpha * dim * (mode === "thinking" ? .9 + .1 * Math.sin(now * .01 + p.seed) : 1));
      const half = SPRITE_HALF * (p.size / SPRITE_REF) * .9;
      ctx.drawImage(sprites[Math.min(FRONT_STEPS - 1, (front * FRONT_STEPS) | 0)], px - half, py - half, half * 2, half * 2);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    raf = requestAnimationFrame(draw);
  }

  function show() {
    ensure();
    clearTimeout(hideTimer);
    visible = true;
    host.getBoundingClientRect(); // forza il layout: la transizione parte dallo stato iniziale
    host.classList.add("is-visible");
    if (!raf) raf = requestAnimationFrame(draw);
  }

  function hide() {
    if (!host) return;
    visible = false;
    host.classList.remove("is-visible");
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!visible && raf) { cancelAnimationFrame(raf); raf = 0; }
    }, 600);
  }

  document.addEventListener("enclave:mini-orb", event => {
    if (event.detail && event.detail.show) show();
    else hide();
  });

  document.addEventListener("enclave:mini-orb-state", event => {
    const next = event.detail && event.detail.state;
    if (next === "listening" || next === "thinking" || next === "speaking") mode = next;
  });
})();
