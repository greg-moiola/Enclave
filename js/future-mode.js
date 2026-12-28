/* Enclave FUTURE MODE — real-time particle navigation hub. */
(() => {
  "use strict";

  const home = document.getElementById("homeScreen");
  if (!home) return;

  const hub = document.createElement("section");
  hub.id = "futureHub";
  hub.setAttribute("aria-label", "Navigazione FUTURE");
  hub.innerHTML = `
    <canvas id="futureParticleField" aria-hidden="true"></canvas>
    <div class="future-search-dock" id="futureSearchDock" hidden><div id="futureSearchSlot"></div><div id="futureResultsSlot"></div></div>
    <button class="future-hub-branch" type="button" data-direction="top" data-target="search">RICERCA UTENTI</button>
    <button class="future-hub-branch" type="button" data-direction="left" data-target="chat">CHAT</button>
    <button class="future-hub-branch" type="button" data-direction="right" data-target="settings">IMPOSTAZIONI</button>
    <button class="future-hub-branch" type="button" data-direction="bottom" data-target="ai">ENCLAVEAI</button>
    <button class="future-hub-branch" type="button" data-direction="voice" data-target="voice">ENCLAVEVOICE</button>
    <div class="future-hub-caption">ENCLAVE · FUTURE INTERFACE</div>`;
  document.body.appendChild(hub);

  // Reuse the exact native settings control. FUTURE changes only its visual theme.
  const returnButton = document.getElementById("settingsButton");
  if (!returnButton) return;
  returnButton.classList.add("future-settings-button");

  // FUTURE must never expose its floating control before the authenticated
  // Home view has completed profile loading, just like EnclaveVoice itself.
  const syncFutureReturnButton = (requestedVisible = true) => {
    const startup = document.getElementById("startupScreen");
    const appReady = window.__enclaveHomeReady === true
      && (!startup || startup.classList.contains("hidden"))
      && !home.classList.contains("hidden");
    returnButton.classList.toggle("is-visible", Boolean(requestedVisible && appReady));
  };
  document.addEventListener("enclave:home-ready", () => {
    syncFutureReturnButton(document.documentElement.dataset.enclaveMode === "future");
  });

  const canvas = hub.querySelector("canvas");
  const ctx = canvas.getContext("2d", { alpha: true });
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let width = 0, height = 0, dpr = 1, raf = 0, active = false;
  let phase = "idle", phaseStarted = 0, lastFrame = 0;
  let particles = [];
  const searchDock = hub.querySelector("#futureSearchDock");
  const searchSlot = hub.querySelector("#futureSearchSlot");
  const resultsSlot = hub.querySelector("#futureResultsSlot");
  const searchBox = document.querySelector(".sidebar-top");
  const searchResults = document.getElementById("searchResults");
  const searchHomeAnchor = searchBox?.parentNode;
  const resultsHomeAnchor = searchResults?.parentNode;
  const searchBoxNext = searchBox?.nextSibling || null;
  const resultsNext = searchResults?.nextSibling || null;
  let futureDestination = null;
  let settingsDissolveActive = false;
  let homeWasHidden = home.classList.contains("hidden");
  // Keep the richer particle density of the settings dissolve. The count is
  // calculated once before an animation and remains fixed until the handoff.
  // Su telefono le particelle ai lati della sfera si sovrappongono (luce additiva) e
  // formano una macchia luminosa: si abbassa la luminosità, più forte sul bordo.
  // Il numero di particelle non cambia.
  const compactOrb = window.matchMedia("(pointer: coarse)").matches;
  const orbDim = z => compactOrb ? .8 * (.58 + .42 * Math.min(1, Math.abs(z) * 1.6)) : 1;

  const particleCount = () =>
    window.matchMedia("(pointer: coarse)").matches ? 1250 : 2200;
  const rand = (min,max) => min + Math.random() * (max-min);

  function resize() {
    const rect = hub.getBoundingClientRect();
    width = Math.max(1, rect.width);
    height = Math.max(1, rect.height);
    dpr = Math.min(window.devicePixelRatio || 1, window.matchMedia("(pointer: coarse)").matches ? 1.35 : 1.5);
    canvas.width = Math.round(width*dpr);
    canvas.height = Math.round(height*dpr);
    canvas.style.width = width+"px";
    canvas.style.height = height+"px";
    ctx.setTransform(dpr,0,0,dpr,0,0);
    // Particle identity is persistent: resizing changes only the projection,
    // never replaces the particles that formed the sphere.
    if (!particles.length) seedParticles();
  }

  function seedParticles() {
    const count = particleCount();
    particles = [];
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i=0;i<count;i++) {
      const y = 1 - (i/(count-1))*2;
      const radius = Math.sqrt(1-y*y);
      const theta = golden*i;
      const spread = rand(.96,1.04);
      particles.push({
        x: Math.cos(theta)*radius*spread,
        y: y*spread,
        z: Math.sin(theta)*radius*spread,
        size: rand(.58,1.35),
        seed: rand(0,Math.PI*2),
        // Each particle begins at its own point in a 3D cloud, not on a flat ring.
        startX: rand(-2.05,2.05),
        startY: rand(-2.05,2.05),
        startZ: rand(-2.05,2.05),
        drift: rand(.3,1.25),
        alpha: rand(.48,1)
      });
    }
  }

  // ---- Sprite pre-renderizzati --------------------------------------------------
  // Glow e colore della particella vengono disegnati UNA volta su piccoli canvas fuori
  // schermo; nei loop di disegno restano solo drawImage() + globalAlpha: niente
  // shadowBlur, arc() o stringhe rgba() per particella e per frame.
  const SPRITE_HALF = 18, SPRITE_REF = 1.35, FRONT_STEPS = 8;
  const spriteScale = () => Math.min(window.devicePixelRatio || 1, 1.5);
  let orbSpriteSet = null;
  const mixSpriteCache = new Map();

  function buildSprite(core, halo, front) {
    const s = spriteScale(), px = Math.ceil(SPRITE_HALF * 2 * s);
    const c = document.createElement("canvas");
    c.width = c.height = px;
    const g = c.getContext("2d");
    g.translate(px / 2, px / 2);
    g.beginPath();
    g.fillStyle = `rgba(${Math.round(halo[0])},${Math.round(halo[1])},${Math.round(halo[2])},.075)`;
    g.shadowBlur = SPRITE_REF * 7.2 * s;
    g.shadowColor = "rgba(34,174,255,.32)";
    g.arc(0, 0, SPRITE_REF * 7.2 * .18 * s, 0, Math.PI * 2);
    g.fill();
    g.beginPath();
    g.fillStyle = `rgb(${Math.round(core[0])},${Math.round(core[1])},${Math.round(core[2])})`;
    g.shadowBlur = (4 + front * 8) * s;
    g.shadowColor = "rgba(28,164,255,.85)";
    g.arc(0, 0, SPRITE_REF * s, 0, Math.PI * 2);
    g.fill();
    return c;
  }

  // Sprite dell'orb per livello di profondità (stessi colori della versione precedente).
  function orbSprites() {
    if (!orbSpriteSet) {
      orbSpriteSet = [];
      for (let i = 0; i < FRONT_STEPS; i++) {
        const f = (i + .5) / FRONT_STEPS;
        orbSpriteSet.push(buildSprite([55 + 35*f, 166 + 82*f, 255], [24 + 35*f, 130 + 90*f, 255], f));
      }
    }
    return orbSpriteSet;
  }

  // Sprite di transizione: colore sorgente della UI → colore dell'orb (livello 0..levels-1).
  const MIX_LEVELS = [0, .22, .44, .66, .84];
  function mixSprite(rgb, level, targetEnabled = true) {
    const key = `${Math.round(rgb[0])},${Math.round(rgb[1])},${Math.round(rgb[2])}|${level}|${targetEnabled ? "future" : "classic"}`;
    let sprite = mixSpriteCache.get(key);
    if (!sprite) {
      const m = MIX_LEVELS[level];
      const orbCore = targetEnabled ? [72, 207, 255] : [0, 132, 215];
      const orbHalo = targetEnabled ? [41, 175, 255] : [0, 105, 195];
      sprite = buildSprite(
        [0,1,2].map(i => rgb[i] + (orbCore[i] - rgb[i]) * m),
        [0,1,2].map(i => rgb[i] + (orbHalo[i] - rgb[i]) * m),
        .5
      );
      mixSpriteCache.set(key, sprite);
    }
    return sprite;
  }

  function draw(now) {
    if (!active && phase === "idle") return;
    const frameInterval = window.matchMedia("(pointer: coarse)").matches ? 1000/30 : 1000/45;
    if (lastFrame && now - lastFrame < frameInterval) {
      raf = requestAnimationFrame(draw);
      return;
    }
    const dt = Math.min(.04, (now-lastFrame)/1000 || .016);
    lastFrame = now;
    const elapsed = (now-phaseStarted)/1000;
    ctx.clearRect(0,0,width,height);

    const cx = width/2, cy = height/2;
    const minSide = Math.min(width,height);
    const radius = minSide * (width < 700 ? .185 : .205);
    const build = phase === "opening" ? Math.min(1,elapsed/1.55) : 1;
    const formation = build * build * (3 - 2 * build);
    const collapse = phase === "closing" ? Math.max(0,1-elapsed/1.05) : 1;
    const routing = phase === "routing" ? Math.max(0,1-elapsed/.58) : 1;
    const overall = collapse * routing;
    const time = now*.00022;
    const rotY = time*.75, rotX = Math.sin(time*.55)*.16;

    // The same particles form the entire object: no secondary cloud or pre-rendered orb layer.
    const projected=[];
    for (const p of particles) {
      let targetX=p.x*Math.cos(rotY)-p.z*Math.sin(rotY);
      let targetZ=p.x*Math.sin(rotY)+p.z*Math.cos(rotY);
      let targetY=p.y*Math.cos(rotX)-targetZ*Math.sin(rotX);
      targetZ=p.y*Math.sin(rotX)+targetZ*Math.cos(rotX);

      // Rotate the dispersed starting point with the same coordinate system,
      // then continuously morph it into its final position on the particle shell.
      let startX=p.startX*Math.cos(rotY)-p.startZ*Math.sin(rotY);
      let startZ=p.startX*Math.sin(rotY)+p.startZ*Math.cos(rotY);
      let startY=p.startY*Math.cos(rotX)-startZ*Math.sin(rotX);
      startZ=p.startY*Math.sin(rotX)+startZ*Math.cos(rotX);

      let x=startX+(targetX-startX)*formation;
      let y=startY+(targetY-startY)*formation;
      let z=startZ+(targetZ-startZ)*formation;
      const pulse = 1 + .035*Math.sin(now*.0011+p.seed*2);
      const organic = 1 + .075*Math.sin(p.seed+now*.0007*p.drift) + .035*Math.cos(p.seed*2-now*.0004);
      const depth=1/(1.8-z*.52);
      const breathe=radius*pulse*organic*overall;
      const px=cx+x*breathe*depth;
      const py=cy+y*breathe*depth;
      const front=(z+1)/2;
      const formationAlpha=phase === "opening" ? (.12+.88*formation) : 1;
      const alpha=(.22+front*.78)*p.alpha*overall*formationAlpha;
      projected.push({x:px,y:py,z,alpha,size:p.size,front});
    }

    // Loose energy filaments: local links only, avoiding a geometric wireframe appearance.
    // Filamenti raggruppati in 4 livelli di opacità: 4 tracciati invece di uno per segmento.
    ctx.lineWidth=.55;
    const filamentBase = .11;
    const filamentBuckets=[[],[],[],[]];
    for(let i=0;i<projected.length;i+=2) {
      const a=projected[i];
      for(let j=i+7;j<Math.min(i+22,projected.length);j+=5) {
        const b=projected[j];
        const dx=a.x-b.x,dy=a.y-b.y,dist=dx*dx+dy*dy;
        if(dist < radius*radius*.085 && a.z>-.35 && b.z>-.35) {
          const alpha=(1-Math.sqrt(dist)/(radius*.292))*.11*Math.min(a.alpha,b.alpha);
          const level=Math.min(3,Math.max(0,Math.floor(alpha/(filamentBase/4))));
          filamentBuckets[level].push(a.x,a.y,b.x,b.y);
        }
      }
    }
    for(let level=0;level<4;level++) {
      const segs=filamentBuckets[level];
      if(!segs.length) continue;
      ctx.strokeStyle=`rgba(44,177,255,${(level+.5)*filamentBase/4})`;
      ctx.beginPath();
      for(let k=0;k<segs.length;k+=4){ctx.moveTo(segs[k],segs[k+1]);ctx.lineTo(segs[k+2],segs[k+3]);}
      ctx.stroke();
    }

    // No pre-drawn orb: the luminous shell is made entirely from the projected particles.

    // Soft overlapping particle fields create a continuous shell during formation.
    // The luminous volume is accumulated from the particles themselves, never from a fixed orb image.
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    const particleScale = 1;
    const orbSet = orbSprites();
    for(const p of projected) {
      if(p.alpha<.012) continue;
      const flicker=.82+.18*Math.sin(now*.0017+p.x*.014+p.y*.011);
      const a=p.alpha*flicker*1*orbDim(p.z);
      const half=SPRITE_HALF*(p.size/SPRITE_REF)*particleScale;
      ctx.globalAlpha=a>1?1:a;
      ctx.drawImage(orbSet[Math.min(FRONT_STEPS-1,Math.max(0,(p.front*FRONT_STEPS)|0))],p.x-half,p.y-half,half*2,half*2);
    }
    ctx.restore();

    // No geometric orb overlays: only the live particle field defines the sphere.

    // Four delicate animated rays connect the orb to navigation nodes.
    const rayAlpha=overall*(phase==="opening"?Math.min(1,elapsed/1.25):1);
    const directions=[
      [0,-1],[-1,0],[1,0],[0,1]
    ];
    for(let i=0;i<4;i++) {
      const [dx,dy]=directions[i];
      const start=radius*.76, end=radius*(width<700?1.72:1.88);
      const x1=cx+dx*start,y1=cy+dy*start,x2=cx+dx*end,y2=cy+dy*end;
      const grad=ctx.createLinearGradient(x1,y1,x2,y2);
      grad.addColorStop(0,`rgba(35,164,255,${.55*rayAlpha})`);
      grad.addColorStop(.55,`rgba(52,210,255,${.25*rayAlpha})`);
      grad.addColorStop(1,"rgba(36,140,255,0)");
      ctx.strokeStyle=grad;ctx.lineWidth=1.15;
      ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();
      const pulse=(now*.00032+i*.25)%1;
      const dotX=x1+(x2-x1)*pulse,dotY=y1+(y2-y1)*pulse;
      ctx.beginPath();ctx.fillStyle=`rgba(102,235,255,${.9*rayAlpha})`;
      ctx.shadowBlur=12;ctx.shadowColor="#159dff";ctx.arc(dotX,dotY,1.6,0,Math.PI*2);ctx.fill();ctx.shadowBlur=0;
    }

    if(phase==="opening" && elapsed>=1.6) {
      phase="running";
      hub.classList.remove("is-opening");
      
    }
    if(phase==="closing" && elapsed>=1.08) {
      phase="idle"; active=false; hub.classList.remove("is-active","is-shutting-down");
      returnButton.classList.remove("is-visible");
      ctx.clearRect(0,0,width,height); cancelAnimationFrame(raf); raf=0; return;
    }
    if(phase==="routing" && elapsed>=.62) {
      phase="idle"; active=false; hub.classList.remove("is-active","is-routing");
      cancelAnimationFrame(raf);raf=0;return;
    }
    raf=requestAnimationFrame(draw);
  }

  function startAnimation(nextPhase) {
    active = true;
    phase = nextPhase;
    phaseStarted = performance.now();
    lastFrame = 0;
    // The microphone hit-area becomes available only after the opening phase.
    if (nextPhase === "opening") {
      hub.classList.add("is-opening");
      
    } else {
      hub.classList.remove("is-opening");
    }
    if (!raf) raf = requestAnimationFrame(draw);
  }

  function dissolveSettingsScreen(targetEnabled = true) {
    const overlay = document.getElementById("enclaveSettingsOverlay");
    const panel = overlay?.querySelector(".enclave-settings-panel");
    if (!overlay || overlay.classList.contains("hidden") || !panel || settingsDissolveActive) return false;
    overlay.dataset.futureDissolving = "true";
    settingsDissolveActive = true;

    // Il pannello viene ricostruito direttamente sul viewport: non serve
    // inizializzare o generare la vecchia sfera centrale.
    width = Math.max(1, window.innerWidth);
    height = Math.max(1, window.innerHeight);
    
    hub.classList.add("is-opening");

    const themeWash = document.createElement("div");
    themeWash.className = "future-theme-wash";
    themeWash.dataset.target = targetEnabled ? "future" : "classic";
    document.body.appendChild(themeWash);

    const layer = document.createElement("canvas");
    layer.className = "future-dissolve-canvas";
    layer.setAttribute("aria-hidden", "true");
    const scale = Math.min(window.devicePixelRatio || 1, 1.5);
    layer.width = Math.round(window.innerWidth * scale);
    layer.height = Math.round(window.innerHeight * scale);
    layer.style.width = "100vw";
    layer.style.height = "100vh";
    document.body.appendChild(layer);
    const paint = layer.getContext("2d");
    paint.setTransform(scale, 0, 0, scale, 0, 0);

    const surfaces = [panel, ...panel.querySelectorAll("h1,h2,h3,p,button,label,input,select,textarea,.settings-tab,[role=tab],.settings-section,.settings-option,svg")]
      .map(el => ({ el, r: el.getBoundingClientRect() }))
      .filter(item => item.r.width > 2 && item.r.height > 2);
    const samples = [];
    const addSample = (x, y, color, size = 1.7) => {
      if (x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight) samples.push({ x, y, color, size });
    };

    // Uniformly sample the complete settings panel on a regular grid.
    // elementFromPoint preserves the real surface/text colors while the grid
    // prevents random gaps and dense clusters during the dissolve.
    const panelRect = panel.getBoundingClientRect();
    const targetCount = particleCount();
    const gridStep = Math.max(4, Math.sqrt((panelRect.width * panelRect.height) / targetCount));
    for (let y = panelRect.top + gridStep / 2; y < panelRect.bottom; y += gridStep) {
      for (let x = panelRect.left + gridStep / 2; x < panelRect.right; x += gridStep) {
        const hit = document.elementFromPoint(x, y);
        if (!hit || !panel.contains(hit)) continue;
        let node = hit;
        let color = "#dff7ff";
        while (node && panel.contains(node)) {
          const style = getComputedStyle(node);
          const bg = style.backgroundColor;
          if (bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)") {
            color = bg;
            break;
          }
          if (node === hit && style.color) color = style.color;
          if (node === panel) break;
          node = node.parentElement;
        }
        addSample(x, y, color, rand(.85, 1.45));
      }
    }

    if (!samples.length) {
      layer.remove();
      themeWash.remove();
      overlay.dataset.futureDissolving = "false";
      settingsDissolveActive = false;
      hub.classList.remove("is-opening");
      return false;
    }

    // Bound the temporary sample set before reducing it to the live orb count.
    const sampleCap = window.matchMedia("(pointer: coarse)").matches ? 1250 : 2200;
    if (samples.length > sampleCap) {
      for (let i = samples.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [samples[i], samples[j]] = [samples[j], samples[i]];
      }
      samples.length = sampleCap;
    }

    // Use the exact same count for the dissolve and the final orb. We sample
    // down once, before the animation, and never replace particles mid-flight.

    if (samples.length > targetCount) {
      for (let i = samples.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [samples[i], samples[j]] = [samples[j], samples[i]];
      }
      samples.length = targetCount;
    } else {
      const originals = samples.slice();
      while (samples.length < targetCount) {
        const source = originals[samples.length % originals.length];
        samples.push({
          ...source,
          x: source.x + rand(-2.2, 2.2),
          y: source.y + rand(-2.2, 2.2),
          size: rand(.55, 1.05)
        });
      }
    }

    const duration = 2850;
    const startAt = performance.now();
    const endAt = startAt + duration;
    const cx = width / 2, cy = height / 2;
    const orbRadius = Math.min(width, height) * (width < 700 ? .185 : .205);
    const golden = Math.PI * (3 - Math.sqrt(5));
    const time = endAt * .00022;
    const rotY = time * .75;
    const rotX = Math.sin(time * .55) * .16;

    function colorRgb(value) {
      const match = String(value || "").match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
      return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [110, 190, 235];
    }

    const dots = samples.map((sample, i) => {
      const y = 1 - (i / Math.max(1, targetCount - 1)) * 2;
      const ring = Math.sqrt(1 - y*y);
      const theta = golden * i;
      const spread = rand(.96, 1.04);
      const sphere = {
        x: Math.cos(theta) * ring * spread,
        y: y * spread,
        z: Math.sin(theta) * ring * spread,
        size: Math.max(.72, Math.min(1.55, sample.size * .92)),
        seed: rand(0, Math.PI * 2),
        drift: rand(.3, 1.25),
        alpha: rand(.48, 1),
        startX: rand(-2.05, 2.05),
        startY: rand(-2.05, 2.05),
        startZ: rand(-2.05, 2.05)
      };

      // Project each final 3D particle using the exact equations used by draw().
      let targetX = sphere.x * Math.cos(rotY) - sphere.z * Math.sin(rotY);
      let targetZ = sphere.x * Math.sin(rotY) + sphere.z * Math.cos(rotY);
      let targetY = sphere.y * Math.cos(rotX) - targetZ * Math.sin(rotX);
      targetZ = sphere.y * Math.sin(rotX) + targetZ * Math.cos(rotX);
      const pulse = 1 + .035 * Math.sin(endAt * .0011 + sphere.seed * 2);
      const organic = 1 + .075 * Math.sin(sphere.seed + endAt * .0007 * sphere.drift)
        + .035 * Math.cos(sphere.seed * 2 - endAt * .0004);
      const depth = 1 / (1.8 - targetZ * .52);
      const breathe = orbRadius * pulse * organic;

      const angle = Math.random() * Math.PI * 2;
      const outward = Math.max(width, height) * (.28 + Math.random() * .68);
      return {
        ...sample,
        sphere,
        depthZ: targetZ,
        sourceRgb: [38, 145, 255],
        targetRgb: targetEnabled ? [57, 217, 245] : [0, 132, 215],
        mx: cx + Math.cos(angle) * outward,
        my: cy + Math.sin(angle) * outward,
        tx: sample.x,
        ty: sample.y,
        delay: Math.random() * .22,
        phase: Math.random() * Math.PI * 2
      };
    });

    // Palette dei colori sorgente (pochi, quelli della UI) e livello di profondità finale:
    // permettono di scegliere uno sprite già pronto invece di costruire colori per frame.
    const paletteIndex = new Map(), palette = [];
    for (const dot of dots) {
      const key = dot.sourceRgb.map(c => Math.round(c / 32)).join(",");
      if (!paletteIndex.has(key)) { paletteIndex.set(key, palette.length); palette.push(dot.sourceRgb); }
      dot.paletteIdx = paletteIndex.get(key);
      dot.frontIdx = Math.min(FRONT_STEPS - 1, Math.max(0, Math.floor(((dot.depthZ + 1) / 2) * FRONT_STEPS)));
    }
    const orbSet = targetEnabled
      ? orbSprites()
      : Array.from({ length: FRONT_STEPS }, (_, i) => {
          const f = (i + .5) / FRONT_STEPS;
          return buildSprite(
            [0 + 18 * f, 104 + 45 * f, 190 + 50 * f],
            [0 + 10 * f, 82 + 40 * f, 170 + 65 * f],
            f
          );
        });
    for (const rgb of palette) {
      for (let level = 0; level < MIX_LEVELS.length; level++) mixSprite(rgb, level, targetEnabled);
    }

    // The theme changes underneath a fading target-colored wash, while the
    // particles remain above it. This prevents the background from switching
    // before the particle transition is visibly underway.
    let themeWashStarted = false;
    let themeApplied = false;
    panel.classList.add("future-settings-disintegrating");
  
    function render(now) {
      if (localStorage.getItem("enclaveFutureMode") !== String(targetEnabled) || home.classList.contains("hidden")) {
        layer.remove();
        themeWash.remove();
        overlay.dataset.futureDissolving = "false";
        panel.classList.remove("future-settings-disintegrating");
        settingsDissolveActive = false;
        hub.classList.remove("is-active", "is-opening");
        return;
      }

      const t = Math.min(1, (now - startAt) / duration);
      if (!themeWashStarted) {
        themeWashStarted = true;
        requestAnimationFrame(() => themeWash.classList.add("is-visible"));
      }
      if (!themeApplied && now - startAt >= 640) {
        themeApplied = true;
        window.EnclaveFutureMode?.applyVisual(targetEnabled);
        themeWash.classList.add("is-releasing");
        themeWash.classList.remove("is-visible");
      }
      paint.clearRect(0, 0, innerWidth, innerHeight);

      paint.globalCompositeOperation = "lighter";
      for (const p of dots) {
        // Every particle reaches local=1 at t=1, regardless of its stagger delay.
        const local = Math.max(0, Math.min(1, (t - p.delay) / (1 - p.delay)));
        let x, y;
        if (local < .55) {
          const q = ease(local / .55);
          x = p.x + (p.mx - p.x) * q;
          y = p.y + (p.my - p.y) * q;
        } else {
          const q = ease((local - .55) / .45);
          x = p.mx + (p.tx - p.mx) * q;
          y = p.my + (p.ty - p.my) * q;
        }

        const colorMix = Math.max(0, Math.min(1, (local - .25) / .75));
        const size = p.sphere.size * (.72 + .28 * local);
        const front = (p.frontIdx + .5) / FRONT_STEPS;
        const sourceAlpha = .96 * (.78 + .22 * Math.sin(now * .008 + p.phase));
        const targetAlpha = (targetEnabled ? (.22 + front * .78) : (.68 + front * .32)) * p.sphere.alpha * orbDim(front * 2 - 1)
          * (.82 + .18 * Math.sin(now * .0017 + x * .014 + y * .011));
        const particleAlpha = sourceAlpha + (targetAlpha - sourceAlpha) * colorMix;

        // Solo sprite pre-renderizzati: in prossimità dell'orb finale gli stessi della
        // sfera viva, così la consegna al canvas dell'hub non cambia aspetto.
        const sprite = colorMix >= .9
          ? orbSet[p.frontIdx]
          : mixSprite(p.sourceRgb, Math.min(MIX_LEVELS.length - 1, ((colorMix / .9) * MIX_LEVELS.length) | 0), targetEnabled);
        const half = SPRITE_HALF * (size / SPRITE_REF);
        paint.globalAlpha = particleAlpha > 1 ? 1 : (particleAlpha < 0 ? 0 : particleAlpha);
        paint.drawImage(sprite, x - half, y - half, half * 2, half * 2);
      }

      paint.globalAlpha = 1;
      paint.globalCompositeOperation = "source-over";
      paint.shadowBlur = 0;

      if (t < 1) {
        requestAnimationFrame(render);
      } else {
        if (!themeApplied) window.EnclaveFutureMode?.applyVisual(targetEnabled);
        themeWash.remove();
        layer.remove();
        panel.classList.remove("future-settings-disintegrating");
        overlay.dataset.futureDissolving = "false";
        settingsDissolveActive = false;
        overlay.classList.remove("hidden");
        hub.classList.remove("is-active", "is-opening", "is-shutting-down", "is-routing");
        returnButton.classList.toggle("is-visible", targetEnabled);
      }
    }

    const ease = value => value * value * (3 - 2 * value);
    requestAnimationFrame(render);
    return true;
  }

  function restoreSearch() {
    searchDock.hidden = true;
    if (searchBox && searchHomeAnchor && searchBox.parentNode !== searchHomeAnchor) searchHomeAnchor.insertBefore(searchBox, searchBoxNext);
    if (searchResults && resultsHomeAnchor && searchResults.parentNode !== resultsHomeAnchor) resultsHomeAnchor.insertBefore(searchResults, resultsNext);
  }

  function showHub(animate = false) {
    if (localStorage.getItem("enclaveFutureMode") !== "true" || home.classList.contains("hidden")) return;
    futureDestination = null;
    hub.classList.remove("is-searching");
    if (searchBox) { const input = searchBox.querySelector("#chatSearch"); if (input) input.value = ""; }
    if (searchResults) searchResults.replaceChildren();
    restoreSearch();
    returnButton.classList.remove("is-visible");
    hub.classList.remove("is-shutting-down", "is-routing");

    // A settings dissolve already owns the transition and will activate the hub
    // with its own particles. Do not start a parallel opening animation here.
    if (settingsDissolveActive) return;
    if (dissolveSettingsScreen()) return;

    resize();
    const activate = () => {
      hub.classList.add("is-active");
      if (animate && !reducedMotion) {
        startAnimation("opening");
      } else {
        hub.classList.remove("is-opening");
        phase = "running";
        phaseStarted = performance.now();
        active = true;
        if (!raf) raf = requestAnimationFrame(draw);

        if (animate && reducedMotion) {
          hub.classList.add("is-opening");
          requestAnimationFrame(() => {
            hub.classList.remove("is-opening");
            
          });
        } else {
          
        }
      }
    };
    activate();
  }

  function shutdown() {
    if (!hub.classList.contains("is-active")) {
      hub.classList.remove("is-shutting-down","is-routing");
      returnButton.classList.remove("is-visible");
      return;
    }
    hub.classList.remove("is-active");
    hub.classList.add("is-shutting-down");
    startAnimation(reducedMotion ? "closing" : "closing");
  }

  function routeAway(target) {
    if (!hub.classList.contains("is-active")) return;
    if (target === "search") {
      searchDock.hidden = false;
      if (searchBox) searchSlot.appendChild(searchBox);
      if (searchResults) resultsSlot.appendChild(searchResults);
      hub.classList.add("is-searching");
      syncFutureReturnButton(true);
      document.getElementById("chatSearch")?.focus({ preventScroll: true });
      return;
    }
    restoreSearch();
    hub.classList.remove("is-searching");
    if (target === "voice") {
      futureDestination = "voice";
      hub.classList.remove("is-active");
      hub.classList.add("is-routing");
      startAnimation("routing");
      window.setTimeout(() => window.EnclaveVoice?.open({ autoStart: true }), 180);
      return;
    }
    // Each destination exits the hub before opening its existing Enclave view.
    if (target === "settings") {
      futureDestination = "settings";
      hub.classList.remove("is-active"); hub.classList.add("is-routing");
      startAnimation("routing");
      window.setTimeout(() => { syncFutureReturnButton(true); document.getElementById("settingsButton")?.click(); }, 180);
      return;
    }
    futureDestination = target;
    hub.classList.remove("is-active");
    hub.classList.add("is-routing");
    startAnimation("routing");
    window.setTimeout(() => {
      syncFutureReturnButton(true);
      if (target === "search") {
        document.getElementById("chatSearch")?.focus({ preventScroll: true });
      } else if (target === "chat") {
        const activeChat = document.getElementById("activeChat");
        if (activeChat && !activeChat.classList.contains("hidden")) document.getElementById("chatBackButton")?.click();
        document.querySelector(".conversation-section")?.scrollIntoView({ block: "nearest" });
      } else if (target === "ai") {
        const ai = document.getElementById("enclaveAIQuickButton");
        if (ai) ai.click();
      }
    }, 180);
  }
  // La sfera centrale è l'accesso vocale in FUTURE: un tap sul nucleo apre
  // EnclaveVoice e avvia una singola acquisizione, senza wake word né ascolto continuo.
  hub.addEventListener("click", event => {
    if (event.target.closest(".future-hub-branch, .future-search-dock, button, input, textarea, select")) return;
    const rect = hub.getBoundingClientRect();
    const dx = event.clientX - (rect.left + rect.width / 2);
    const dy = event.clientY - (rect.top + rect.height / 2);
    const radius = Math.min(rect.width, rect.height) * (rect.width < 700 ? .185 : .205);
    if (dx * dx + dy * dy <= radius * radius * .72) routeAway("voice");
  });
  hub.querySelectorAll(".future-hub-branch").forEach(button => {
    button.addEventListener("click", () => routeAway(button.dataset.target));
  });
  document.addEventListener("enclave:voice-closed", () => {
    futureDestination = null;
  });
  searchResults?.addEventListener("click", event => {
    const result = event.target.closest(".search-result, .user-result");
    if (!result || !hub.classList.contains("is-searching")) return;
    // The original Enclave result handler opens the private conversation.
    // FUTURE only gets out of the way; it must never replace that navigation.
    window.setTimeout(() => {
      hub.classList.remove("is-active", "is-searching", "is-routing");
      restoreSearch();
      syncFutureReturnButton(true);
      futureDestination = "search-chat";
    }, 0);
  });

  // Escape / native close gestures return directly to the orb when search is empty.
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && hub.classList.contains("is-searching")) {
      event.preventDefault();
      hub.classList.remove("is-searching");
      restoreSearch();
    }
  });

  // EnclaveAI is an independent destination. Its own close button/backdrop
  // returns to FUTURE, never to the classic conversation list.
  const aiObserver = new MutationObserver(() => {
    const ai = document.getElementById("enclaveAIOverlay");
    if (futureDestination === "ai" && !ai && !home.classList.contains("hidden")) {
      futureDestination = null;
      if (localStorage.getItem("enclaveFutureMode") === "true") syncFutureReturnButton(true);
    }
  });
  aiObserver.observe(document.body, { childList: true, subtree: true });

  document.addEventListener("enclave:future-mode-change", event => {
    if (event.detail?.transitionSettings) {
      if (!dissolveSettingsScreen(Boolean(event.detail.enabled))) {
        window.EnclaveFutureMode?.applyVisual(Boolean(event.detail.enabled));
        syncFutureReturnButton(Boolean(event.detail.enabled));
      }
      return;
    }
    if (event.detail?.enabled) {
      hub.classList.remove("is-active", "is-opening", "is-routing", "is-shutting-down");
      syncFutureReturnButton(true);
    } else {
      futureDestination = null;
      returnButton.classList.remove("is-visible");
      shutdown();
    }
  });

  // The classic chat view owns its composer: the floating FUTURE return control
  // is hidden while a private conversation or group is actually open.
  const activeChatView = document.getElementById("activeChat");
  const syncReturnButtonWithChat = () => {
    const chatOpen = !!activeChatView && !activeChatView.classList.contains("hidden");
    if (chatOpen) returnButton.classList.remove("is-visible");
    else if (futureDestination === "chat" || futureDestination === "search-chat") syncFutureReturnButton(true);
  };
  if (activeChatView) {
    new MutationObserver(syncReturnButtonWithChat).observe(activeChatView, { attributes: true, attributeFilter: ["class"] });
    syncReturnButtonWithChat();
  }


  // Intercept the settings close gesture before the native panel is hidden,
  // so its actual interface can fragment into particles instead of fading away.
  document.addEventListener("click", event => {
    const overlay = document.getElementById("enclaveSettingsOverlay");
    if (!overlay || overlay.classList.contains("hidden") || futureDestination !== "settings") return;
    const close = event.target.closest(".group-info-close");
    const backdrop = event.target === overlay;
    if ((close && overlay.contains(close)) || backdrop) {
      dissolveSettingsScreen();
    }
  }, true);

  // Closing the native settings panel returns directly to the orb, without
  // replaying the particle-formation intro. Ignore transitions to nickname editor.
  const settingsCloseObserver = new MutationObserver(() => {
    const settings = document.getElementById("enclaveSettingsOverlay");
    const nicknameEditor = document.getElementById("ownProfileNicknameOverlay");
    if (futureDestination !== "settings" || !settings || !settings.classList.contains("hidden")) return;
    if (nicknameEditor && !nicknameEditor.classList.contains("hidden")) return;
    if (localStorage.getItem("enclaveFutureMode") !== "true") return;
    futureDestination = null;
    window.setTimeout(() => {
      if (settings.classList.contains("hidden") && !(nicknameEditor && !nicknameEditor.classList.contains("hidden"))) syncFutureReturnButton(true);
    }, 80);
  });
  settingsCloseObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });

  const observer = new MutationObserver(() => {
    const isHidden = home.classList.contains("hidden");
    if (isHidden) {
      if (hub.classList.contains("is-active")) shutdown();
      returnButton.classList.remove("is-visible");
    } else if (homeWasHidden && localStorage.getItem("enclaveFutureMode") === "true") {
      syncFutureReturnButton(true);
    }
    homeWasHidden = isHidden;
  });
  observer.observe(home,{attributes:true,attributeFilter:["class"]});
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    } else if (hub.classList.contains("is-active")) {
      lastFrame = 0;
      if (!raf) raf = requestAnimationFrame(draw);
    }
  });
  window.addEventListener("resize", () => { if (hub.classList.contains("is-active")) resize(); }, {passive:true});
  window.addEventListener("orientationchange", () => { if (hub.classList.contains("is-active")) resize(); }, {passive:true});

  if (localStorage.getItem("enclaveFutureMode") === "true" && !home.classList.contains("hidden")) syncFutureReturnButton(true);
})();
