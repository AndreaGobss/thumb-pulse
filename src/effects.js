import { CONFIG } from './config.js';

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

  function createShake(now) {
    const cfg = CONFIG.juice.shake;
    if (!cfg.enabled) {
      return null;
    }
    return { startedAt: now, durationMs: cfg.durationMs, intensityPx: cfg.intensityPx };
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
        snapshot: { type: target.type, side: target.side, status: 'active' },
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
      return { x: 0, y: 0 };
    }

    const elapsed = now - shake.startedAt;
    if (elapsed < 0 || elapsed >= shake.durationMs) {
      return { x: 0, y: 0 };
    }

    const decay = (1 - elapsed / shake.durationMs) ** 2;
    const phase = (elapsed / 1000) * Math.PI * 2 * CONFIG.juice.shake.frequencyHz;
    return {
      x: Math.sin(phase) * shake.intensityPx * decay,
      // Frequenza verticale incommensurabile con quella orizzontale: moto meno meccanico
      y: Math.cos(phase * 1.3) * shake.intensityPx * decay * 0.7,
    };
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

    const span = Math.max(1, g.fullAtCombo - g.threshold);
    const targetLevel =
      state.combo >= g.threshold ? clamp((state.combo - g.threshold + 1) / span, 0, 1) : 0;
    comboGlowLevel += (targetLevel - comboGlowLevel) * clamp(g.easePerSecond * dtSeconds, 0, 1);

    let pulse = 0;
    if (state.lastComboAt !== null) {
      const age = now - state.lastComboAt;
      if (age >= 0 && age < g.pulseDurationMs) {
        pulse = 1 - age / g.pulseDurationMs;
      }
    }

    const alpha = comboGlowLevel * (g.maxAlpha + pulse * g.pulseBoost);
    if (alpha < 0.004) {
      return;
    }

    const rgb = CONFIG.colors.comboGlowRgb;
    const innerRadius = Math.min(width, height) * g.innerRadiusRatio;
    const outerRadius = Math.hypot(width, height) / 2;
    const gradient = ctx.createRadialGradient(
      width / 2,
      height / 2,
      innerRadius,
      width / 2,
      height / 2,
      outerRadius
    );
    gradient.addColorStop(0, `rgba(${rgb}, 0)`);
    gradient.addColorStop(1, `rgba(${rgb}, 1)`);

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

    const intensity = cfg.modeIntensity?.[ms.modeId] ?? 1;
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
      ms.modeId === 'zen'
        ? CONFIG.colors.milestonePulseZenRgb || CONFIG.colors.milestonePulseRgb
        : CONFIG.colors.milestonePulseRgb;

    // Raggio orizzontale = margine laterale della comfort zone (0 overlap sui target)
    const rx = Math.max(8, width * CONFIG.comfortZone.marginX);
    const midY = height * ((CONFIG.comfortZone.top + CONFIG.comfortZone.bottom) / 2);
    const ry = height * 0.44;
    const scaleY = ry / rx;

    ctx.save();
    ctx.globalAlpha = alpha;

    // Alone ellittico laterale sinistro (0 .. rx)
    ctx.save();
    ctx.translate(0, midY);
    ctx.scale(1, scaleY);
    const leftGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    leftGrad.addColorStop(0, `rgba(${rgb}, 1)`);
    leftGrad.addColorStop(0.55, `rgba(${rgb}, 0.42)`);
    leftGrad.addColorStop(1, `rgba(${rgb}, 0)`);
    ctx.fillStyle = leftGrad;
    ctx.fillRect(0, -rx, rx, rx * 2);
    ctx.restore();

    // Alone ellittico laterale destro (width - rx .. width)
    ctx.save();
    ctx.translate(width, midY);
    ctx.scale(1, scaleY);
    const rightGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    rightGrad.addColorStop(0, `rgba(${rgb}, 1)`);
    rightGrad.addColorStop(0.55, `rgba(${rgb}, 0.42)`);
    rightGrad.addColorStop(1, `rgba(${rgb}, 0)`);
    ctx.fillStyle = rightGrad;
    ctx.fillRect(-rx, -rx, rx, rx * 2);
    ctx.restore();

    // Sottile filetto neon solo sui due bordi laterali, sfumato dolcemente verso alto e basso
    const rimTop = Math.max(0, midY - ry * 0.88);
    const rimBottom = Math.min(height, midY + ry * 0.88);
    const rimGrad = ctx.createLinearGradient(0, rimTop, 0, rimBottom);
    rimGrad.addColorStop(0, `rgba(${rgb}, 0)`);
    rimGrad.addColorStop(0.28, `rgba(${rgb}, 0.9)`);
    rimGrad.addColorStop(0.72, `rgba(${rgb}, 0.9)`);
    rimGrad.addColorStop(1, `rgba(${rgb}, 0)`);

    ctx.strokeStyle = rimGrad;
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

    const alpha = (1 - age / dur) * 0.22;
    const rgb = CONFIG.colors.damageFlashRgb;
    const innerRadius = Math.min(width, height) * 0.42;
    const outerRadius = Math.hypot(width, height) / 2;
    const gradient = ctx.createRadialGradient(
      width / 2,
      height / 2,
      innerRadius,
      width / 2,
      height / 2,
      outerRadius
    );
    gradient.addColorStop(0, `rgba(${rgb}, 0)`);
    gradient.addColorStop(1, `rgba(${rgb}, 1)`);

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  function drawEffects(ctx, width, height, effects, now, radius, getTargetPalette) {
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
        const palette = getTargetPalette(fx.snapshot);

        ctx.globalAlpha = fade ** 1.4;
        ctx.beginPath();
        ctx.arc(fx.nx * width, fx.ny * height, radius * (1 + bump), 0, Math.PI * 2);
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
    createArmEffect,
    createMissEffects,
    getVisualNow,
    getShakeOffset,
    drawComboGlow,
    drawMilestoneBorderPulse,
    drawDamageFlash,
    drawEffects,
  };
}
