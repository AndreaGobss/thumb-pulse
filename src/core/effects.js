import { CONFIG } from '../config.js';

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function randomRange(min, max) {
  return min + Math.random() * (max - min);
}

function getGradeColor(grade) {
  if (grade === 'perfect') {
    return CONFIG.colors.perfectFeedback;
  }
  if (grade === 'good') {
    return CONFIG.colors.goodFeedback;
  }
  return CONFIG.colors.missFeedback;
}

function getFlashColor(grade) {
  if (grade === 'perfect') {
    return CONFIG.colors.perfectFlash || CONFIG.colors.perfectFeedback;
  }
  if (grade === 'good') {
    return CONFIG.colors.goodFlash || CONFIG.colors.goodFeedback;
  }
  return CONFIG.colors.missFeedback;
}

/**
 * Modulo dedicato al juice visivo:
 * - factory di descrittori effetti (consumati da game-loop.js in state.effects / state.hitstop / state.shake)
 * - rendering e timing visivo degli effetti (consumati da renderer.js)
 *
 * Mantiene in un unico file il contratto dati di ogni effetto, senza dipendenze verso altri moduli
 * di gioco oltre a CONFIG.
 */
export function createEffects() {
  let comboGlowLevel = 0; // 0..1, interpolato per evitare accensioni/spegnimenti bruschi
  let cachedComboGrad = { ctx: null, key: '', grad: null };
  let cachedDamageGrad = { ctx: null, key: '', grad: null };
  // Texture offscreen a 1/4 risoluzione per comboGlow e damageFlash (zero shader radiale per-pixel a 120Hz)
  let cachedComboTex = { key: '', canvas: null, w: 0, h: 0, holeHalf: 0 };
  let cachedDamageTex = { key: '', canvas: null, w: 0, h: 0, holeHalf: 0 };
  // Cache gradienti milestone per evitare 3 create*Gradient per frame durante i 420ms del pulse
  let cachedMilestoneGrads = { ctx: null, key: '', left: null, right: null, rim: null };
  // Sprite cache per label floating (PERFECT / GOOD / MISS / +score): evita glyph rasterization su ctx.scale
  const labelSpriteCache = new Map();
  const MAX_LABEL_SPRITES = 48;
  // Oggetto riusato per shake offset e array riusato per burstComplete (zero allocazioni per frame)
  const shakeOffsetOut = { x: 0, y: 0 };
  const arcPtsScratch = [];

  function buildVignetteTexture(width, height, rgb, innerRadiusRatio) {
    if (typeof document === 'undefined') return null;
    // 1/4 risoluzione CSS: per una vignetta radiale ultra-morbida l'upscaling bilineare GPU è identico
    const tw = Math.max(32, Math.round(width * 0.25));
    const th = Math.max(32, Math.round(height * 0.25));
    const off = document.createElement('canvas');
    off.width = tw;
    off.height = th;
    const tctx = off.getContext('2d');
    if (!tctx) return null;

    const innerR = Math.min(tw, th) * innerRadiusRatio;
    const outerR = Math.hypot(tw, th) / 2;
    const grad = tctx.createRadialGradient(tw / 2, th / 2, innerR, tw / 2, th / 2, outerR);
    grad.addColorStop(0, `rgba(${rgb}, 0)`);
    grad.addColorStop(1, `rgba(${rgb}, 1)`);
    tctx.fillStyle = grad;
    tctx.fillRect(0, 0, tw, th);

    // Semilato del quadrato centrale garantito 100% trasparente (iscritto nel cerchio innerRadius)
    const innerCss = Math.min(width, height) * innerRadiusRatio;
    const holeHalf = Math.max(0, Math.floor(innerCss * Math.SQRT1_2) - 4);
    return { canvas: off, w: tw, h: th, holeHalf };
  }

  /**
   * Disegna una vignetta pre-renderizzata saltando il rettangolo centrale completamente trasparente
   * tramite 4 fasce perimetrali non sovrapposte (taglio ~35-45% dei pixel alpha-blended).
   */
  function drawVignetteBorderStrips(ctx, tex, width, height, alpha) {
    const cx = width * 0.5;
    const cy = height * 0.5;
    const h = tex.holeHalf;
    const sxScale = tex.w / Math.max(1, width);
    const syScale = tex.h / Math.max(1, height);

    ctx.save();
    ctx.globalAlpha = alpha;

    if (h < 16 || h * 2 >= Math.min(width, height) - 8) {
      ctx.drawImage(tex.canvas, 0, 0, width, height);
      ctx.restore();
      return;
    }

    const hx0 = Math.max(0, Math.floor(cx - h));
    const hx1 = Math.min(width, Math.ceil(cx + h));
    const hy0 = Math.max(0, Math.floor(cy - h));
    const hy1 = Math.min(height, Math.ceil(cy + h));
    const midH = hy1 - hy0;

    // Fascia superiore
    if (hy0 > 0) {
      ctx.drawImage(tex.canvas, 0, 0, tex.w, hy0 * syScale, 0, 0, width, hy0);
    }
    // Fascia inferiore
    const botH = height - hy1;
    if (botH > 0) {
      ctx.drawImage(tex.canvas, 0, hy1 * syScale, tex.w, botH * syScale, 0, hy1, width, botH);
    }
    // Fascia sinistra (solo tra hy0 e hy1)
    if (hx0 > 0 && midH > 0) {
      ctx.drawImage(
        tex.canvas,
        0,
        hy0 * syScale,
        hx0 * sxScale,
        midH * syScale,
        0,
        hy0,
        hx0,
        midH
      );
    }
    // Fascia destra (solo tra hy0 e hy1)
    const rightW = width - hx1;
    if (rightW > 0 && midH > 0) {
      ctx.drawImage(
        tex.canvas,
        hx1 * sxScale,
        hy0 * syScale,
        rightW * sxScale,
        midH * syScale,
        hx1,
        hy0,
        rightW,
        midH
      );
    }

    ctx.restore();
  }

  function getLabelSprite(text, color, fontSize, dpr) {
    if (typeof document === 'undefined') return null;
    const safeDpr = Math.max(1, Math.min(2, dpr || 1));
    const key = `${text}|${color}|${fontSize}|${safeDpr}`;
    const cached = labelSpriteCache.get(key);
    if (cached) return cached;

    if (labelSpriteCache.size >= MAX_LABEL_SPRITES) {
      // Eviction FIFO semplice per limitare la memoria con punteggi dinamici (+125, +340, ...)
      const oldestKey = labelSpriteCache.keys().next().value;
      if (oldestKey !== undefined) {
        labelSpriteCache.delete(oldestKey);
      }
    }

    const off = document.createElement('canvas');
    const sctx = off.getContext('2d');
    if (!sctx) return null;

    const fontStr = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    sctx.font = fontStr;
    const measuredW = Math.ceil(sctx.measureText(text).width || text.length * fontSize * 0.65);
    const cssW = Math.max(16, measuredW + 10);
    const cssH = Math.max(16, Math.ceil(fontSize * 1.5) + 4);

    off.width = Math.ceil(cssW * safeDpr);
    off.height = Math.ceil(cssH * safeDpr);
    sctx.setTransform(safeDpr, 0, 0, safeDpr, 0, 0);
    sctx.font = fontStr;
    sctx.fillStyle = color;
    sctx.textAlign = 'center';
    sctx.textBaseline = 'middle';
    sctx.fillText(text, cssW * 0.5, cssH * 0.5);

    const entry = { canvas: off, cssW, cssH, halfW: cssW * 0.5, halfH: cssH * 0.5 };
    labelSpriteCache.set(key, entry);
    return entry;
  }

  function resetVisuals() {
    comboGlowLevel = 0;
  }

  // ---------- factory descrittori (usati da game-loop.js) ----------

  /**
   * Micro-hitstop puramente visivo (non modifica mai clockOffsetMs né congela input.js).
   * In Zen resta a 0 ms di default; in Arcade si attiva sui double-tap (e opzionalmente sui Perfect).
   */
  function createVisualHitstop(now, { modeId, isDouble = false, grade = 'good' } = {}) {
    const cfg = CONFIG.juice.hitstop;
    if (!cfg || !cfg.enabled) {
      return null;
    }

    const modeScale = cfg.modeScale?.[modeId] ?? 1;
    if (modeScale <= 0) {
      return null;
    }

    const baseMs = isDouble ? cfg.doubleMs : grade === 'perfect' ? cfg.perfectMs : 0;
    const durationMs = baseMs * modeScale;
    if (durationMs <= 0) {
      return null;
    }

    return {
      startedAt: now,
      durationMs,
      recoverMs: Math.max(0, cfg.recoverMs || 0),
    };
  }

  function createShake(now, { modeId } = {}) {
    const cfg = CONFIG.juice.shake;
    if (!cfg.enabled) {
      return null;
    }
    const modeScale = cfg.modeScale?.[modeId] ?? 1;
    if (modeScale <= 0) {
      return null;
    }
    return {
      startedAt: now,
      durationMs: cfg.durationMs,
      intensityPx: cfg.intensityPx * modeScale,
    };
  }

  /** Testo floating minimale PERFECT / GOOD (~250 ms) / MISS (disattivabile da CONFIG.juice.floatingText). */
  function createJudgmentLabel(nx, ny, text, color, now, grade = 'good') {
    const cfg = CONFIG.juice.floatingText;
    if (!cfg.enabled) {
      return null;
    }
    const isHit = grade === 'perfect' || grade === 'good';
    return {
      kind: 'label',
      nx,
      ny,
      text,
      color,
      grade,
      createdAt: now,
      durationMs: isHit ? cfg.durationMs || 250 : CONFIG.effects.judgmentDurationMs,
    };
  }

  /**
   * Particelle leggere. Le direzioni sono pre-calcolate qui; il renderer le anima in forma chiusa
   * (posizione = f(t)), senza integrare fisica frame per frame.
   * directionRad === null -> burst radiale (angoli equidistribuiti + jitter);
   * altrimenti cono di apertura swipeConeDeg centrato sulla direzione reale del flick.
   */
  function createParticles(nx, ny, color, now, { directionRad = null, grade = 'good' } = {}) {
    const cfg = CONFIG.juice.particles;
    if (!cfg.enabled) {
      return null;
    }

    const fb = CONFIG.juice.feedback?.[grade];
    const count = fb?.particleCount ?? cfg.count;
    if (count <= 0) {
      return null;
    }

    const distMul = fb?.particleDistanceMul ?? 1;
    const sizeMul = fb?.particleSizeMul ?? 1;
    const coneRad = (cfg.swipeConeDeg * Math.PI) / 180;
    const particles = [];
    for (let i = 0; i < count; i += 1) {
      const angle =
        directionRad === null
          ? (i / count) * Math.PI * 2 + randomRange(-0.25, 0.25)
          : directionRad + randomRange(-0.5, 0.5) * coneRad;

      particles.push({
        cos: Math.cos(angle),
        sin: Math.sin(angle),
        distancePx: randomRange(cfg.distanceMinPx, cfg.distanceMaxPx) * distMul,
        sizePx: randomRange(cfg.sizeMinPx, cfg.sizeMaxPx) * sizeMul,
      });
    }

    return {
      kind: 'particles',
      nx,
      ny,
      color,
      glintColor: grade === 'perfect' ? CONFIG.colors.perfectFlash : null,
      grade,
      particles,
      createdAt: now,
      durationMs: cfg.durationMs,
    };
  }

  function createHitEffects(target, grade, now, { withLabel = true, directionRad = null } = {}) {
    const out = [];
    const color = getGradeColor(grade);
    const flashColor = getFlashColor(grade);
    const juice = CONFIG.juice;
    const fb = juice.feedback?.[grade];

    const ringExpandScale = fb?.ringExpandScale ?? juice.wave.expandScale;
    const ringDurationMs = fb?.ringDurationMs ?? juice.wave.durationMs;
    const ringLineWidth = fb?.ringLineWidth ?? 4.5;

    // Anello d'onda primario differenziato tra Perfect (nitido) e Good (più morbido)
    out.push({
      kind: 'ring',
      nx: target.nx,
      ny: target.ny,
      color,
      grade,
      expandScale: ringExpandScale,
      lineWidth: ringLineWidth,
      delayMs: 0,
      createdAt: now,
      durationMs: ringDurationMs,
    });

    // Secondo anello luminoso leggermente ritardato sui Perfect
    if (fb?.doubleRing) {
      const delayMs = fb.secondaryRingDelayMs || 42;
      out.push({
        kind: 'ring',
        nx: target.nx,
        ny: target.ny,
        color: CONFIG.colors.perfectRingSecondary || flashColor,
        grade,
        expandScale: fb.secondaryRingExpandScale ?? ringExpandScale * 0.72,
        lineWidth: Math.max(2, ringLineWidth * 0.58),
        delayMs,
        createdAt: now,
        durationMs: ringDurationMs + delayMs,
      });
    }

    if (juice.colorFlash.enabled) {
      out.push({
        kind: 'flash',
        nx: target.nx,
        ny: target.ny,
        color: flashColor,
        grade,
        alpha: fb?.flashAlpha ?? juice.colorFlash.alpha,
        createdAt: now,
        durationMs: fb?.flashDurationMs ?? CONFIG.effects.hitPulseDurationMs * 0.75,
      });
    }

    // Piccolo burst cromatico a micro-raggi sul punto colpito (solo Perfect)
    if (fb?.burstEnabled) {
      out.push({
        kind: 'burst',
        nx: target.nx,
        ny: target.ny,
        color: flashColor,
        accentColor: color,
        spokes: fb.burstSpokes || 6,
        lengthRatio: fb.burstLengthRatio || 0.72,
        angleOffset: Math.random() * Math.PI,
        createdAt: now,
        durationMs: fb.burstDurationMs || 205,
      });
    }

    // Pop elastico: il target è già stato rimosso, quindi il renderer ridisegna uno snapshot
    if (juice.pop.enabled) {
      out.push({
        kind: 'pop',
        nx: target.nx,
        ny: target.ny,
        grade,
        snapshot: {
          type: target.type,
          side: target.side,
          status: 'active',
          chainIndex: target.chainIndex ?? 0,
          chainTotal: target.chainTotal ?? 0,
          isBurstHead: target.type === 'burst' && target.chainIndex === 0,
        },
        createdAt: now,
        durationMs: juice.pop.durationMs,
      });
    }

    if (withLabel) {
      const label = createJudgmentLabel(
        target.nx,
        target.ny,
        grade === 'perfect' ? 'PERFECT' : 'GOOD',
        color,
        now,
        grade
      );
      if (label) {
        out.push(label);
      }
    }

    const particles = createParticles(target.nx, target.ny, color, now, { directionRad, grade });
    if (particles) {
      out.push(particles);
    }

    return out;
  }

  /**
   * Un solo testo centrato tra i due nodi; ring/pop/particelle su entrambi + flash del collegamento.
   */
  function createDoubleHitEffects(partner, target, grade, now) {
    const out = [
      ...createHitEffects(partner, grade, now, { withLabel: false }),
      ...createHitEffects(target, grade, now, { withLabel: false }),
    ];

    const label = createJudgmentLabel(
      (partner.nx + target.nx) / 2,
      (partner.ny + target.ny) / 2,
      grade === 'perfect' ? 'PERFECT' : 'GOOD',
      getGradeColor(grade),
      now,
      grade
    );
    if (label) {
      out.push(label);
    }

    out.push({
      kind: 'linkFlash',
      nx1: partner.nx,
      ny1: partner.ny,
      nx2: target.nx,
      ny2: target.ny,
      color: getGradeColor(grade),
      createdAt: now,
      durationMs: CONFIG.effects.hitPulseDurationMs,
    });

    return out;
  }

  /**
   * flickAngleRad e flickDistancePx provengono direttamente dal gesto già valutato
   * (senza modificare input.js) e guidano la scia direzionale fluida dal centro del target.
   */
  function createSwipeHitEffects(target, grade, now, flickAngleRad, flickDistancePx = 0) {
    const out = createHitEffects(target, grade, now, { directionRad: flickAngleRad });

    const trailCfg = CONFIG.juice.swipeTrail;
    if (trailCfg && trailCfg.enabled) {
      out.push({
        kind: 'swipeTrail',
        nx: target.nx,
        ny: target.ny,
        angleRad: flickAngleRad,
        flickDistancePx,
        grade,
        color: getGradeColor(grade),
        createdAt: now,
        durationMs: trailCfg.durationMs,
      });
    }

    return out;
  }

  /**
   * Effetti dedicati ai nodi burst-arc:
   * - impatto pulito sul nodo (senza affollare con 5 label sovrapposte)
   * - scia luminosa di connessione tra nodi consecutivi colpiti (`burstLink`)
   * - chiusura luminosa lungo l'intero arco (`burstComplete`) + label CHAIN! sul completamento senza miss
   */
  function createBurstHitEffects(
    target,
    prevHitNode,
    grade,
    now,
    { isChainComplete = false, arcPoints = null } = {}
  ) {
    const directionRad = prevHitNode
      ? Math.atan2(target.ny - prevHitNode.ny, target.nx - prevHitNode.nx)
      : null;

    const out = createHitEffects(target, grade, now, {
      withLabel: false,
      directionRad,
    });

    if (prevHitNode) {
      out.push({
        kind: 'burstLink',
        nx1: prevHitNode.nx,
        ny1: prevHitNode.ny,
        nx2: target.nx,
        ny2: target.ny,
        color: CONFIG.colors.burstLinkFlash,
        coreColor: CONFIG.colors.perfectFlash,
        createdAt: now,
        durationMs: CONFIG.burst.linkTrailDurationMs || 240,
      });
    }

    if (isChainComplete) {
      if (Array.isArray(arcPoints) && arcPoints.length >= 2) {
        out.push({
          kind: 'burstComplete',
          points: arcPoints,
          color: CONFIG.colors.burstCompleteGlow,
          accentColor: CONFIG.colors.burstLinkFlash,
          createdAt: now,
          durationMs: CONFIG.burst.completePulseDurationMs || 360,
        });
      }

      const completeLabel = createJudgmentLabel(
        target.nx,
        target.ny,
        'CHAIN!',
        CONFIG.colors.burstCompleteGlow,
        now,
        'perfect'
      );
      if (completeLabel) {
        out.push(completeLabel);
      }
    }

    return out;
  }

  function createArmEffect(target, now) {
    return {
      kind: 'ring',
      nx: target.nx,
      ny: target.ny,
      color: CONFIG.colors.armedStroke,
      expandScale: 0.45,
      createdAt: now,
      durationMs: CONFIG.effects.hitPulseDurationMs * 0.7,
    };
  }

  /** Onda d'urto geometrica a doppio tratto stratificato (zero shadowBlur). */
  function createShockwave(
    nx,
    ny,
    color,
    now,
    {
      coreColor = '#ffffff',
      startRadiusMul = 0.85,
      endRadiusMul = 3.0,
      lineWidth = 4.2,
      alpha = 0.92,
      delayMs = 0,
      durationMs = 360,
    } = {}
  ) {
    return {
      kind: 'shockwave',
      nx,
      ny,
      color,
      coreColor,
      startRadiusMul,
      endRadiusMul,
      lineWidth,
      alpha,
      delayMs,
      createdAt: now,
      durationMs: durationMs + delayMs,
    };
  }

  /** Corona poligonale neon in espansione con lieve rotazione (zero shadowBlur). */
  function createPolyWave(
    nx,
    ny,
    color,
    now,
    {
      coreColor = '#ffffff',
      sides = 6,
      startRadiusMul = 0.9,
      endRadiusMul = 3.3,
      rotationRad = -Math.PI / 2,
      spinRad = 0.32,
      lineWidth = 2.6,
      alpha = 0.88,
      delayMs = 0,
      durationMs = 420,
    } = {}
  ) {
    return {
      kind: 'polyWave',
      nx,
      ny,
      color,
      coreColor,
      sides: Math.max(3, Math.round(sides)),
      startRadiusMul,
      endRadiusMul,
      rotationRad,
      spinRad,
      lineWidth,
      alpha,
      delayMs,
      createdAt: now,
      durationMs: durationMs + delayMs,
    };
  }

  /** Scintille radiali lineari ("glint") pre-calcolate alla creazione: 0 allocazioni per frame. */
  function createGlintSparks(
    nx,
    ny,
    color,
    now,
    {
      accentColor = '#ffffff',
      count = 12,
      distancePx = 92,
      lengthPx = 14,
      lineWidth = 2.2,
      durationMs = 420,
    } = {}
  ) {
    const n = Math.max(1, Math.round(count));
    const sparks = [];
    const baseAngle = Math.random() * Math.PI * 2;
    for (let i = 0; i < n; i += 1) {
      const angle = baseAngle + (i / n) * Math.PI * 2 + randomRange(-0.14, 0.14);
      sparks.push({
        cos: Math.cos(angle),
        sin: Math.sin(angle),
        distancePx: distancePx * randomRange(0.76, 1.18),
        lengthPx: lengthPx * randomRange(0.72, 1.25),
        accent: i % 3 === 0,
      });
    }
    return {
      kind: 'glintSparks',
      nx,
      ny,
      color,
      accentColor,
      lineWidth,
      sparks,
      createdAt: now,
      durationMs,
    };
  }

  function createMissEffects(targetsToMiss, now) {
    const out = [];
    for (const target of targetsToMiss) {
      out.push({
        kind: 'ring',
        nx: target.nx,
        ny: target.ny,
        color: CONFIG.colors.missFeedback,
        expandScale: 0.4,
        createdAt: now,
        durationMs: CONFIG.effects.missFadeDurationMs,
      });

      if (CONFIG.juice.floatingText.showMiss) {
        const label = createJudgmentLabel(
          target.nx,
          target.ny,
          'MISS',
          CONFIG.colors.missFeedback,
          now,
          'miss'
        );
        if (label) {
          out.push(label);
        }
      }
    }
    return out;
  }

  // ---------- timing visivo e rendering (usati da renderer.js) ----------

  /**
   * Calcola il timestamp puramente visivo durante un micro-hitstop.
   * Il clock di gioco e di input resta intatto: solo gli anelli di approccio (e opzionalmente
   * i frame d'impatto) rallentano/si congelano per durationMs e poi si riallineano dolcemente
   * in recoverMs senza mai andare all'indietro.
   */
  function getVisualNow(state, now) {
    const hs = state.hitstop;
    if (!hs || !CONFIG.juice.hitstop?.enabled) {
      return now;
    }

    const elapsed = now - hs.startedAt;
    if (elapsed <= 0) {
      return now;
    }

    const timeScale = clamp(CONFIG.juice.hitstop.timeScale ?? 0, 0, 1);
    const dur = hs.durationMs;
    const rec = hs.recoverMs || 0;

    if (elapsed <= dur) {
      return hs.startedAt + elapsed * timeScale;
    }

    if (rec > 0 && elapsed < dur + rec) {
      const lag = dur * (1 - timeScale);
      const u = (elapsed - dur) / rec;
      const easeRemaining = (1 - u) * (1 - u);
      return now - lag * easeRemaining;
    }

    return now;
  }

  /**
   * Offset dello screen shake: oscillazione sinusoidale con ampiezza che decade in modo quadratico.
   * Si applica solo al mondo di gioco (non all'HUD) e non tocca le coordinate di input.
   */
  function getShakeOffset(state, now) {
    const shake = state.shake;
    if (!shake) {
      shakeOffsetOut.x = 0;
      shakeOffsetOut.y = 0;
      return shakeOffsetOut;
    }

    const elapsed = now - shake.startedAt;
    if (elapsed < 0 || elapsed >= shake.durationMs) {
      shakeOffsetOut.x = 0;
      shakeOffsetOut.y = 0;
      return shakeOffsetOut;
    }

    const decay = (1 - elapsed / shake.durationMs) ** 2;
    const phase = (elapsed / 1000) * Math.PI * 2 * CONFIG.juice.shake.frequencyHz;
    shakeOffsetOut.x = Math.sin(phase) * shake.intensityPx * decay;
    // Frequenza verticale incommensurabile con quella orizzontale: moto meno meccanico
    shakeOffsetOut.y = Math.cos(phase * 1.3) * shake.intensityPx * decay * 0.7;
    return shakeOffsetOut;
  }

  /**
   * Alone sottile ai bordi (gradiente radiale trasparente al centro) quando la combo supera la soglia.
   * Il livello sale/scende con un easing esponenziale e riceve un piccolo pulse a ogni colpo.
   */
  function drawComboGlow(ctx, width, height, state, now, dtSeconds) {
    const g = CONFIG.juice.comboGlow;
    if (!g.enabled) {
      return;
    }

    const profile = g.modeProfile?.[state.modeId] || null;
    const threshold = profile?.threshold ?? g.threshold;
    const fullAtCombo = profile?.fullAtCombo ?? g.fullAtCombo;
    const maxAlpha = profile?.maxAlpha ?? g.maxAlpha;
    const pulseBoost = profile?.pulseBoost ?? g.pulseBoost;
    const easePerSecond = profile?.easePerSecond ?? g.easePerSecond;

    const span = Math.max(1, fullAtCombo - threshold);
    const targetLevel =
      state.combo >= threshold ? clamp((state.combo - threshold + 1) / span, 0, 1) : 0;
    comboGlowLevel += (targetLevel - comboGlowLevel) * clamp(easePerSecond * dtSeconds, 0, 1);

    let pulse = 0;
    if (state.lastComboAt !== null) {
      const age = now - state.lastComboAt;
      if (age >= 0 && age < g.pulseDurationMs) {
        pulse = 1 - age / g.pulseDurationMs;
      }
    }

    const alpha = comboGlowLevel * (maxAlpha + pulse * pulseBoost);
    if (alpha < 0.004) {
      return;
    }

    const rgb =
      state.modeId === 'hardcore'
        ? CONFIG.colors.comboGlowHardcoreRgb || CONFIG.colors.comboGlowRgb
        : CONFIG.colors.comboGlowRgb;
    const gradKey = `${width}|${height}|${rgb}|${g.innerRadiusRatio}`;

    if (typeof document !== 'undefined') {
      if (cachedComboTex.key !== gradKey || !cachedComboTex.canvas) {
        const built = buildVignetteTexture(width, height, rgb, g.innerRadiusRatio);
        cachedComboTex = built
          ? { key: gradKey, ...built }
          : { key: '', canvas: null, w: 0, h: 0, holeHalf: 0 };
      }
      if (cachedComboTex.canvas) {
        drawVignetteBorderStrips(ctx, cachedComboTex, width, height, alpha);
        return;
      }
    }

    let gradient = cachedComboGrad.grad;
    if (cachedComboGrad.ctx !== ctx || cachedComboGrad.key !== gradKey || !gradient) {
      const innerRadius = Math.min(width, height) * g.innerRadiusRatio;
      const outerRadius = Math.hypot(width, height) / 2;
      gradient = ctx.createRadialGradient(
        width / 2,
        height / 2,
        innerRadius,
        width / 2,
        height / 2,
        outerRadius
      );
      gradient.addColorStop(0, `rgba(${rgb}, 0)`);
      gradient.addColorStop(1, `rgba(${rgb}, 1)`);
      cachedComboGrad = { ctx, key: gradKey, grad: gradient };
    }

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  /**
   * Pulse luminoso morbido SOLO sui lati esterni SX/DX al raggiungimento di una milestone.
   * Usa gradienti radiali ellittici che si azzerano esattamente al bordo della comfort zone
   * e sfumano dolcemente verso alto e basso (nessuna giunzione spezzata agli angoli).
   */
  function drawMilestoneBorderPulse(ctx, width, height, state, now) {
    const ms = state.milestone;
    const cfg = CONFIG.juice.milestones;
    if (!ms || !cfg || !cfg.enabled) {
      return;
    }

    const age = now - ms.startedAt;
    const dur = ms.borderDurationMs;
    if (age < 0 || age >= dur) {
      return;
    }

    const intensity = ms.intensity ?? cfg.modeIntensity?.[ms.modeId] ?? 1;
    if (intensity <= 0.001) {
      return;
    }

    const t = age / dur;
    // Salita rapida (15% durata) seguita da dissolvenza morbida
    const envelope = t < 0.15 ? t / 0.15 : (1 - (t - 0.15) / 0.85) ** 1.7;
    const alpha = envelope * cfg.borderPulseMaxAlpha * intensity;
    if (alpha < 0.004) {
      return;
    }

    const rgb =
      ms.rgb ||
      (ms.modeId === 'zen'
        ? CONFIG.colors.milestonePulseZenRgb || CONFIG.colors.milestonePulseRgb
        : ms.modeId === 'hardcore'
          ? CONFIG.colors.milestonePulseHardcoreRgb || CONFIG.colors.milestonePulseRgb
          : CONFIG.colors.milestonePulseRgb);

    // Raggio orizzontale = margine laterale della comfort zone (0 overlap sui target)
    const rx = Math.max(8, width * CONFIG.comfortZone.marginX);
    const midY = height * ((CONFIG.comfortZone.top + CONFIG.comfortZone.bottom) / 2);
    const ry = height * 0.44;
    const scaleY = ry / rx;
    const rimTop = Math.max(0, midY - ry * 0.88);
    const rimBottom = Math.min(height, midY + ry * 0.88);

    const msGradKey = `${width}|${height}|${rgb}|${rx.toFixed(1)}`;
    if (cachedMilestoneGrads.ctx !== ctx || cachedMilestoneGrads.key !== msGradKey) {
      const leftGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
      leftGrad.addColorStop(0, `rgba(${rgb}, 1)`);
      leftGrad.addColorStop(0.55, `rgba(${rgb}, 0.42)`);
      leftGrad.addColorStop(1, `rgba(${rgb}, 0)`);

      const rimGrad = ctx.createLinearGradient(0, rimTop, 0, rimBottom);
      rimGrad.addColorStop(0, `rgba(${rgb}, 0)`);
      rimGrad.addColorStop(0.28, `rgba(${rgb}, 0.9)`);
      rimGrad.addColorStop(0.72, `rgba(${rgb}, 0.9)`);
      rimGrad.addColorStop(1, `rgba(${rgb}, 0)`);

      cachedMilestoneGrads = {
        ctx,
        key: msGradKey,
        left: leftGrad,
        right: leftGrad,
        rim: rimGrad,
      };
    }

    ctx.save();
    ctx.globalAlpha = alpha;

    // Alone ellittico laterale sinistro (0 .. rx)
    ctx.save();
    ctx.translate(0, midY);
    ctx.scale(1, scaleY);
    ctx.fillStyle = cachedMilestoneGrads.left;
    ctx.fillRect(0, -rx, rx, rx * 2);
    ctx.restore();

    // Alone ellittico laterale destro (width - rx .. width)
    ctx.save();
    ctx.translate(width, midY);
    ctx.scale(1, scaleY);
    ctx.fillStyle = cachedMilestoneGrads.right;
    ctx.fillRect(-rx, -rx, rx, rx * 2);
    ctx.restore();

    // Sottile filetto neon solo sui due bordi laterali, sfumato dolcemente verso alto e basso
    ctx.strokeStyle = cachedMilestoneGrads.rim;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(1.25, rimTop);
    ctx.lineTo(1.25, rimBottom);
    ctx.moveTo(width - 1.25, rimTop);
    ctx.lineTo(width - 1.25, rimBottom);
    ctx.stroke();

    ctx.restore();
  }

  /** Micro-vignetta rossa sui bordi quando si perde energia in Arcade. */
  function drawDamageFlash(ctx, width, height, state, now) {
    if (state.lastDamageAt === null) {
      return;
    }
    const age = now - state.lastDamageAt;
    const dur = CONFIG.effects.damageFlashDurationMs;
    if (age < 0 || age >= dur) {
      return;
    }

    const peakAlpha = state.modeId === 'hardcore' ? 0.28 : 0.22;
    const alpha = (1 - age / dur) * peakAlpha;
    const rgb = CONFIG.colors.damageFlashRgb;
    const gradKey = `${width}|${height}|${rgb}`;

    if (typeof document !== 'undefined') {
      if (cachedDamageTex.key !== gradKey || !cachedDamageTex.canvas) {
        const built = buildVignetteTexture(width, height, rgb, 0.42);
        cachedDamageTex = built
          ? { key: gradKey, ...built }
          : { key: '', canvas: null, w: 0, h: 0, holeHalf: 0 };
      }
      if (cachedDamageTex.canvas) {
        drawVignetteBorderStrips(ctx, cachedDamageTex, width, height, alpha);
        return;
      }
    }

    let gradient = cachedDamageGrad.grad;
    if (cachedDamageGrad.ctx !== ctx || cachedDamageGrad.key !== gradKey || !gradient) {
      const innerRadius = Math.min(width, height) * 0.42;
      const outerRadius = Math.hypot(width, height) / 2;
      gradient = ctx.createRadialGradient(
        width / 2,
        height / 2,
        innerRadius,
        width / 2,
        height / 2,
        outerRadius
      );
      gradient.addColorStop(0, `rgba(${rgb}, 0)`);
      gradient.addColorStop(1, `rgba(${rgb}, 1)`);
      cachedDamageGrad = { ctx, key: gradKey, grad: gradient };
    }

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  function drawEffects(ctx, width, height, effects, now, radius, getTargetPalette, dpr = 1) {
    ctx.save();

    for (const fx of effects) {
      const rawElapsed = now - fx.createdAt;
      const delayMs = fx.delayMs || 0;
      if (rawElapsed < delayMs) {
        continue;
      }

      const activeDuration = Math.max(1, fx.durationMs - delayMs);
      const elapsed = rawElapsed - delayMs;
      const t = clamp(elapsed / activeDuration, 0, 1);
      const fade = 1 - t;

      if (fx.kind === 'ring') {
        const x = fx.nx * width;
        const y = fx.ny * height;
        const eased = 1 - (1 - t) * (1 - t);
        const expandedRadius = radius * (1 + fx.expandScale * eased);
        const baseAlpha = fx.grade === 'good' ? 0.72 : 1;
        const baseWidth = fx.lineWidth || 4.5;

        ctx.globalAlpha = fade * baseAlpha;
        ctx.beginPath();
        ctx.arc(x, y, expandedRadius, 0, Math.PI * 2);
        ctx.strokeStyle = fx.color;
        ctx.lineWidth = Math.max(1.25, baseWidth * (0.25 + 0.75 * fade));
        ctx.stroke();
      } else if (fx.kind === 'flash') {
        const x = fx.nx * width;
        const y = fx.ny * height;
        const peakAlpha = fx.alpha ?? CONFIG.juice.colorFlash.alpha;
        // Perfect ha un flash più secco (decadimento più rapido), Good più morbido
        const flashFade = fx.grade === 'perfect' ? fade ** 1.65 : fade ** 1.15;

        ctx.globalAlpha = flashFade * peakAlpha;
        ctx.beginPath();
        ctx.arc(x, y, radius * (1 + (fx.grade === 'perfect' ? 0.28 : 0.18) * t), 0, Math.PI * 2);
        ctx.fillStyle = fx.color;
        ctx.fill();
      } else if (fx.kind === 'burst') {
        // Piccolo burst cromatico a micro-raggi minimali attorno al punto colpito (Perfect)
        const cx = fx.nx * width;
        const cy = fx.ny * height;
        const eased = 1 - (1 - t) ** 3;
        const spokes = fx.spokes || 6;
        const innerR = radius * (0.78 + 0.45 * eased);
        const outerR = innerR + radius * (fx.lengthRatio || 0.7) * (0.35 + 0.65 * fade);

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(1.5, 3 * fade);
        ctx.globalAlpha = fade * 0.92;
        for (let i = 0; i < spokes; i += 1) {
          const angle = (fx.angleOffset || 0) + (i / spokes) * Math.PI * 2;
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          ctx.strokeStyle = i % 2 === 0 ? fx.color : fx.accentColor;
          ctx.beginPath();
          ctx.moveTo(cx + cos * innerR, cy + sin * innerR);
          ctx.lineTo(cx + cos * outerR, cy + sin * outerR);
          ctx.stroke();
        }
        ctx.restore();
      } else if (fx.kind === 'linkFlash') {
        ctx.globalAlpha = fade * 0.9;
        ctx.strokeStyle = fx.color;
        ctx.lineWidth = CONFIG.target.doubleLinkLineWidth + 3 * fade;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(fx.nx1 * width, fx.ny1 * height);
        ctx.lineTo(fx.nx2 * width, fx.ny2 * height);
        ctx.stroke();
      } else if (fx.kind === 'burstLink') {
        // Scia energetica fluida che collega due nodi consecutivi colpiti della catena burst
        const x1 = fx.nx1 * width;
        const y1 = fx.ny1 * height;
        const x2 = fx.nx2 * width;
        const y2 = fx.ny2 * height;
        const headT = clamp(t * 2.8, 0, 1);
        const tailT = clamp((t - 0.12) * 1.15, 0, 1);
        const sx = x1 + (x2 - x1) * tailT;
        const sy = y1 + (y2 - y1) * tailT;
        const ex = x1 + (x2 - x1) * headT;
        const ey = y1 + (y2 - y1) * headT;

        ctx.save();
        ctx.lineCap = 'round';
        ctx.globalAlpha = fade * 0.92;
        ctx.strokeStyle = fx.color;
        ctx.lineWidth = Math.max(2, (CONFIG.burst.arcTrackLineWidth || 6) * (0.55 + 0.65 * fade));
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        ctx.globalAlpha = fade * 0.95;
        ctx.strokeStyle = fx.coreColor;
        ctx.lineWidth = Math.max(1.2, 2.8 * fade);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();
        ctx.restore();
      } else if (fx.kind === 'burstComplete') {
        // Impulso luminoso lungo l'intero arco al completamento senza miss della catena
        const len = fx.points.length;
        if (len >= 2) {
          for (let i = 0; i < len; i += 1) {
            const p = fx.points[i];
            let slot = arcPtsScratch[i];
            if (!slot) {
              slot = { x: 0, y: 0 };
              arcPtsScratch[i] = slot;
            }
            slot.x = p.nx * width;
            slot.y = p.ny * height;
          }
          const traceArc = () => {
            ctx.beginPath();
            ctx.moveTo(arcPtsScratch[0].x, arcPtsScratch[0].y);
            if (len === 2) {
              ctx.lineTo(arcPtsScratch[1].x, arcPtsScratch[1].y);
            } else {
              for (let i = 1; i < len - 1; i += 1) {
                const mx = (arcPtsScratch[i].x + arcPtsScratch[i + 1].x) * 0.5;
                const my = (arcPtsScratch[i].y + arcPtsScratch[i + 1].y) * 0.5;
                ctx.quadraticCurveTo(arcPtsScratch[i].x, arcPtsScratch[i].y, mx, my);
              }
              ctx.lineTo(arcPtsScratch[len - 1].x, arcPtsScratch[len - 1].y);
            }
          };

          const easeFade = fade ** 1.35;
          ctx.save();
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';

          traceArc();
          ctx.globalAlpha = easeFade * 0.72;
          ctx.strokeStyle = fx.accentColor;
          ctx.lineWidth = (CONFIG.burst.arcTrackLineWidth || 6) * (1.2 + 1.1 * t);
          ctx.stroke();

          traceArc();
          ctx.globalAlpha = easeFade * 0.95;
          ctx.strokeStyle = fx.color;
          ctx.lineWidth = Math.max(1.5, 4.2 * fade);
          ctx.stroke();
          ctx.restore();
        }
      } else if (fx.kind === 'swipeTrail') {
        // Scia direzionale fluida (3-5 segmenti interpolati) dal centro target lungo il vettore flick
        const cfg = CONFIG.juice.swipeTrail;
        const segments = clamp(Math.round(cfg.segments || 4), 3, 6);
        const rawLen = fx.flickDistancePx || radius * 1.9;
        const totalLen = clamp(
          rawLen * 1.15,
          radius * cfg.minLengthRatio,
          radius * cfg.maxLengthRatio
        );

        const headEase = 1 - (1 - t) ** 3;
        const headPos = totalLen * (0.35 + 0.65 * headEase);
        const tailPos = headPos * (t * t * 0.88);
        const span = Math.max(1, headPos - tailPos);
        const widthMul = fx.grade === 'perfect' ? cfg.perfectWidthBoost : 0.88;
        const lifeAlpha = fade ** 1.15;

        ctx.save();
        ctx.translate(fx.nx * width, fx.ny * height);
        ctx.rotate(fx.angleRad);
        ctx.lineCap = 'round';

        for (let i = 0; i < segments; i += 1) {
          const frac0 = i / segments;
          const frac1 = (i + 1) / segments;
          const x0 = tailPos + span * frac0;
          const x1 = tailPos + span * frac1;
          const segWidth =
            (cfg.tailWidthPx + (cfg.headWidthPx - cfg.tailWidthPx) * frac1) *
            widthMul *
            (0.45 + 0.55 * fade);

          ctx.globalAlpha = lifeAlpha * (0.22 + 0.78 * frac1 ** 1.3);
          ctx.strokeStyle = fx.color;
          ctx.lineWidth = Math.max(1.2, segWidth);
          ctx.beginPath();
          ctx.moveTo(x0, 0);
          ctx.lineTo(x1, 0);
          ctx.stroke();
        }

        // Sottile core luminoso sulla parte anteriore della scia per i Perfect
        if (fx.grade === 'perfect' && cfg.perfectCoreHighlight) {
          ctx.globalAlpha = lifeAlpha * 0.85;
          ctx.strokeStyle = CONFIG.colors.swipeTrailCore || CONFIG.colors.perfectFlash;
          ctx.lineWidth = Math.max(1.2, cfg.headWidthPx * 0.34 * fade);
          ctx.beginPath();
          ctx.moveTo(tailPos + span * 0.45, 0);
          ctx.lineTo(headPos, 0);
          ctx.stroke();
        }

        ctx.restore();
      } else if (fx.kind === 'pop') {
        // Pop elastico: oscillazione smorzata (parte da scala 1, sale rapida, rimbalza e si spegne)
        const pop = CONFIG.juice.pop;
        const bump =
          pop.amplitude * Math.exp(-pop.damping * t) * Math.sin(t * Math.PI * 2 * pop.cycles);
        const palette =
          fx.snapshot?.fill && fx.snapshot?.stroke
            ? { fill: fx.snapshot.fill, stroke: fx.snapshot.stroke }
            : getTargetPalette
              ? getTargetPalette(fx.snapshot)
              : { fill: 'rgba(255, 255, 255, 0.22)', stroke: '#f8fafc' };
        let popRadius = fx.snapshot?.radius ?? radius;
        if (fx.snapshot?.type === 'burst') {
          const b = CONFIG.burst;
          if (fx.snapshot.chainIndex === 0) {
            popRadius = radius * (b.headScale ?? 1.11);
          } else {
            const total = Math.max(2, fx.snapshot.chainTotal || 2);
            const ratio = clamp((fx.snapshot.chainIndex || 0) / (total - 1), 0, 1);
            const tailScale = b.tailScale ?? b.nodeRadiusScale ?? 0.86;
            popRadius = radius * Math.max(0.45, tailScale - ratio * (b.taper ?? 0));
          }
        }

        ctx.globalAlpha = fade ** 1.4;
        ctx.beginPath();
        ctx.arc(fx.nx * width, fx.ny * height, popRadius * (1 + bump), 0, Math.PI * 2);
        ctx.fillStyle = palette.fill;
        ctx.fill();
        ctx.lineWidth = CONFIG.target.targetBorderWidth;
        ctx.strokeStyle = palette.stroke;
        ctx.stroke();
      } else if (fx.kind === 'particles') {
        // easeOutCubic: partono veloci dal bordo del cerchio e rallentano
        const eased = 1 - (1 - t) ** 3;
        const cx = fx.nx * width;
        const cy = fx.ny * height;
        const baseAlpha = fx.grade === 'good' ? 0.75 : 1;

        ctx.globalAlpha = fade * baseAlpha;
        for (let i = 0; i < fx.particles.length; i += 1) {
          const p = fx.particles[i];
          const dist = radius * 0.7 + p.distancePx * eased;
          ctx.fillStyle = fx.glintColor && i % 3 === 0 ? fx.glintColor : fx.color;
          ctx.beginPath();
          ctx.arc(cx + p.cos * dist, cy + p.sin * dist, p.sizePx * (1 - 0.5 * t), 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (fx.kind === 'shockwave') {
        // Onda d'urto circolare a doppio tratto stratificato (zero shadowBlur)
        const cx = fx.nx * width;
        const cy = fx.ny * height;
        const eased = 1 - (1 - t) ** 3;
        const r = radius * (fx.startRadiusMul + (fx.endRadiusMul - fx.startRadiusMul) * eased);
        const life = fade ** 1.25 * (fx.alpha ?? 0.92);
        const lw = Math.max(1.2, (fx.lineWidth || 4.2) * (0.28 + 0.72 * fade));

        ctx.globalAlpha = life * 0.28;
        ctx.strokeStyle = fx.color;
        ctx.lineWidth = lw * 2.5;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();

        ctx.globalAlpha = life * 0.95;
        ctx.strokeStyle = fx.color;
        ctx.lineWidth = lw;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();

        ctx.globalAlpha = life * 0.85;
        ctx.strokeStyle = fx.coreColor || '#ffffff';
        ctx.lineWidth = Math.max(1, lw * 0.36);
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();
      } else if (fx.kind === 'polyWave') {
        // Corona poligonale neon in espansione con leggera rotazione (coerente con i nodi geometrici)
        const cx = fx.nx * width;
        const cy = fx.ny * height;
        const eased = 1 - (1 - t) ** 3;
        const r = radius * (fx.startRadiusMul + (fx.endRadiusMul - fx.startRadiusMul) * eased);
        const rot = (fx.rotationRad || 0) + (fx.spinRad || 0) * eased;
        const sides = fx.sides || 6;
        const life = fade ** 1.3 * (fx.alpha ?? 0.88);
        const lw = Math.max(1.1, (fx.lineWidth || 2.6) * (0.32 + 0.68 * fade));

        const tracePoly = (polyR) => {
          ctx.beginPath();
          for (let i = 0; i < sides; i += 1) {
            const a = rot + (i * Math.PI * 2) / sides;
            const px = cx + Math.cos(a) * polyR;
            const py = cy + Math.sin(a) * polyR;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
        };

        ctx.save();
        ctx.lineJoin = 'round';
        ctx.globalAlpha = life * 0.25;
        ctx.strokeStyle = fx.color;
        ctx.lineWidth = lw * 2.4;
        tracePoly(r);
        ctx.stroke();

        ctx.globalAlpha = life * 0.92;
        ctx.strokeStyle = fx.color;
        ctx.lineWidth = lw;
        tracePoly(r);
        ctx.stroke();

        ctx.globalAlpha = life * 0.6;
        ctx.strokeStyle = fx.coreColor || '#ffffff';
        ctx.lineWidth = Math.max(1, lw * 0.42);
        tracePoly(r * 0.86);
        ctx.stroke();
        ctx.restore();
      } else if (fx.kind === 'glintSparks') {
        // Scintille radiali a micro-segmento nitido (1 pass, zero blur)
        const cx = fx.nx * width;
        const cy = fx.ny * height;
        const eased = 1 - (1 - t) ** 3;
        const life = fade ** 1.15;

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(1.1, (fx.lineWidth || 2.2) * (0.35 + 0.65 * fade));
        ctx.globalAlpha = life * 0.95;

        for (let i = 0; i < fx.sparks.length; i += 1) {
          const s = fx.sparks[i];
          const headDist = radius * 0.85 + s.distancePx * eased;
          const tailLen = s.lengthPx * (0.35 + 0.65 * fade);
          const tailDist = Math.max(radius * 0.4, headDist - tailLen);
          ctx.strokeStyle = s.accent ? fx.accentColor : fx.color;
          ctx.beginPath();
          ctx.moveTo(cx + s.cos * tailDist, cy + s.sin * tailDist);
          ctx.lineTo(cx + s.cos * headDist, cy + s.sin * headDist);
          ctx.stroke();
        }
        ctx.restore();
      } else if (fx.kind === 'label') {
        const ft = CONFIG.juice.floatingText;
        const isPerfect = fx.grade === 'perfect';
        const isGood = fx.grade === 'good';
        const risePx = isPerfect || isGood ? ft.risePx || 20 : CONFIG.effects.judgmentRisePx;
        const x = fx.nx * width;
        const y = fx.ny * height - risePx * (1 - (1 - t) * (1 - t));
        const fontSize = isPerfect
          ? ft.perfectFontSizePx || ft.fontSizePx
          : isGood
            ? ft.goodFontSizePx || ft.fontSizePx
            : ft.fontSizePx;

        // Micro-pop iniziale solo su PERFECT; GOOD resta più discreto e attenuato
        const scale = isPerfect ? 1 + (ft.perfectPopScale - 1) * (1 - t) ** 2 : 1;
        const alpha = isGood ? fade * (ft.goodAlpha ?? 0.78) : fade;

        const sprite = getLabelSprite(fx.text, fx.color, fontSize, dpr);
        if (sprite) {
          const drawW = sprite.cssW * scale;
          const drawH = sprite.cssH * scale;
          ctx.globalAlpha = alpha;
          ctx.drawImage(sprite.canvas, x - drawW * 0.5, y - drawH * 0.5, drawW, drawH);
        } else {
          ctx.save();
          ctx.translate(x, y);
          if (scale !== 1) {
            ctx.scale(scale, scale);
          }
          ctx.globalAlpha = alpha;
          ctx.fillStyle = fx.color;
          ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(fx.text, 0, 0);
          ctx.restore();
        }
      }
    }

    ctx.restore();
  }

  return {
    resetVisuals,
    createVisualHitstop,
    createShake,
    createJudgmentLabel,
    createHitEffects,
    createDoubleHitEffects,
    createSwipeHitEffects,
    createBurstHitEffects,
    createArmEffect,
    createShockwave,
    createPolyWave,
    createGlintSparks,
    createMissEffects,
    getVisualNow,
    getShakeOffset,
    drawComboGlow,
    drawMilestoneBorderPulse,
    drawDamageFlash,
    drawEffects,
  };
}
