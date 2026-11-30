/**
 * Compute 3D road projection parameters for the on-road virtual pacer.
 * gapM = userDistanceM - pacerDistanceM
 * - gapM < 0: pacer is ahead of the runner (visible on the road ahead)
 * - gapM near 0: running side-by-side (visible close ahead)
 * - gapM > 2: runner has passed the pacer (smoothly fades out)
 */
export function computePacerProjection(gapM) {
  const gap = Number(gapM) || 0;
  if (gap > 3.5) {
    return { visible: false, depthZ: 0, scale: 0, opacity: 0, aheadM: 0 };
  }
  // Map gapM <= 3.5 to perspective depth Z (smaller Z = closer & larger)
  const aheadM = Math.max(0, -gap);
  const depthZ = Math.max(1.35, Math.min(18, 2.2 + aheadM * 0.28));
  const scale = 2.5 / depthZ;
  const opacity = gap > 1.2 ? Math.max(0, 1 - (gap - 1.2) / 2.3) : 1;
  return { visible: opacity > 0.02, depthZ, scale, opacity, aheadM };
}

/**
 * Real-time 60fps 2.5D/3D Canvas Virtual Running Scene Engine.
 * - Speed responds smoothly to live runner cadence (SPM).
 * - Renders AI-generated 16:9 horizon backdrop + perspective stone road + sakura trees,
 *   vermilion torii gates, stone lanterns, drifting sakura petals, and an animated
 *   ponytail female pacer running ahead on the path.
 */
export class AiSceneEngine {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d') : null;
    this.scene = null;
    this.skyImg = null;
    this.skyImgLoaded = false;
    this.spriteImages = {};
    this.roadGrainPattern = null;

    this.runningLoop = false;
    this.rafId = null;
    this.lastFrameMs = 0;

    // Live telemetry inputs
    this.targetSpeedMps = 0;
    this.currentSpeedMps = 0;
    this.worldZ = 0;
    this.runnerBobPhase = 0;
    this.currentCurve = 0;
    this.skyPanX = 0;

    // Pacer inputs
    this.pacerEnabled = true;
    this.pacerGender = 'female'; // 'female' | 'male'
    this.pacerGapM = 0;
    this.pacerTargetSpm = 150;
    this.pacerRunPhase = 0;
    this.pacerIsActive = false;

    // World objects
    this.props = [];
    this.petals = [];
    this.oncomingNpcs = [];
    this.npcSpawnTimer = 3.5; // First friendly runner arrives shortly after starting!
    this._initProps();
    this._initPetals(68);
  }

  _initProps() {
    this.props = [];
    const totalDepth = 42;
    const spacing = 3.5;
    const count = Math.floor(totalDepth / spacing);
    const pattern = ['sakura', 'sakura', 'lantern', 'sakura', 'torii', 'sakura'];

    for (let i = 0; i < count; i++) {
      const z = (i + 1) * spacing;
      const type = pattern[i % pattern.length];
      this.props.push({
        z,
        type,
        variant: (i * 37) % 100,
      });
    }
  }

  _initPetals(count) {
    this.petals = Array.from({ length: count }, () => ({
      x: Math.random(),
      y: Math.random(),
      size: 4 + Math.random() * 6,
      vx: -0.025 - Math.random() * 0.045,
      vy: 0.04 + Math.random() * 0.07,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 3.2,
      swayPhase: Math.random() * Math.PI * 2,
      color: Math.random() > 0.3 ? '#fbcfe8' : '#ffe4e6',
    }));
  }

  loadScene(scene) {
    this.scene = scene;
    this.skyImgLoaded = false;
    this.skyImg = null;
    this.spriteImages = {};

    if (typeof Image !== 'undefined') {
      if (scene?.skyImage) {
        const img = new Image();
        img.onload = () => {
          this.skyImg = img;
          this.skyImgLoaded = true;
        };
        img.src = scene.skyImage;
      }
      if (scene?.sprites) {
        for (const [key, src] of Object.entries(scene.sprites)) {
          const sp = new Image();
          sp.onload = () => {
            this.spriteImages[key] = sp;
          };
          sp.src = src;
        }
      }
    }
    this._ensureRoadGrainPattern();
    this._initPetals(scene?.theme?.petalCount ?? 58);
  }

  _ensureRoadGrainPattern() {
    if (this.roadGrainPattern || typeof document === 'undefined' || !this.ctx) return;
    const tile = document.createElement('canvas');
    tile.width = 96;
    tile.height = 96;
    const tctx = tile.getContext('2d');
    if (!tctx) return;
    const imgData = tctx.createImageData(96, 96);
    const d = imgData.data;
    let seed = 7919;
    for (let i = 0; i < d.length; i += 4) {
      seed = (seed * 16807) % 2147483647;
      const v = (seed & 255);
      d[i] = v;
      d[i + 1] = Math.max(0, v - 4);
      d[i + 2] = Math.max(0, v - 10);
      d[i + 3] = 22; // Subtle stone/asphalt grain overlay
    }
    tctx.putImageData(imgData, 0, 0);
    this.roadGrainPattern = this.ctx.createPattern(tile, 'repeat');
  }

  setMotion({
    spm = 0,
    strideLengthM = 0.72,
    pacerEnabled = true,
    pacerGender = 'female',
    pacerGapM = 0,
    pacerTargetSpm = 150,
    isMoving = false,
  }) {
    const cleanSpm = Math.max(0, Number(spm) || 0);
    const cleanStride = Number(strideLengthM) || 0.72;
    // Scene speed scales naturally with live cadence (SPM)
    this.targetSpeedMps = cleanSpm > 0 ? (cleanSpm / 60) * cleanStride * 2.35 : 0;
    this.pacerEnabled = Boolean(pacerEnabled);
    this.pacerGender = pacerGender === 'male' ? 'male' : 'female';
    this.pacerGapM = Number(pacerGapM) || 0;
    this.pacerTargetSpm = Math.max(80, Number(pacerTargetSpm) || 150);
    this.pacerIsActive = Boolean(isMoving || cleanSpm > 0);
  }

  start() {
    if (this.runningLoop || !this.canvas || !this.ctx) return;
    this.runningLoop = true;
    this.lastFrameMs = performance.now();
    this._resize();
    this._onResize = () => this._resize();
    window.addEventListener('resize', this._onResize);

    const loop = (now) => {
      if (!this.runningLoop) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameMs) / 1000));
      this.lastFrameMs = now;
      this._update(dt);
      this._render();
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop() {
    this.runningLoop = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this._onResize) {
      window.removeEventListener('resize', this._onResize);
      this._onResize = null;
    }
  }

  _resize() {
    if (!this.canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(window.innerWidth * dpr);
    this.canvas.height = Math.floor(window.innerHeight * dpr);
    if (this.ctx) {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  _update(dt) {
    // Smooth velocity inertia so acceleration/deceleration feels silky
    const blend = 1 - Math.exp(-dt * 4.5);
    this.currentSpeedMps += (this.targetSpeedMps - this.currentSpeedMps) * blend;
    if (this.currentSpeedMps < 0.02 && this.targetSpeedMps === 0) {
      this.currentSpeedMps = 0;
    }

    const dz = this.currentSpeedMps * dt;
    this.worldZ += dz;

    // Smooth endless winding Kyoto path: gentle left turns, right turns, and straightaways
    const targetCurve =
      Math.sin(this.worldZ * 0.026) * 0.65 +
      Math.sin(this.worldZ * 0.011 + 1.3) * 0.48;
    const curveBlend = 1 - Math.exp(-dt * 2.2);
    this.currentCurve += (targetCurve - this.currentCurve) * curveBlend;
    // Subtle horizon parallax pan as runner rounds bends
    this.skyPanX = Math.max(-140, Math.min(140, this.skyPanX - this.currentCurve * dz * 2.8));

    if (this.currentSpeedMps > 0.1) {
      this.runnerBobPhase += dt * (4.5 + this.currentSpeedMps * 1.1);
    }

    // Advance pacer stride phase at her target cadence
    if (this.pacerIsActive) {
      this.pacerRunPhase += dt * (this.pacerTargetSpm / 60) * Math.PI;
    }

    // Advance roadside props toward camera and recycle cleanly at horizon
    const maxDepth = 42;
    for (const p of this.props) {
      p.z -= dz;
      if (p.z <= 0.45) {
        p.z += maxDepth;
      }
    }

    // Spawn & advance oncoming friendly NPC runners on the opposite (left) side of the path
    if (this.currentSpeedMps > 0.15) {
      this.npcSpawnTimer -= dt;
      if (this.npcSpawnTimer <= 0 && this.oncomingNpcs.length < 2) {
        this._spawnOncomingNpc();
        this.npcSpawnTimer = 6.5 + Math.random() * 7.5;
      }
    }

    for (let i = this.oncomingNpcs.length - 1; i >= 0; i--) {
      const npc = this.oncomingNpcs[i];
      const npcOwnSpeed = 2.6;
      npc.z -= (this.currentSpeedMps + npcOwnSpeed) * dt;
      npc.runPhase += dt * 7.8;
      if (npc.z <= 0.65) {
        this.oncomingNpcs.splice(i, 1);
      }
    }

    // Update drifting sakura petals (wind + forward speed rush)
    const speedBoost = 1 + this.currentSpeedMps * 0.35;
    for (const petal of this.petals) {
      petal.swayPhase += dt * 2.4;
      petal.x += (petal.vx + Math.sin(petal.swayPhase) * 0.018) * dt * speedBoost;
      petal.y += petal.vy * dt * (1 + this.currentSpeedMps * 0.22);
      petal.rot += petal.vrot * dt;
      if (petal.y > 1.05 || petal.x < -0.05) {
        petal.x = Math.random() * 1.15;
        petal.y = -0.05 - Math.random() * 0.12;
      }
    }
  }

  _render() {
    const ctx = this.ctx;
    if (!ctx) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    const theme = this.scene?.theme || {};
    const bobY = this.currentSpeedMps > 0.1 ? Math.sin(this.runnerBobPhase * 2) * 3.2 : 0;
    const horizonY = h * (theme.horizonRatio ?? 0.56) + bobY;

    // 1. Sky & AI-generated Kyoto horizon backdrop
    this._drawBackdrop(ctx, w, h, horizonY, theme);

    // 2. Ground & 3D perspective stone-paved Kyoto road
    this._drawRoad(ctx, w, h, horizonY, theme);

    // 3. Sort roadside props + oncoming NPC runners + on-road virtual pacer by depth (far -> near)
    const renderQueue = [];
    for (const p of this.props) {
      renderQueue.push({ kind: 'prop', z: p.z, prop: p });
    }
    for (const npc of this.oncomingNpcs) {
      renderQueue.push({ kind: 'npc', z: npc.z, npc });
    }

    const pacerProj = this.pacerEnabled ? computePacerProjection(this.pacerGapM) : { visible: false };
    if (pacerProj.visible) {
      renderQueue.push({ kind: 'pacer', z: pacerProj.depthZ, proj: pacerProj });
    }

    renderQueue.sort((a, b) => b.z - a.z);

    for (const item of renderQueue) {
      if (item.kind === 'prop') {
        this._drawProp(ctx, w, h, horizonY, item.prop);
      } else if (item.kind === 'npc') {
        this._drawOncomingNpc(ctx, w, h, horizonY, item.npc);
      } else {
        this._drawVirtualPacer(ctx, w, h, horizonY, item.proj);
      }
    }

    // 4. Foreground falling sakura petals ("櫻吹雪")
    this._drawPetals(ctx, w, h);
  }

  _drawBackdrop(ctx, w, h, horizonY, theme) {
    if (this.skyImgLoaded && this.skyImg) {
      // Draw AI-generated 16:9 Kyoto horizon image with extra horizontal margin for gentle curve panning
      const imgRatio = this.skyImg.width / this.skyImg.height;
      const targetH = Math.max(horizonY + 55, h * 0.64);
      const drawW = Math.max(w + 300, targetH * imgRatio);
      const drawH = drawW / imgRatio;
      const dx = (w - drawW) / 2 + this.skyPanX;
      const dy = Math.min(0, horizonY - drawH * 0.62);
      ctx.drawImage(this.skyImg, dx, dy, drawW, drawH);
    } else {
      const skyGrad = ctx.createLinearGradient(0, 0, 0, horizonY);
      skyGrad.addColorStop(0, theme.skyFallbackTop || '#3b82f6');
      skyGrad.addColorStop(0.65, theme.skyFallbackMid || '#fbcfe8');
      skyGrad.addColorStop(1, theme.skyFallbackBottom || '#fde68a');
      ctx.fillStyle = skyGrad;
      ctx.fillRect(0, 0, w, horizonY + 10);
    }

    // Soft golden-hour atmospheric haze along horizon seam (scene-tinted)
    const [hr, hg, hb] = theme.hazeRgba || [218, 188, 158];
    const hazeGrad = ctx.createLinearGradient(0, horizonY - 75, 0, horizonY + 48);
    hazeGrad.addColorStop(0, `rgba(${hr}, ${hg}, ${hb}, 0)`);
    hazeGrad.addColorStop(0.58, `rgba(${hr}, ${hg}, ${hb}, 0.56)`);
    hazeGrad.addColorStop(1, `rgba(${hr}, ${hg}, ${hb}, 0)`);
    ctx.fillStyle = hazeGrad;
    ctx.fillRect(0, horizonY - 75, w, 123);
  }

  /**
   * Compute horizontal road center X at normalized ground depth t (0 = horizon, 1 = bottom edge).
   * Near feet stays centered; distant road bends smoothly left or right.
   */
  _curveCenterX(w, t) {
    const distFromNear = Math.max(0, 1 - Math.min(1, t));
    return w / 2 + this.currentCurve * Math.pow(distFromNear, 1.95) * w * 0.34;
  }

  _drawRoad(ctx, w, h, horizonY, theme) {
    const groundH = h - horizonY;

    // Lush Kyoto moss/spring grass ground
    const groundGrad = ctx.createLinearGradient(0, horizonY, 0, h);
    groundGrad.addColorStop(0, theme.groundFar || '#596e52');
    groundGrad.addColorStop(1, theme.groundNear || '#2f3e2b');
    ctx.fillStyle = groundGrad;
    ctx.fillRect(0, horizonY, w, groundH + 20);

    // Draw curved perspective stone-paved Kyoto road segment by segment
    const roadTopHalf = w * 0.032;
    const roadBotHalf = w * 0.36;
    const numBands = 32;
    const offset = (this.worldZ * 0.45) % 1;

    for (let i = 0; i < numBands; i++) {
      const t0 = Math.pow(i / numBands, 2.05);
      const t1 = Math.pow((i + 1) / numBands, 2.05);
      const y0 = horizonY + t0 * groundH;
      const y1 = horizonY + t1 * groundH + 1;
      const cx0 = this._curveCenterX(w, t0);
      const cx1 = this._curveCenterX(w, t1);
      const hw0 = roadTopHalf + (roadBotHalf - roadTopHalf) * t0;
      const hw1 = roadTopHalf + (roadBotHalf - roadTopHalf) * t1;

      // Natural weathered stone/gravel path slice with warm shading
      const rVal = Math.round((theme.riverside ? 156 : 142) - t0 * 48);
      const gVal = Math.round((theme.riverside ? 158 : 132) - t0 * 46);
      const bVal = Math.round((theme.riverside ? 160 : 121) - t0 * 44);
      ctx.fillStyle = `rgb(${rVal}, ${gVal}, ${bVal})`;
      ctx.beginPath();
      ctx.moveTo(cx0 - hw0, y0);
      ctx.lineTo(cx0 + hw0, y0);
      ctx.lineTo(cx1 + hw1, y1);
      ctx.lineTo(cx1 - hw1, y1);
      ctx.closePath();
      ctx.fill();

      // If riverside (Taroko / Xiuguluan), draw shimmering turquoise-emerald mountain river along left side
      if (theme.riverside) {
        const rivIn0 = cx0 - hw0 * 1.18;
        const rivOut0 = cx0 - hw0 * 3.45;
        const rivIn1 = cx1 - hw1 * 1.18;
        const rivOut1 = cx1 - hw1 * 3.45;
        const ripple = Math.sin(i * 0.9 - this.worldZ * 1.6) * 8;
        ctx.fillStyle = `rgb(${Math.round(38 + ripple)}, ${Math.round(138 + ripple)}, ${Math.round(134 + ripple * 0.7)})`;
        ctx.beginPath();
        ctx.moveTo(rivOut0, y0);
        ctx.lineTo(rivIn0, y0);
        ctx.lineTo(rivIn1, y1);
        ctx.lineTo(rivOut1, y1);
        ctx.closePath();
        ctx.fill();

        if (i % 3 === Math.floor((this.worldZ * 2) % 3)) {
          ctx.fillStyle = 'rgba(224, 247, 250, 0.24)';
          ctx.beginPath();
          ctx.moveTo(rivOut0 + (rivIn0 - rivOut0) * 0.28, y0);
          ctx.lineTo(rivIn0 - (rivIn0 - rivOut0) * 0.16, y0);
          ctx.lineTo(rivIn1 - (rivIn1 - rivOut1) * 0.16, y1);
          ctx.lineTo(rivOut1 + (rivIn1 - rivOut1) * 0.28, y1);
          ctx.closePath();
          ctx.fill();
        }
      }

      // Subtle dappled tree-canopy sunlight & stone-paver shadows moving along the road
      const bandParity = Math.floor(i - offset * 2) % 2 === 0;
      if (bandParity) {
        ctx.fillStyle = 'rgba(28, 24, 20, 0.08)';
        ctx.beginPath();
        ctx.moveTo(cx0 - hw0, y0);
        ctx.lineTo(cx0 + hw0, y0);
        ctx.lineTo(cx1 + hw1, y1);
        ctx.lineTo(cx1 - hw1, y1);
        ctx.closePath();
        ctx.fill();
      }

      // Natural mossy granite curb stones along path edges
      const curbW0 = Math.max(1.5, hw0 * 0.052);
      const curbW1 = Math.max(2, hw1 * 0.052);
      ctx.fillStyle = bandParity ? 'rgba(162, 154, 142, 0.72)' : 'rgba(122, 118, 108, 0.72)';

      // Left curb
      ctx.beginPath();
      ctx.moveTo(cx0 - hw0 - curbW0, y0);
      ctx.lineTo(cx0 - hw0, y0);
      ctx.lineTo(cx1 - hw1, y1);
      ctx.lineTo(cx1 - hw1 - curbW1, y1);
      ctx.closePath();
      ctx.fill();

      // Right curb
      ctx.beginPath();
      ctx.moveTo(cx0 + hw0, y0);
      ctx.lineTo(cx0 + hw0 + curbW0, y0);
      ctx.lineTo(cx1 + hw1 + curbW1, y1);
      ctx.lineTo(cx1 + hw1, y1);
      ctx.closePath();
      ctx.fill();
    }

    // Apply subtle photographic stone/gravel micro-grain over the ground & road
    if (this.roadGrainPattern) {
      ctx.save();
      ctx.fillStyle = this.roadGrainPattern;
      ctx.fillRect(0, horizonY, w, groundH);
      ctx.restore();
    }

    // Soft curved center stone seam line
    ctx.strokeStyle = 'rgba(255, 238, 224, 0.16)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      const sx = this._curveCenterX(w, t);
      const sy = horizonY + t * groundH;
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.stroke();
  }

  _project(w, h, horizonY, z) {
    const groundH = h - horizonY;
    const persp = 2.6 / Math.max(0.45, z);
    const t = Math.min(1.4, persp * 0.36);
    const y = horizonY + t * groundH;
    const centerX = this._curveCenterX(w, t);
    const roadTopHalf = w * 0.032;
    const roadBotHalf = w * 0.36;
    const roadHalfW = roadTopHalf + (roadBotHalf - roadTopHalf) * t;
    return { centerX, y, scale: persp, roadHalfW, alpha: Math.min(1, Math.max(0, (42 - z) / 8)) };
  }

  _drawProp(ctx, w, h, horizonY, prop) {
    const { centerX: cx, y, scale, roadHalfW, alpha } = this._project(w, h, horizonY, prop.z);
    if (alpha <= 0.02 || y < horizonY - 5) return;

    ctx.save();
    ctx.globalAlpha = alpha;

    if (prop.type === 'torii') {
      this._drawToriiGate(ctx, cx, y, roadHalfW, scale);
    } else if (prop.type === 'lantern') {
      const offset = roadHalfW * 1.18;
      this._drawStoneLantern(ctx, cx - offset, y, scale, -1);
      this._drawStoneLantern(ctx, cx + offset, y, scale, 1);
    } else {
      const isRiverside = Boolean(this.scene?.theme?.riverside);
      const leftOffset = isRiverside ? roadHalfW * 3.7 : roadHalfW * 1.28;
      const rightOffset = roadHalfW * 1.28;
      this._drawSakuraTree(ctx, cx - leftOffset, y, scale, -1, prop.variant);
      this._drawSakuraTree(ctx, cx + rightOffset, y, scale, 1, prop.variant + 17);
    }

    ctx.restore();
  }

  _drawSakuraTree(ctx, x, groundY, scale, side, seed) {
    // Soft ground contact shadow
    ctx.fillStyle = 'rgba(20, 24, 18, 0.28)';
    ctx.beginPath();
    ctx.ellipse(x, groundY + 2 * scale, 58 * scale, 12 * scale, 0, 0, Math.PI * 2);
    ctx.fill();

    const sp = this.spriteImages.tree || this.spriteImages.sakura;
    if (sp) {
      const drawH = (this.scene?.theme?.treeHeightScale ?? 265) * scale;
      const drawW = drawH * (sp.width / sp.height);
      ctx.save();
      ctx.translate(x, groundY + 4 * scale);
      if (side > 0 || seed % 2 === 1) {
        ctx.scale(-1, 1);
      }
      ctx.drawImage(sp, -drawW / 2, -drawH, drawW, drawH);
      ctx.restore();
      return;
    }

    // Fallback procedural tree while sprite loads
    const trunkH = 95 * scale;
    const trunkW = 14 * scale;
    ctx.strokeStyle = '#3b2820';
    ctx.lineWidth = Math.max(2, trunkW);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x, groundY);
    ctx.lineTo(x, groundY - trunkH);
    ctx.stroke();
  }

  _drawToriiGate(ctx, cx, groundY, roadHalfW, scale) {
    const sp = this.spriteImages.gate || this.spriteImages.torii;
    if (sp) {
      // Scale archway/torii so its pillars naturally straddle the curved road!
      const widthMult = this.scene?.theme?.gateWidthMult ?? 3.1;
      const targetW = Math.max(roadHalfW * widthMult, 270 * scale);
      const targetH = targetW * (sp.height / sp.width);
      ctx.drawImage(sp, cx - targetW / 2, groundY - targetH + 4 * scale, targetW, targetH);
      return;
    }

    // Fallback while sprite loads
    const pillarX = roadHalfW * 1.16;
    const gateH = 265 * scale;
    const pillarW = Math.max(3, 18 * scale);
    ctx.fillStyle = '#b91c1c';
    ctx.fillRect(cx - pillarX - pillarW / 2, groundY - gateH, pillarW, gateH);
    ctx.fillRect(cx + pillarX - pillarW / 2, groundY - gateH, pillarW, gateH);
    ctx.fillRect(cx - pillarX * 1.3, groundY - gateH, pillarX * 2.6, Math.max(3, 18 * scale));
  }

  _drawStoneLantern(ctx, x, groundY, scale, side = -1) {
    ctx.fillStyle = 'rgba(20, 24, 18, 0.28)';
    ctx.beginPath();
    ctx.ellipse(x, groundY + 1.5 * scale, 16 * scale, 4.5 * scale, 0, 0, Math.PI * 2);
    ctx.fill();

    const sp = this.spriteImages.post || this.spriteImages.lantern;
    if (sp) {
      const theme = this.scene?.theme || {};
      const drawH = (theme.postHeightScale ?? 74) * scale;
      const drawW = drawH * (sp.width / sp.height);
      ctx.save();
      ctx.translate(x, groundY + 2 * scale);
      if (theme.postFlipRight && side > 0) {
        ctx.scale(-1, 1);
      }
      ctx.drawImage(sp, -drawW / 2, -drawH, drawW, drawH);
      ctx.restore();
      return;
    }

    const h = 44 * scale;
    const w = 14 * scale;
    ctx.fillStyle = '#9ca3af';
    ctx.fillRect(x - w * 0.35, groundY - h * 0.7, w * 0.7, h * 0.7);
  }

  /**
   * Draw the enlarged animated on-road virtual pacer (female with swaying ponytail OR athletic male).
   */
  _drawVirtualPacer(ctx, w, h, horizonY, proj) {
    const { centerX: cx, y, scale, roadHalfW } = this._project(w, h, horizonY, proj.depthZ);
    const isMale = this.pacerGender === 'male';
    const s = scale * (isMale ? 2.08 : 1.96); // Extra-large hero scale for vivid visibility on TV
    const x = cx + roadHalfW * 0.14;
    const phase = this.pacerRunPhase;
    const isRunning = this.pacerIsActive;

    const bounce = isRunning ? Math.abs(Math.sin(phase)) * 8.5 * s : 0;
    const stride = isRunning ? Math.sin(phase) : 0;
    const oppStride = isRunning ? -Math.sin(phase) : 0;
    const hipSway = isRunning ? Math.sin(phase) * (isMale ? 1.6 : 2.5) * s : 0;

    ctx.save();
    ctx.globalAlpha = proj.opacity;

    // 1. Grounded running shadow
    ctx.fillStyle = 'rgba(15, 23, 42, 0.36)';
    ctx.beginPath();
    ctx.ellipse(x, y + 2 * s, 22 * s * (1 - bounce / (70 * s + 1)), 6 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    const baseY = y - bounce;
    const skinTone = isMale ? '#ebb693' : '#f5c6aa';
    const shoeAccent = isMale ? '#38bdf8' : '#fb7185';

    // 2. Athletic Legs (alternating stride)
    const drawLeg = (side, swing) => {
      const hipX = x + hipSway + side * (isMale ? 7.4 : 6.5) * s;
      const hipY = baseY - 46 * s;
      const lift = Math.max(0, swing) * 14 * s;
      const kneeX = hipX + side * 1.2 * s;
      const kneeY = baseY - 23 * s - lift * 0.7;
      const footX = hipX + side * 0.8 * s;
      const footY = baseY - 2 * s - lift;

      ctx.strokeStyle = skinTone;
      ctx.lineWidth = Math.max(2, (isMale ? 8.2 : 7.2) * s);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(hipX, hipY);
      ctx.lineTo(kneeX, kneeY);
      ctx.stroke();

      ctx.lineWidth = Math.max(1.8, (isMale ? 6.2 : 5.4) * s);
      ctx.beginPath();
      ctx.moveTo(kneeX, kneeY);
      ctx.lineTo(footX, footY);
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.ellipse(footX, footY + 1.5 * s, (isMale ? 5.8 : 5.2) * s, 3.4 * s, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = shoeAccent;
      ctx.fillRect(footX - 4.5 * s, footY + 1.2 * s, 9 * s, 2.3 * s);
    };

    if (stride >= 0) {
      drawLeg(-1, oppStride);
      drawLeg(1, stride);
    } else {
      drawLeg(1, stride);
      drawLeg(-1, oppStride);
    }

    // 3. Running Shorts
    const waistY = baseY - 60 * s;
    const hipY = baseY - 45 * s;
    ctx.fillStyle = isMale ? '#0f172a' : '#1e293b';
    ctx.beginPath();
    if (isMale) {
      ctx.moveTo(x + hipSway - 11.5 * s, waistY + 2 * s);
      ctx.lineTo(x + hipSway - 13.5 * s, hipY + 9 * s);
      ctx.lineTo(x + hipSway - 1.8 * s, hipY + 9 * s);
      ctx.lineTo(x + hipSway, hipY + 2 * s);
      ctx.lineTo(x + hipSway + 1.8 * s, hipY + 9 * s);
      ctx.lineTo(x + hipSway + 13.5 * s, hipY + 9 * s);
      ctx.lineTo(x + hipSway + 11.5 * s, waistY + 2 * s);
    } else {
      ctx.moveTo(x + hipSway - 9.5 * s, waistY + 2 * s);
      ctx.quadraticCurveTo(x + hipSway - 14.5 * s, hipY - 3 * s, x + hipSway - 12.5 * s, hipY + 5 * s);
      ctx.lineTo(x + hipSway - 1.5 * s, hipY + 5 * s);
      ctx.lineTo(x + hipSway, hipY + 1 * s);
      ctx.lineTo(x + hipSway + 1.5 * s, hipY + 5 * s);
      ctx.lineTo(x + hipSway + 12.5 * s, hipY + 5 * s);
      ctx.quadraticCurveTo(x + hipSway + 14.5 * s, hipY - 3 * s, x + hipSway + 9.5 * s, waistY + 2 * s);
    }
    ctx.closePath();
    ctx.fill();

    // 4. Swinging Athletic Arms
    const shoulderHalfW = isMale ? 15.8 : 12.5;
    const drawArm = (side, swing) => {
      const shX = x + side * shoulderHalfW * s;
      const shY = baseY - 82 * s;
      const elbowX = shX + side * (5.5 + Math.abs(swing) * 1.6) * s;
      const elbowY = shY + (15 - swing * 7.5) * s;
      const handX = elbowX - side * 2 * s;
      const handY = elbowY + (10 - swing * 6) * s;

      ctx.strokeStyle = skinTone;
      ctx.lineWidth = Math.max(1.8, (isMale ? 5.8 : 4.6) * s);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(shX, shY);
      ctx.lineTo(elbowX, elbowY);
      ctx.lineTo(handX, handY);
      ctx.stroke();
    };
    drawArm(-1, stride);
    drawArm(1, oppStride);

    // 5. Torso / Athletic Jersey
    const shY = baseY - (isMale ? 86 : 84) * s;
    const torsoGrad = ctx.createLinearGradient(x, shY, x, waistY + 3 * s);
    if (isMale) {
      torsoGrad.addColorStop(0, '#0ea5e9');
      torsoGrad.addColorStop(1, '#1d4ed8');
      ctx.fillStyle = torsoGrad;
      ctx.beginPath();
      ctx.moveTo(x - 16 * s, shY);
      ctx.quadraticCurveTo(x, shY - 3 * s, x + 16 * s, shY);
      ctx.lineTo(x + hipSway + 11.5 * s, waistY + 3 * s);
      ctx.lineTo(x + hipSway - 11.5 * s, waistY + 3 * s);
      ctx.closePath();
      ctx.fill();
    } else {
      torsoGrad.addColorStop(0, '#fb7185');
      torsoGrad.addColorStop(1, '#e11d48');
      ctx.fillStyle = torsoGrad;
      ctx.beginPath();
      ctx.moveTo(x - 12 * s, shY);
      ctx.quadraticCurveTo(x, shY - 3 * s, x + 12 * s, shY);
      ctx.bezierCurveTo(x + 12 * s, baseY - 70 * s, x + hipSway + 7.5 * s, waistY - 2 * s, x + hipSway + 10.2 * s, waistY + 3 * s);
      ctx.lineTo(x + hipSway - 10.2 * s, waistY + 3 * s);
      ctx.bezierCurveTo(x + hipSway - 7.5 * s, waistY - 2 * s, x - 12 * s, baseY - 70 * s, x - 12 * s, shY);
      ctx.closePath();
      ctx.fill();
    }

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = Math.max(1, 2.2 * s);
    ctx.beginPath();
    ctx.moveTo(x, shY + 3 * s);
    ctx.lineTo(x + hipSway * 0.7, waistY + 1 * s);
    ctx.stroke();

    // 6. Neck & Head (back view)
    ctx.fillStyle = skinTone;
    ctx.fillRect(x - (isMale ? 4.2 : 3.2) * s, baseY - 93 * s, (isMale ? 8.4 : 6.4) * s, 9 * s);

    const headX = x + hipSway * 0.25;
    const headY = baseY - (isMale ? 101 : 98) * s;
    const headR = (isMale ? 10.8 : 10.2) * s;
    ctx.fillStyle = isMale ? '#18181b' : '#1f1626';
    ctx.beginPath();
    ctx.arc(headX, headY, headR, 0, Math.PI * 2);
    ctx.fill();

    if (isMale) {
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = Math.max(1.5, 3.2 * s);
      ctx.beginPath();
      ctx.arc(headX, headY + 1 * s, headR * 0.96, Math.PI * 0.12, Math.PI * 0.88);
      ctx.stroke();
      const tailWave = isRunning ? Math.sin(phase) * 5 * s : 1.5 * s;
      ctx.lineWidth = Math.max(1.2, 2.4 * s);
      ctx.beginPath();
      ctx.moveTo(headX + 2 * s, headY + 5 * s);
      ctx.quadraticCurveTo(headX + 7 * s + tailWave, headY + 10 * s, headX + 10 * s + tailWave * 1.3, headY + 15 * s);
      ctx.stroke();
    } else {
      ctx.strokeStyle = 'rgba(255, 228, 240, 0.35)';
      ctx.lineWidth = Math.max(1, 2 * s);
      ctx.beginPath();
      ctx.arc(headX, headY - 1 * s, headR * 0.72, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();

      const tieX = headX;
      const tieY = headY + 2 * s;
      const sway1 = isRunning ? Math.sin(phase) * 13 * s : Math.sin(performance.now() / 900) * 2.5 * s;
      const sway2 = isRunning ? Math.sin(phase - 0.75) * 21 * s : Math.sin(performance.now() / 900 - 0.5) * 4 * s;
      const tailBounce = isRunning ? Math.cos(phase * 2) * 3.8 * s : 0;

      ctx.fillStyle = '#fb7185';
      ctx.beginPath();
      ctx.ellipse(tieX, tieY, 4.4 * s, 2.6 * s, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#1f1626';
      ctx.beginPath();
      ctx.moveTo(tieX - 3.4 * s, tieY + 1 * s);
      ctx.bezierCurveTo(
        tieX + sway1 * 0.7 - 7.8 * s,
        tieY + 11 * s + tailBounce,
        tieX + sway2 - 5.8 * s,
        tieY + 23 * s + tailBounce,
        tieX + sway2 * 1.15,
        tieY + 32 * s + tailBounce
      );
      ctx.bezierCurveTo(
        tieX + sway2 + 6.8 * s,
        tieY + 22 * s + tailBounce,
        tieX + sway1 * 0.7 + 7.8 * s,
        tieY + 10 * s + tailBounce,
        tieX + 3.4 * s,
        tieY + 1 * s
      );
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = 'rgba(244, 114, 182, 0.38)';
      ctx.lineWidth = Math.max(1, 1.8 * s);
      ctx.beginPath();
      ctx.moveTo(tieX, tieY + 3 * s);
      ctx.quadraticCurveTo(tieX + sway1 * 0.85, tieY + 15 * s + tailBounce, tieX + sway2 * 0.95, tieY + 27 * s + tailBounce);
      ctx.stroke();
    }

    // 7. Floating Pacer Label Pill above head
    if (s > 0.4) {
      const labelY = headY - 22 * s;
      const labelText = proj.aheadM >= 1 ? `領跑員 ${Math.round(proj.aheadM)}m` : '並駕齊驅';
      ctx.font = `700 ${Math.max(13, Math.round(11 * Math.min(1.6, s)))}px "Microsoft JhengHei", sans-serif`;
      const textW = ctx.measureText(labelText).width;
      const padX = 11;
      const pillW = textW + padX * 2;
      const pillH = Math.max(24, 20 * Math.min(1.5, s));

      ctx.fillStyle = 'rgba(15, 23, 42, 0.8)';
      ctx.strokeStyle = isMale ? 'rgba(56, 189, 248, 0.9)' : 'rgba(251, 113, 133, 0.9)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(headX - pillW / 2, labelY - pillH / 2, pillW, pillH, 999);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isMale ? '#e0f2fe' : '#ffe4e6';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(labelText, headX, labelY + 0.5);
    }

    ctx.restore();
  }

  _spawnOncomingNpc() {
    const isFemale = Math.random() < 0.5;
    const femaleColors = ['#a855f7', '#ec4899', '#14b8a6', '#f59e0b'];
    const maleColors = ['#10b981', '#f97316', '#0ea5e9', '#6366f1'];
    const greetings = ['加油！', '嗨！', '早安！', '跑起來！', '讚喔！'];
    const palette = isFemale ? femaleColors : maleColors;

    this.oncomingNpcs.push({
      z: 38,
      gender: isFemale ? 'female' : 'male',
      laneFactor: -0.44 + Math.random() * 0.14, // Opposite (left) lane
      shirtColor: palette[Math.floor(Math.random() * palette.length)],
      greeting: greetings[Math.floor(Math.random() * greetings.length)],
      runPhase: Math.random() * Math.PI * 2,
    });
  }

  /**
   * Draw an enlarged animated oncoming friendly runner (front view)
   * jogging toward the user on the opposite lane and waving hello!
   */
  _drawOncomingNpc(ctx, w, h, horizonY, npc) {
    const { centerX: cx, y, scale, roadHalfW, alpha } = this._project(w, h, horizonY, npc.z);
    if (alpha <= 0.02 || y < horizonY - 5) return;

    const isFemale = npc.gender === 'female';
    const s = scale * (isFemale ? 1.88 : 1.98);
    const x = cx + roadHalfW * npc.laneFactor;
    const phase = npc.runPhase;
    const isWaving = npc.z < 15;

    const bounce = Math.abs(Math.sin(phase)) * 7.5 * s;
    const stride = Math.sin(phase);
    const oppStride = -stride;
    const baseY = y - bounce;
    const skinTone = isFemale ? '#f5c6aa' : '#ebb693';

    ctx.save();
    ctx.globalAlpha = alpha;

    // 1. Ground shadow
    ctx.fillStyle = 'rgba(15, 23, 42, 0.34)';
    ctx.beginPath();
    ctx.ellipse(x, y + 2 * s, 20 * s, 5.5 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    // 2. Jogging Legs (front view)
    const drawLeg = (side, swing) => {
      const hipX = x + side * (isFemale ? 6 : 7) * s;
      const hipY = baseY - 45 * s;
      const lift = Math.max(0, swing) * 12 * s;
      const footY = baseY - 2 * s - lift;

      ctx.strokeStyle = skinTone;
      ctx.lineWidth = Math.max(1.8, (isFemale ? 6.8 : 7.8) * s);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(hipX, hipY);
      ctx.lineTo(hipX + side * 0.8 * s, footY);
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.ellipse(hipX + side * 0.8 * s, footY + 1.5 * s, 5 * s, 3.2 * s, 0, 0, Math.PI * 2);
      ctx.fill();
    };
    drawLeg(-1, oppStride);
    drawLeg(1, stride);

    // 3. Running Shorts
    const waistY = baseY - 59 * s;
    const hipY = baseY - 44 * s;
    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.moveTo(x - (isFemale ? 9.5 : 11) * s, waistY + 2 * s);
    ctx.lineTo(x - (isFemale ? 12 : 13) * s, hipY + 7 * s);
    ctx.lineTo(x + (isFemale ? 12 : 13) * s, hipY + 7 * s);
    ctx.lineTo(x + (isFemale ? 9.5 : 11) * s, waistY + 2 * s);
    ctx.closePath();
    ctx.fill();

    // 4. Arms: left arm swings; right arm raises HIGH and waves hello when approaching!
    const shHalf = isFemale ? 11.8 : 14.5;
    const shY = baseY - 82 * s;

    ctx.strokeStyle = skinTone;
    ctx.lineWidth = Math.max(1.6, (isFemale ? 4.4 : 5.4) * s);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x - shHalf * s, shY);
    ctx.lineTo(x - (shHalf + 5) * s, shY + (14 - stride * 6) * s);
    ctx.lineTo(x - (shHalf + 2) * s, shY + (24 - stride * 8) * s);
    ctx.stroke();

    if (isWaving) {
      const wave = Math.sin(phase * 2.2) * 8 * s;
      const elbowX = x + (shHalf + 9) * s;
      const elbowY = shY - 8 * s;
      const handX = elbowX + 5 * s + wave;
      const handY = shY - 28 * s;

      ctx.beginPath();
      ctx.moveTo(x + shHalf * s, shY);
      ctx.lineTo(elbowX, elbowY);
      ctx.lineTo(handX, handY);
      ctx.stroke();

      ctx.fillStyle = skinTone;
      ctx.beginPath();
      ctx.arc(handX, handY, 3.8 * s, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(x + shHalf * s, shY);
      ctx.lineTo(x + (shHalf + 5) * s, shY + (14 - oppStride * 6) * s);
      ctx.lineTo(x + (shHalf + 2) * s, shY + (24 - oppStride * 8) * s);
      ctx.stroke();
    }

    // 5. Front Athletic Jersey
    ctx.fillStyle = npc.shirtColor;
    ctx.beginPath();
    ctx.moveTo(x - shHalf * s, shY - 1 * s);
    ctx.lineTo(x + shHalf * s, shY - 1 * s);
    ctx.lineTo(x + (isFemale ? 9.5 : 11) * s, waistY + 3 * s);
    ctx.lineTo(x - (isFemale ? 9.5 : 11) * s, waistY + 3 * s);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.fillRect(x - 6 * s, shY + 8 * s, 12 * s, 7 * s);

    // 6. Neck & Front-Facing Head with Friendly Smile
    ctx.fillStyle = skinTone;
    ctx.fillRect(x - 3.4 * s, baseY - 91 * s, 6.8 * s, 8 * s);

    const headY = baseY - 98 * s;
    const headR = 10 * s;

    if (isFemale) {
      const hairSway = Math.sin(phase) * 4 * s;
      ctx.fillStyle = '#2e1f27';
      ctx.beginPath();
      ctx.arc(x - 7 * s + hairSway * 0.4, headY + 4 * s, 7 * s, 0, Math.PI * 2);
      ctx.arc(x + 7 * s + hairSway * 0.4, headY + 4 * s, 6.5 * s, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = skinTone;
    ctx.beginPath();
    ctx.arc(x, headY, headR, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = isFemale ? '#2e1f27' : '#18181b';
    ctx.beginPath();
    ctx.arc(x, headY - 1.5 * s, headR * 1.04, Math.PI * 1.05, Math.PI * 1.95);
    ctx.closePath();
    ctx.fill();

    if (s > 0.35) {
      ctx.fillStyle = '#1e293b';
      ctx.beginPath();
      ctx.arc(x - 3.4 * s, headY + 0.5 * s, 1.3 * s, 0, Math.PI * 2);
      ctx.arc(x + 3.4 * s, headY + 0.5 * s, 1.3 * s, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#9f1239';
      ctx.lineWidth = Math.max(1, 1.4 * s);
      ctx.beginPath();
      ctx.arc(x, headY + 2.5 * s, 3.2 * s, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();
    }

    // 7. Greeting Speech Bubble when waving!
    if (isWaving && s > 0.4) {
      const bubbleX = x + (shHalf + 18) * s;
      const bubbleY = headY - 18 * s;
      const text = `👋 ${npc.greeting}`;
      ctx.font = `800 ${Math.max(13, Math.round(11 * Math.min(1.6, s)))}px "Microsoft JhengHei", sans-serif`;
      const tw = ctx.measureText(text).width;
      const bw = tw + 18;
      const bh = Math.max(24, 22 * Math.min(1.5, s));

      ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
      ctx.strokeStyle = npc.shirtColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(bubbleX - bw / 2, bubbleY - bh / 2, bw, bh, 999);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#0f172a';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, bubbleX, bubbleY + 0.5);
    }

    ctx.restore();
  }

  _drawPetals(ctx, w, h) {
    const pStyle = this.scene?.theme?.particleStyle || 'petal';
    const isMaple = pStyle === 'maple';
    const isMist = pStyle === 'mist';
    const mapleColors = ['#b91c1c', '#dc2626', '#ea580c', '#d97706', '#f59e0b'];

    for (let i = 0; i < this.petals.length; i++) {
      const p = this.petals[i];
      const px = p.x * w;
      const py = p.y * h;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(p.rot);

      if (isMist) {
        // Gentle sunlit canyon water mist & floating leaf sparkles
        const r = p.size * 0.9;
        const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 2);
        grad.addColorStop(0, 'rgba(224, 252, 248, 0.65)');
        grad.addColorStop(1, 'rgba(209, 250, 229, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, r * 2, 0, Math.PI * 2);
        ctx.fill();
      } else if (isMaple) {
        // Tumbling autumn maple leaf silhouette
        const r = p.size * 1.25;
        ctx.fillStyle = mapleColors[i % mapleColors.length];
        ctx.globalAlpha = 0.88;
        ctx.beginPath();
        ctx.moveTo(0, -r);
        ctx.lineTo(r * 0.28, -r * 0.35);
        ctx.lineTo(r * 0.92, -r * 0.38);
        ctx.lineTo(r * 0.48, r * 0.08);
        ctx.lineTo(r * 0.72, r * 0.65);
        ctx.lineTo(0, r * 0.38);
        ctx.lineTo(-r * 0.72, r * 0.65);
        ctx.lineTo(-r * 0.48, r * 0.08);
        ctx.lineTo(-r * 0.92, -r * 0.38);
        ctx.lineTo(-r * 0.28, -r * 0.35);
        ctx.closePath();
        ctx.fill();
      } else {
        // Soft realistic translucent pale sakura petal
        const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, p.size);
        grad.addColorStop(0, 'rgba(255, 245, 248, 0.9)');
        grad.addColorStop(0.7, 'rgba(248, 212, 224, 0.75)');
        grad.addColorStop(1, 'rgba(244, 185, 204, 0.2)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(0, 0, p.size, p.size * 0.48, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }
}
