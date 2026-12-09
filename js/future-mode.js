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
    <button class="future-voice-trigger" id="futureVoiceButton" type="button" aria-label="Attiva Enclave Voice"></button>
    <button class="future-hub-branch" type="button" data-direction="top" data-target="search">RICERCA UTENTI</button>
    <button class="future-hub-branch" type="button" data-direction="left" data-target="chat">CHAT</button>
    <button class="future-hub-branch" type="button" data-direction="right" data-target="settings">IMPOSTAZIONI</button>
    <button class="future-hub-branch" type="button" data-direction="bottom" data-target="ai">ENCLAVEAI</button>
    <div class="future-hub-caption">ENCLAVE · FUTURE INTERFACE</div>`;
  document.body.appendChild(hub);

  const returnButton = document.createElement("button");
  returnButton.id = "futureReturnButton";
  returnButton.type = "button";
  returnButton.setAttribute("aria-label", "Torna alla navigazione FUTURE");
  returnButton.title = "Navigazione FUTURE";
  returnButton.textContent = "✧";
  document.body.appendChild(returnButton);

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
  const particleCount = () => {
    const compact = window.matchMedia("(pointer: coarse)").matches;
    const minimum = compact ? 650 : 1000;
    const maximum = compact ? 1250 : 2200;
    return Math.max(minimum, Math.min(maximum, Math.round((width * height) / 420)));
  };
  const rand = (min,max) => min + Math.random() * (max-min);

  function resize() {
    const rect = hub.getBoundingClientRect();
    width = Math.max(1, rect.width);
    height = Math.max(1, rect.height);
    dpr = Math.min(window.devicePixelRatio || 1, window.matchMedia("(pointer: coarse)").matches ? 1.35 : 1.8);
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
        size: rand(.8,1.9),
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
    const speaking = hub.classList.contains("is-speaking");
    // A procedural energy envelope keeps the particle shell alive while EnclaveAI speaks.
    const voiceEnergy = speaking ? (.5 + .5 * Math.sin(now * .009)) : 0;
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
      const speechRipple = speaking
        ? (.026 * Math.sin(p.seed * 2.8 - now * .006) + .014 * Math.sin(p.seed * 5.2 + now * .009)) * (.35 + voiceEnergy)
        : 0;
      const pulse = 1 + .035*Math.sin(now*.0011+p.seed*2) + (speaking ? .035 * voiceEnergy : 0);
      const organic = 1 + .075*Math.sin(p.seed+now*.0007*p.drift) + .035*Math.cos(p.seed*2-now*.0004) + speechRipple;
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
    ctx.lineWidth=.55;
    for(let i=0;i<projected.length;i+=2) {
      const a=projected[i];
      for(let j=i+7;j<Math.min(i+22,projected.length);j+=5) {
        const b=projected[j];
        const dx=a.x-b.x,dy=a.y-b.y,dist=dx*dx+dy*dy;
        if(dist < radius*radius*.085 && a.z>-.35 && b.z>-.35) {
          const alpha=(1-Math.sqrt(dist)/(radius*.292))*(speaking ? .17 + voiceEnergy*.08 : .11)*Math.min(a.alpha,b.alpha);
          ctx.strokeStyle=`rgba(44,177,255,${alpha})`;
          ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();
        }
      }
    }

    // No pre-drawn orb: the luminous shell is made entirely from the projected particles.

    // Soft overlapping particle fields create a continuous shell during formation.
    // The luminous volume is accumulated from the particles themselves, never from a fixed orb image.
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for(const p of projected) {
      if(p.alpha<.012) continue;
      const flicker=.82+.18*Math.sin(now*.0017+p.x*.014+p.y*.011);
      const voiceFlicker = speaking ? (.78 + .22 * Math.sin(now * .012 + p.x * .035 + p.y * .027)) : 1;
      const a=p.alpha*flicker*(speaking ? .9 + voiceEnergy*.24 : 1);
      const haloRadius=p.size*(speaking ? 8.8+voiceEnergy*2.4 : 7.2);
      ctx.beginPath();
      ctx.fillStyle=`rgba(${Math.round(24+35*p.front)},${Math.round(130+90*p.front)},255,${a*.075})`;
      ctx.shadowBlur=haloRadius;
      ctx.shadowColor=`rgba(34,174,255,${a*(speaking ? .48 : .34)})`;
      ctx.arc(p.x,p.y,haloRadius*.18,0,Math.PI*2);
      ctx.fill();

      ctx.beginPath();
      ctx.fillStyle=`rgba(${Math.round(55+35*p.front)},${Math.round(166+82*p.front)},255,${a})`;
      ctx.shadowBlur=4+p.front*8+(speaking ? 6+voiceFlicker*8 : 0);
      ctx.shadowColor=`rgba(28,164,255,${a*.92})`;
      ctx.arc(p.x,p.y,p.size*(speaking ? 1.08 : 1),0,Math.PI*2);
      ctx.fill();
    }
    ctx.restore();
    ctx.shadowBlur=0;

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
      // L'animazione iniziale è finita: solo ora il pulsante microfono può comparire.
      hub.classList.remove("is-opening");
      hub.classList.add("is-voice-ready");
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
      hub.classList.remove("is-voice-ready");
    } else {
      hub.classList.remove("is-opening");
    }
    if (!raf) raf = requestAnimationFrame(draw);
  }

  function dissolveSettingsScreen() {
    const overlay = document.getElementById("enclaveSettingsOverlay");
    const panel = overlay?.querySelector(".enclave-settings-panel");
    if (!overlay || overlay.classList.contains("hidden") || !panel || settingsDissolveActive) return false;
    overlay.dataset.futureDissolving = "true";
    settingsDissolveActive = true;

    // Prepare the destination canvas before sampling. The same particle objects
    // created below will be adopted by the live orb at the end of this animation.
    resize();
    hub.classList.remove("is-voice-ready");
    hub.classList.add("is-opening");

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

    // Sample the real settings surfaces and glyphs; no generic particle cloud
    // is substituted during the handoff.
    for (const {el, r} of surfaces) {
      const style = getComputedStyle(el);
      const bg = style.backgroundColor;
      const fg = style.color || "#dff7ff";
      const opaque = bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)";
      const step = Math.max(4, Math.min(8, Math.round(Math.sqrt((r.width*r.height)/1800))));
      for (let y = r.top + 1; y < r.bottom; y += step) {
        for (let x = r.left + 1; x < r.right; x += step) {
          const edge = x-r.left < step || r.right-x < step || y-r.top < step || r.bottom-y < step;
          if (opaque ? Math.random() < .42 : edge && Math.random() < .18) {
            addSample(x, y, opaque ? bg : fg, rand(1.1, 2.3));
          }
        }
      }
    }

    // Text is sampled per glyph rectangle, so the letters themselves dissolve.
    const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    let textNode;
    while ((textNode = walker.nextNode())) {
      if (!textNode.nodeValue.trim()) continue;
      const range = document.createRange();
      const parent = textNode.parentElement;
      const color = parent ? getComputedStyle(parent).color : "#dff7ff";
      for (let i = 0; i < textNode.nodeValue.length; i++) {
        range.setStart(textNode, i);
        range.setEnd(textNode, i + 1);
        const r = range.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const n = Math.max(1, Math.ceil((r.width*r.height)/5));
        for (let k = 0; k < n; k++) {
          addSample(r.left + Math.random()*r.width, r.top + Math.random()*r.height, color, rand(.8, 1.65));
        }
      }
    }

    if (!samples.length) {
      layer.remove();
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
    const targetCount = particleCount();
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
          size: rand(.8, 1.65)
        });
      }
    }

    const duration = 2250;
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
        size: Math.max(.8, Math.min(1.9, sample.size * .78)),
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
        sourceRgb: colorRgb(sample.color),
        targetRgb: [
          Math.round(55 + 35 * ((targetZ + 1) / 2)),
          Math.round(166 + 82 * ((targetZ + 1) / 2)),
          255
        ],
        mx: cx + Math.cos(angle) * outward,
        my: cy + Math.sin(angle) * outward,
        tx: cx + targetX * breathe * depth,
        ty: cy + targetY * breathe * depth,
        delay: Math.random() * .22,
        phase: Math.random() * Math.PI * 2
      };
    });

    panel.classList.add("future-settings-disintegrating");
    let hubActivated = false;

    function render(now) {
      if (localStorage.getItem("enclaveFutureMode") !== "true" || home.classList.contains("hidden")) {
        layer.remove();
        overlay.dataset.futureDissolving = "false";
        panel.classList.remove("future-settings-disintegrating");
        settingsDissolveActive = false;
        hub.classList.remove("is-active", "is-opening", "is-voice-ready");
        return;
      }

      const t = Math.min(1, (now - startAt) / duration);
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
        const rgb = p.sourceRgb.map((channel, index) =>
          Math.round(channel + (p.targetRgb[index] - channel) * colorMix)
        );
        const size = p.sphere.size * (.72 + .28 * local);
        const front = (p.sphere.z + 1) / 2;
        const sourceAlpha = .96 * (.78 + .22 * Math.sin(now * .008 + p.phase));
        const targetAlpha = (.22 + front * .78) * p.sphere.alpha
          * (.82 + .18 * Math.sin(now * .0017 + x * .014 + y * .011));
        const particleAlpha = sourceAlpha + (targetAlpha - sourceAlpha) * colorMix;
        paint.globalAlpha = 1;

        // Match the live orb's halo and core so the canvas handoff does not
        // change particle identity, size, position, or color at the final frame.
        paint.beginPath();
        paint.fillStyle = `rgba(${Math.round(24 + 35 * front)},${Math.round(130 + 90 * front)},255,${particleAlpha * .075})`;
        paint.shadowBlur = size * 7.2;
        paint.shadowColor = `rgba(34,174,255,${particleAlpha * .34})`;
        paint.arc(x, y, size * 7.2 * .18, 0, Math.PI * 2);
        paint.fill();

        paint.beginPath();
        paint.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${particleAlpha})`;
        paint.shadowBlur = 4 + front * 8;
        paint.shadowColor = `rgba(28,164,255,${particleAlpha * .92})`;
        paint.arc(x, y, size, 0, Math.PI * 2);
        paint.fill();
      }

      paint.globalAlpha = 1;
      paint.globalCompositeOperation = "source-over";
      paint.shadowBlur = 0;

      // Fade the hub in behind the dissolving field, but do not draw a second orb.
      if (!hubActivated && t >= (duration - 720) / duration) {
        hubActivated = true;
        hub.classList.add("is-active");
      }

      if (t < 1) {
        requestAnimationFrame(render);
      } else {
        // Hand the very same particle objects to the live canvas. No reseeding,
        // second sphere, or end-of-animation replacement is performed.
        particles = dots.map(dot => dot.sphere);
        active = true;
        phase = "running";
        phaseStarted = now;
        lastFrame = 0;
        hub.classList.add("is-active", "is-voice-ready");
        hub.classList.remove("is-opening", "is-shutting-down", "is-routing");

        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        draw(now);

        layer.remove();
        overlay.classList.add("hidden");
        panel.classList.remove("future-settings-disintegrating");
        overlay.dataset.futureDissolving = "false";
        settingsDissolveActive = false;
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
        hub.classList.remove("is-opening", "is-voice-ready");
        phase = "running";
        phaseStarted = performance.now();
        active = true;
        if (!raf) raf = requestAnimationFrame(draw);

        if (animate && reducedMotion) {
          hub.classList.add("is-opening");
          requestAnimationFrame(() => {
            hub.classList.remove("is-opening");
            hub.classList.add("is-voice-ready");
          });
        } else {
          hub.classList.add("is-voice-ready");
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
      returnButton.classList.add("is-visible");
      document.getElementById("chatSearch")?.focus({ preventScroll: true });
      return;
    }
    restoreSearch();
    hub.classList.remove("is-searching");
    // Each destination exits the hub before opening its existing Enclave view.
    if (target === "settings") {
      futureDestination = "settings";
      hub.classList.remove("is-active"); hub.classList.add("is-routing");
      startAnimation("routing");
      window.setTimeout(() => { returnButton.classList.add("is-visible"); document.getElementById("settingsButton")?.click(); }, 180);
      return;
    }
    futureDestination = target;
    hub.classList.remove("is-active");
    hub.classList.add("is-routing");
    startAnimation("routing");
    window.setTimeout(() => {
      returnButton.classList.add("is-visible");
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

  hub.querySelectorAll(".future-hub-branch").forEach(button => {
    button.addEventListener("click", () => routeAway(button.dataset.target));
  });
  returnButton.addEventListener("click", () => showHub(false));
  searchResults?.addEventListener("click", event => {
    const result = event.target.closest(".search-result, .user-result");
    if (!result || !hub.classList.contains("is-searching")) return;
    // The original Enclave result handler opens the private conversation.
    // FUTURE only gets out of the way; it must never replace that navigation.
    window.setTimeout(() => {
      hub.classList.remove("is-active", "is-searching", "is-routing");
      restoreSearch();
      returnButton.classList.add("is-visible");
      futureDestination = "search-chat";
    }, 0);
  });

  // Escape / native close gestures return directly to the orb when search is empty.
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && hub.classList.contains("is-searching")) {
      event.preventDefault(); showHub();
    }
  });

  // EnclaveAI is an independent destination. Its own close button/backdrop
  // returns to FUTURE, never to the classic conversation list.
  const aiObserver = new MutationObserver(() => {
    const ai = document.getElementById("enclaveAIOverlay");
    if (futureDestination === "ai" && !ai && !hub.classList.contains("is-active") && !home.classList.contains("hidden")) {
      futureDestination = null;
      showHub();
    }
  });
  aiObserver.observe(document.body, { childList: true, subtree: true });

  document.addEventListener("enclave:future-mode-change", event => {
    if (event.detail?.enabled) showHub(true);
    else {
      futureDestination = null;
      shutdown();
    }
  });

  // The classic chat view owns its composer: the floating FUTURE return control
  // is hidden while a private conversation or group is actually open.
  const activeChatView = document.getElementById("activeChat");
  const syncReturnButtonWithChat = () => {
    const chatOpen = !!activeChatView && !activeChatView.classList.contains("hidden");
    if (chatOpen) returnButton.classList.remove("is-visible");
    else if (futureDestination === "chat" || futureDestination === "search-chat") returnButton.classList.add("is-visible");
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
      if (settings.classList.contains("hidden") && !(nicknameEditor && !nicknameEditor.classList.contains("hidden"))) showHub(false);
    }, 80);
  });
  settingsCloseObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });

  const observer = new MutationObserver(() => {
    const isHidden = home.classList.contains("hidden");
    if (isHidden) {
      if (hub.classList.contains("is-active")) shutdown();
      returnButton.classList.remove("is-visible");
    } else if (homeWasHidden && localStorage.getItem("enclaveFutureMode") === "true") {
      showHub();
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

  if (localStorage.getItem("enclaveFutureMode") === "true" && !home.classList.contains("hidden")) showHub(false);
})();
