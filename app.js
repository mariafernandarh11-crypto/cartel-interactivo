(() => {
  const playBtn = document.getElementById("playBtn");
  const camBtn = document.getElementById("camBtn");
  const restartBtn = document.getElementById("restart");
  const audioEl = document.getElementById("audio");
  const hintEl = document.getElementById("hint");

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { alpha: false });
  document.body.appendChild(canvas);

  let DPR = 1;
  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 1);
    canvas.width = Math.floor(window.innerWidth * DPR);
    canvas.height = Math.floor(window.innerHeight * DPR);
    canvas.style.width = window.innerWidth + "px";
    canvas.style.height = window.innerHeight + "px";
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  }
  resize();
  window.addEventListener("resize", resize);

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (a, b, x) => {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };

  const COLORS = {
    black:      [0, 0, 0],
    ink:        [7, 10, 20],
    deepBlue:   [33, 47, 96],
    blue:       [102, 124, 255],
    cyan:       [94, 220, 255],
    ice:        [220, 240, 255],
    lavender:   [190, 164, 255],
    violet:     [148, 101, 240],
    magenta:    [240, 112, 214],
    rose:       [255, 164, 210]
  };

  function mixRGB(a, b, t) {
    return [
      Math.round(lerp(a[0], b[0], t)),
      Math.round(lerp(a[1], b[1], t)),
      Math.round(lerp(a[2], b[2], t))
    ];
  }

  function rgba(rgb, a = 1) {
    return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
  }

  // ---------------- AUDIO ----------------
  let audioCtx = null;
  let analyser = null;
  let sourceNode = null;
  let freqData = null;
  let gainNode = null;
  let audioReady = false;
  let beatFlash = 0;
  let lastPulse = 0;
  let fadeStarted = false;
  const FADE_OUT_SECONDS = 6;

  const audioState = {
    level: 0,
    bass: 0,
    mid: 0,
    treble: 0
  };

  function createAudio() {
    if (audioReady) return;

    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.91;

    gainNode = audioCtx.createGain();
    gainNode.gain.value = 1;

    sourceNode = audioCtx.createMediaElementSource(audioEl);
    sourceNode.connect(analyser);
    analyser.connect(gainNode);
    gainNode.connect(audioCtx.destination);

    freqData = new Uint8Array(analyser.frequencyBinCount);
    audioReady = true;
  }

  function triggerFadeOut() {
    if (!audioReady || !gainNode || !audioEl.duration || fadeStarted) return;

    fadeStarted = true;
    const now = audioCtx.currentTime;
    gainNode.gain.cancelScheduledValues(now);
    gainNode.gain.setValueAtTime(gainNode.gain.value, now);
    gainNode.gain.linearRampToValueAtTime(0.0001, now + FADE_OUT_SECONDS);
  }

  async function startAudio() {
    try {
      createAudio();
      if (audioCtx.state === "suspended") await audioCtx.resume();
      await audioEl.play();
      if (playBtn) playBtn.textContent = "Audio ON";
    } catch {
      if (playBtn) playBtn.textContent = "Activa audio";
    }
  }

  if (playBtn) playBtn.addEventListener("click", startAudio);

  function sampleBand(fromHz, toHz) {
    if (!analyser || !freqData || !audioCtx) return 0;
    const nyquist = audioCtx.sampleRate / 2;
    const start = Math.floor((fromHz / nyquist) * freqData.length);
    const end = Math.floor((toHz / nyquist) * freqData.length);
    let sum = 0;
    let count = 0;
    for (let i = start; i <= end && i < freqData.length; i++) {
      sum += freqData[i];
      count++;
    }
    return count ? (sum / count) / 255 : 0;
  }

  function analyzeAudio(dt) {
    if (!audioReady || !analyser || audioEl.paused) {
      beatFlash = Math.max(0, beatFlash - dt * 1.35);
      return;
    }

    analyser.getByteFrequencyData(freqData);

    const bass = sampleBand(20, 180);
    const mid = sampleBand(180, 2200);
    const treble = sampleBand(2200, 8000);
    const level = clamp(bass * 0.55 + mid * 0.30 + treble * 0.15, 0, 1);
    const pulse = clamp(bass * 1.08 + mid * 0.14, 0, 1);

    const k = clamp(dt * 6.5, 0.04, 0.13);
    audioState.level = lerp(audioState.level, level, k);
    audioState.bass = lerp(audioState.bass, bass, k);
    audioState.mid = lerp(audioState.mid, mid, k);
    audioState.treble = lerp(audioState.treble, treble, k);

    if (pulse - lastPulse > 0.10 && pulse > 0.30) beatFlash = 1;
    lastPulse = pulse;
    beatFlash = Math.max(0, beatFlash - dt * 1.35);
  }

  // ---------------- CAMERA: SOLO ESTADO / COLOR ----------------
  const video = document.createElement("video");
  video.playsInline = true;
  video.muted = true;
  video.autoplay = true;

  const vCanvas = document.createElement("canvas");
  const vCtx = vCanvas.getContext("2d", { willReadFrequently: true });
  vCanvas.width = 32;
  vCanvas.height = 24;

  let camReady = false;
  let prevFrame = null;
  let motionSkip = 0;

  const motion = {
    intensity: 0,
    tint: 0,
    noMotionFor: 0,
    dominant: 0
  };

  async function startCamera() {
    try {
      if (video.srcObject) video.srcObject.getTracks().forEach(t => t.stop());
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: "user",
          width: { ideal: 320 },
          height: { ideal: 240 }
        },
        audio: false
      });
      video.srcObject = stream;
      await video.play();
      prevFrame = null;
      camReady = true;
      if (camBtn) camBtn.textContent = "Cámara ON";
    } catch {
      camReady = false;
      if (camBtn) camBtn.textContent = "Cámara bloqueada";
    }
  }

  if (camBtn) camBtn.addEventListener("click", startCamera);

  function analyzeMotion(dt) {
    if (!camReady || !video.videoWidth) return;

    motionSkip = (motionSkip + 1) % 10;
    if (motionSkip !== 0) return;

    vCtx.drawImage(video, 0, 0, vCanvas.width, vCanvas.height);
    const img = vCtx.getImageData(0, 0, vCanvas.width, vCanvas.height);
    const data = img.data;

    if (!prevFrame) {
      prevFrame = new Uint8ClampedArray(data);
      return;
    }

    let sum = 0;
    let sx = 0;
    let sy = 0;
    let count = 0;

    for (let y = 0; y < vCanvas.height; y += 2) {
      for (let x = 0; x < vCanvas.width; x += 2) {
        const i = (y * vCanvas.width + x) * 4;
        const lum = data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722;
        const old = prevFrame[i] * 0.2126 + prevFrame[i + 1] * 0.7152 + prevFrame[i + 2] * 0.0722;
        const d = Math.abs(lum - old);
        if (d > 16) {
          sum += d;
          sx += x;
          sy += y;
          count++;
        }
      }
    }

    prevFrame.set(data);

    const area = (vCanvas.width / 2) * (vCanvas.height / 2);
    const intensity = clamp((sum / (area * 36)) * 1.10, 0, 1);

    motion.intensity = lerp(motion.intensity, intensity, 0.07);
    motion.tint = lerp(motion.tint, intensity, 0.05);

    if (intensity > 0.05) motion.noMotionFor = 0;
    else motion.noMotionFor += dt;

    const mx = count ? sx / count : vCanvas.width * 0.5;
    const my = count ? sy / count : vCanvas.height * 0.5;
    motion.dominant =
      Math.abs(mx - vCanvas.width * 0.5) > Math.abs(my - vCanvas.height * 0.5) ? 1 : 2;
  }

  // ---------------- STATES ----------------
  const sceneState = {
    current: "idle",
    idleBlend: 1,
    movingBlend: 0,
    restBlend: 0
  };

  function enterState(next) {
    if (sceneState.current === next) return;
    sceneState.current = next;
  }

  function updateSceneState() {
    if (motion.intensity > 0.06) {
      enterState("moving");
    } else {
      if (sceneState.current === "moving" && motion.noMotionFor > 1.2) enterState("rest");
      if (sceneState.current === "rest" && motion.noMotionFor > 4.5) enterState("idle");
    }

    sceneState.idleBlend = lerp(sceneState.idleBlend, sceneState.current === "idle" ? 1 : 0, 0.04);
    sceneState.movingBlend = lerp(sceneState.movingBlend, sceneState.current === "moving" ? 1 : 0, 0.04);
    sceneState.restBlend = lerp(sceneState.restBlend, sceneState.current === "rest" ? 1 : 0, 0.04);
  }

  // ---------------- TIMELINE ----------------
  function progressNorm() {
    if (!audioEl || !Number.isFinite(audioEl.duration) || audioEl.duration <= 0) return 0;
    return clamp(audioEl.currentTime / audioEl.duration, 0, 1);
  }

  function timeline(t) {
    const p = progressNorm() || clamp((t % 60) / 60, 0, 1);
    return {
      p,
      introDark: 1 - smoothstep(0.02, 0.10, p),
      introPoints: smoothstep(0.06, 0.18, p),
      introRows: smoothstep(0.14, 0.28, p),
      develop: smoothstep(0.24, 0.56, p),
      bloom: smoothstep(0.52, 0.76, p),
      outro: smoothstep(0.82, 0.98, p)
    };
  }

  // ---------------- GRID / ROWS ----------------
  const GRID_X = 42;
  const GRID_Y = 18;
  const modules = [];
  const stars = [];

  function buildModules() {
    modules.length = 0;
    for (let y = 0; y < GRID_Y; y++) {
      for (let x = 0; x < GRID_X; x++) {
        modules.push({
          gx: x,
          gy: y,
          u: x / (GRID_X - 1),
          v: y / (GRID_Y - 1),
          glow: 0
        });
      }
    }
  }

  function buildStars() {
    stars.length = 0;
    for (let i = 0; i < 42; i++) {
      stars.push({
        x: Math.random(),
        y: Math.random(),
        s: Math.random() * 1.0 + 0.4,
        a: Math.random() * 0.16 + 0.05,
        tw: Math.random() * 9999
      });
    }
  }

  buildModules();
  buildStars();

  function colorField(u, v, t, camTint) {
    const base = mixRGB(
      mixRGB(COLORS.ink, COLORS.deepBlue, 0.58 + 0.06 * Math.sin(u * 3 + t * 0.10)),
      COLORS.blue,
      0.10 + 0.04 * Math.sin(v * 2.4 - t * 0.08)
    );

    let rgb = base;
    rgb = mixRGB(rgb, COLORS.lavender, audioState.level * 0.08);
    rgb = mixRGB(rgb, COLORS.cyan, audioState.treble * 0.06);
    rgb = mixRGB(rgb, COLORS.rose, beatFlash * 0.05);
    rgb = mixRGB(rgb, COLORS.violet, sceneState.restBlend * 0.10);

    if (camTint > 0.001) {
      const camColor = motion.dominant === 1 ? COLORS.cyan : COLORS.magenta;
      rgb = mixRGB(rgb, camColor, camTint * 0.16);
    }

    return rgb;
  }

  function drawModule(x, y, w, h, rgb, alpha) {
    ctx.fillStyle = rgba(rgb, alpha);
    ctx.fillRect(x - w * 0.5, y - h * 0.5, w, h);

    const hi = mixRGB(rgb, COLORS.ice, 0.18);
    ctx.fillStyle = rgba(hi, alpha * 0.22);
    ctx.fillRect(x - w * 0.5, y - h * 0.5, w, Math.max(1, h * 0.10));

    const core = mixRGB(rgb, COLORS.ice, 0.08);
    ctx.fillStyle = rgba(core, alpha * 0.12);
    ctx.fillRect(x - w * 0.18, y - h * 0.18, w * 0.36, h * 0.36);
  }

  function draw() {
    const t = audioEl && !audioEl.paused ? audioEl.currentTime : performance.now() * 0.001;
    const tl = timeline(t);

    if (audioReady && audioEl.duration && !audioEl.paused) {
      const timeLeft = audioEl.duration - audioEl.currentTime;
      if (timeLeft <= FADE_OUT_SECONDS) {
        triggerFadeOut();
      }
    }

    const bg = ctx.createLinearGradient(0, 0, 0, window.innerHeight);
    bg.addColorStop(0, rgba(COLORS.black, 1));
    bg.addColorStop(1, rgba(COLORS.ink, 1));
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);

    for (let i = 0; i < stars.length; i++) {
      const s = stars[i];
      const tw = 0.5 + 0.5 * Math.sin(t * 0.16 + s.tw);
      const a = s.a * (0.6 + tw * 0.4);
      const col = mixRGB(COLORS.ice, COLORS.lavender, 0.25);
      ctx.fillStyle = rgba(col, a);
      ctx.fillRect(s.x * window.innerWidth, s.y * window.innerHeight, s.s, s.s);
    }

    const cx = window.innerWidth * 0.5;
    const cy = window.innerHeight * 0.53;

    const spreadX = window.innerWidth * 0.62;
    const spreadY = window.innerHeight * 0.30;

    const stepX = spreadX / (GRID_X - 1);
    const stepY = spreadY / (GRID_Y - 1);

    const startX = cx - spreadX * 0.5;
    const startY = cy - spreadY * 0.5;

    const positions = new Array(modules.length);
    const camTint = clamp(motion.tint, 0, 0.16);

    for (let i = 0; i < modules.length; i++) {
      const m = modules[i];
      const u = m.u;
      const v = m.v;
      const gx = m.gx;
      const gy = m.gy;
      const nu = u - 0.5;
      const nv = v - 0.5;

      let x = startX + gx * stepX;
      let y = startY + gy * stepY;

      const rowReveal = smoothstep(0, GRID_Y - 1, gy + tl.introRows * GRID_Y);
      const reveal = clamp(
        tl.introPoints * (0.22 + (1 - Math.abs(nv))) +
        tl.introRows * rowReveal +
        tl.develop +
        tl.bloom +
        tl.outro,
        0,
        1
      );

      const rowWave = Math.sin(v * 6 + t * (0.34 + audioState.bass * 0.34));
      const colWave = Math.cos(u * 4 - t * (0.30 + audioState.mid * 0.26));
      const arch = Math.sin((u + v) * 3.2 + t * 0.22);
      const fold = Math.sin((u - v) * 4.0 - t * 0.20);

      const idleField = rowWave * 0.06 + arch * 0.04;
      const movingField = rowWave * 0.09 + colWave * 0.06 + fold * 0.05;
      const restField = arch * 0.05 + fold * 0.04;

      const field =
        idleField * sceneState.idleBlend +
        movingField * sceneState.movingBlend +
        restField * sceneState.restBlend;

      x += field * 6;
      y += field * 5;

      y += tl.bloom * arch * 6;
      x += tl.outro * nu * 28;
      y += tl.outro * nv * 16;

      const introCollapse = tl.introDark * (1 - Math.abs(nv) * 1.6);
      x = lerp(cx, x, 1 - introCollapse * 0.98);
      y = lerp(cy, y, 1 - introCollapse * 0.98);

      const rgb = colorField(u, v, t, camTint);

      const brightness =
        0.05 +
        audioState.level * 0.05 +
        beatFlash * 0.03 +
        reveal * 0.05;

      m.glow = lerp(m.glow, brightness, 0.06);

      const width = 5.8;
      const height = clamp(
        7.2 + audioState.level * 3.5 + Math.abs(field) * 6 + sceneState.movingBlend * 1.6,
        6,
        15
      );

      positions[i] = {
        x,
        y,
        w: width,
        h: height,
        rgb,
        alpha: clamp(0.13 + m.glow * 0.30, 0.05, 0.42),
        reveal
      };
    }

    if (tl.introRows > 0.02) {
      ctx.lineWidth = 1;
      for (let y = 0; y < GRID_Y; y++) {
        const rowAlpha = 0.004 + tl.introRows * 0.016 + tl.develop * 0.006;
        if (rowAlpha <= 0.003) continue;

        for (let x = 0; x < GRID_X - 1; x++) {
          const a = positions[y * GRID_X + x];
          const b = positions[y * GRID_X + x + 1];
          if (!a || !b) continue;
          if (a.reveal < 0.12 || b.reveal < 0.12) continue;

          ctx.strokeStyle = rgba(mixRGB(a.rgb, b.rgb, 0.5), rowAlpha * Math.min(a.reveal, b.reveal));
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }
    }

    for (let i = 0; i < positions.length; i++) {
      const p = positions[i];
      if (!p || p.reveal < 0.05) continue;
      drawModule(p.x, p.y, p.w, p.h, p.rgb, p.alpha);
    }

    if (tl.introPoints > 0.02 || tl.introRows > 0.02) {
      const r = 10 + tl.introRows * 22 + audioState.level * 5;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, rgba(COLORS.ice, 0.018 + tl.introRows * 0.018));
      g.addColorStop(1, rgba(COLORS.deep, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }

    if (hintEl) {
      const label =
        sceneState.current === "idle"
          ? "IDLE"
          : sceneState.current === "moving"
          ? "MOVIMIENTO"
          : "REPOSO";

      hintEl.textContent =
        `Estado: ${label} · Intro por filas · Transición más cinematográfica · Fade out al final`;
    }
  }

  let last = performance.now();

  function restart() {
    sceneState.current = "idle";
    sceneState.idleBlend = 1;
    sceneState.movingBlend = 0;
    sceneState.restBlend = 0;
    motion.noMotionFor = 0;
    motion.intensity = 0;
    motion.tint = 0;
    buildModules();
    buildStars();

    fadeStarted = false;
    if (gainNode && audioCtx) {
      gainNode.gain.cancelScheduledValues(audioCtx.currentTime);
      gainNode.gain.setValueAtTime(1, audioCtx.currentTime);
    }

    if (audioReady) {
      audioEl.currentTime = 0;
      audioEl.pause();
    }
  }

  if (restartBtn) restartBtn.addEventListener("click", restart);

  function animate(now) {
    requestAnimationFrame(animate);
    const dt = Math.min(0.03, (now - last) / 1000);
    last = now;

    analyzeMotion(dt);
    analyzeAudio(dt);
    updateSceneState();
    draw();
  }

  restart();
  requestAnimationFrame(animate);
})();