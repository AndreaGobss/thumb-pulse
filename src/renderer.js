import { CONFIG, MODES } from './config.js';

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Renderer Canvas 2D con gestione esplicita di devicePixelRatio (DPR).
 * Tutte le coordinate di disegno sono espresse in pixel CSS logici;
 * il buffer interno viene scalato con ctx.setTransform(dpr, 0, 0, dpr, 0, 0).
 */
export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');

  let width = 1;
  let height = 1;
  let dpr = 1;
  let safeAreaTop = 0;
  let comboGlowLevel = 0; // 0..1, interpolato per evitare accensioni/spegnimenti bruschi
  let displayedHealth = null; // interpolazione fluida della barra energia Arcade

  function getTargetRadius() {
    const { radiusRatio, minRadiusPx, maxRadiusPx } = CONFIG.target;
    return clamp(width * radiusRatio, minRadiusPx, maxRadiusPx);
  }

  function resetVisuals() {
    comboGlowLevel = 0;
    displayedHealth = null;
  }

  function resize(cssWidth, cssHeight, nextDpr, nextSafeAreaTop = 0) {
    width = Math.max(1, cssWidth);
    height = Math.max(1, cssHeight);
    dpr = clamp(nextDpr || 1, 1, CONFIG.render.maxDpr);
    safeAreaTop = Math.max(0, nextSafeAreaTop);

    // Dimensiona il backing store in pixel fisici per nitidezza nativa
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    // Imposta trasformazione assoluta (mai cumulativa come ctx.scale)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function toPixelPos(target) {
    return {
      x: target.nx * width,
      y: target.ny * height,
    };
  }

  function drawBackground() {
    ctx.fillStyle = CONFIG.colors.background;
    ctx.fillRect(0, 0, width, height);

    // Leggero glow radiale centrato sulla comfort zone per dare profondità
    const glowY = height * ((CONFIG.comfortZone.top + CONFIG.comfortZone.bottom) / 2);
    const gradient = ctx.createRadialGradient(
      width * 0.5,
      glowY,
      10,
      width * 0.5,
      glowY,
      Math.max(width, height) * 0.65
    );
    gradient.addColorStop(0, CONFIG.colors.backgroundGlow);
    gradient.addColorStop(1, 'rgba(11, 14, 23, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
  }

  /**
   * Alone sottile ai bordi (gradiente radiale trasparente al centro) quando la combo supera la soglia.
   * Il livello sale/scende con un easing esponenziale e riceve un piccolo pulse a ogni colpo.
   */
  function drawComboGlow(state, now, dtSeconds) {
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

  /** Micro-vignetta rossa sui bordi quando si perde energia in Arcade. */
  function drawDamageFlash(state, now) {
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

  function drawComfortZoneGuide() {
    if (!CONFIG.render.showComfortZoneGuide) {
      return;
    }

    const { top, bottom, marginX } = CONFIG.comfortZone;
    const x = width * marginX;
    const y = height * top;
    const zoneW = width * (1 - marginX * 2);
    const zoneH = height * (bottom - top);

    ctx.save();
    ctx.strokeStyle = CONFIG.colors.comfortZoneStroke;
    ctx.lineWidth = 1;
    ctx.setLineDash([6, 8]);
    ctx.strokeRect(x, y, zoneW, zoneH);

    // Linea mediana verticale molto discreta tra pollice SX e pollice DX
    ctx.strokeStyle = CONFIG.colors.comfortZoneDivider;
    ctx.beginPath();
    ctx.moveTo(width * 0.5, y);
    ctx.lineTo(width * 0.5, y + zoneH);
    ctx.stroke();
    ctx.restore();
  }

  function drawDoubleLinks(targets) {
    const pairs = new Map();

    for (const target of targets) {
      if (target.pairId === null) {
        continue;
      }
      if (!pairs.has(target.pairId)) {
        pairs.set(target.pairId, []);
      }
      pairs.get(target.pairId).push(target);
    }

    ctx.save();
    ctx.lineWidth = CONFIG.target.doubleLinkLineWidth;
    ctx.lineCap = 'round';

    for (const pair of pairs.values()) {
      if (pair.length !== 2) {
        continue;
      }
      const [a, b] = pair;
      const posA = toPixelPos(a);
      const posB = toPixelPos(b);
      const isAnyArmed = a.status === 'armed' || b.status === 'armed';

      ctx.strokeStyle = isAnyArmed ? CONFIG.colors.doubleLinkArmed : CONFIG.colors.doubleLink;
      ctx.beginPath();
      ctx.moveTo(posA.x, posA.y);
      ctx.lineTo(posB.x, posB.y);
      ctx.stroke();
    }

    ctx.restore();
  }

  function getTargetPalette(target) {
    if (target.status === 'armed') {
      return {
        fill: CONFIG.colors.armedFill,
        stroke: CONFIG.colors.armedStroke,
      };
    }
    if (target.type === 'swipe') {
      if (target.status === 'tracking') {
        return {
          fill: CONFIG.colors.swipeTrackingFill,
          stroke: CONFIG.colors.swipeTrackingStroke,
        };
      }
      return {
        fill: CONFIG.colors.swipeFill,
        stroke: CONFIG.colors.swipeStroke,
      };
    }
    if (target.type === 'double') {
      return {
        fill: CONFIG.colors.doubleFill,
        stroke: CONFIG.colors.doubleStroke,
      };
    }
    if (target.side === 'left') {
      return {
        fill: CONFIG.colors.leftFill,
        stroke: CONFIG.colors.leftStroke,
      };
    }
    return {
      fill: CONFIG.colors.rightFill,
      stroke: CONFIG.colors.rightStroke,
    };
  }

  /**
   * Disegna la coda corta e la freccia direzionale orientate lungo target.angleRad
   * (ruotando il contesto locale attorno al centro del target).
   */
  function drawSwipeIndicator(x, y, target, radius, palette) {
    const tailLen = radius * CONFIG.swipe.tailLengthRatio;
    const tipX = radius + tailLen;
    const headSize = Math.max(8, radius * 0.24);

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(target.angleRad);

    // Coda direzionale esterna con sfumatura verso la punta
    const tailGrad = ctx.createLinearGradient(radius * 0.7, 0, tipX, 0);
    tailGrad.addColorStop(0, CONFIG.colors.swipeTail);
    tailGrad.addColorStop(1, palette.stroke);

    ctx.strokeStyle = tailGrad;
    ctx.lineWidth = 4.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(radius * 0.85, 0);
    ctx.lineTo(tipX, 0);
    ctx.stroke();

    // Punta a chevron all'estremità della coda
    ctx.strokeStyle = palette.stroke;
    ctx.lineWidth = 3.2;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(tipX - headSize, -headSize * 0.72);
    ctx.lineTo(tipX, 0);
    ctx.lineTo(tipX - headSize, headSize * 0.72);
    ctx.stroke();

    // Freccia interna pulita al centro del cerchio per lettura immediata
    const innerSize = radius * 0.34;
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(-innerSize * 0.65, 0);
    ctx.lineTo(innerSize * 0.65, 0);
    ctx.moveTo(innerSize * 0.05, -innerSize * 0.6);
    ctx.lineTo(innerSize * 0.65, 0);
    ctx.lineTo(innerSize * 0.05, innerSize * 0.6);
    ctx.stroke();

    ctx.restore();

    // Traccia live minima mentre il pollice sta eseguendo lo swipe
    if (target.status === 'tracking') {
      const dx = target.swipeCurrentX - target.swipeStartX;
      const dy = target.swipeCurrentY - target.swipeStartY;
      const dist = Math.hypot(dx, dy);
      if (dist > 2) {
        const clampedDist = Math.min(dist, CONFIG.swipe.minDistancePx);
        const scale = clampedDist / dist;
        ctx.save();
        ctx.strokeStyle = palette.stroke;
        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + dx * scale, y + dy * scale);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  function drawTarget(target, now, radius) {
    const { x, y } = toPixelPos(target);
    const palette = getTargetPalette(target);

    // Usa approachTimeMs congelato allo spawn sul singolo target per evitare scatti tra le onde
    const approachMs = target.approachTimeMs || CONFIG.timing.approachTimeMs;
    const remainingMs = target.hitTime - now;
    const progress = clamp(remainingMs / approachMs, 0, 1);

    // Fade-in rapido nei primi 120ms per evitare comparsa brusca
    const ageMs = now - target.spawnTime;
    const alpha = clamp(ageMs / 120, 0, 1);

    ctx.save();
    ctx.globalAlpha = alpha;

    // 1. Anello di approccio (solo finché il nodo non è già stato armato)
    if (target.status !== 'armed') {
      const approachScale = 1 + (CONFIG.target.approachStartScale - 1) * progress;
      const approachRadius = radius * approachScale;

      ctx.beginPath();
      ctx.arc(x, y, approachRadius, 0, Math.PI * 2);
      ctx.strokeStyle = CONFIG.colors.approachRing;
      ctx.lineWidth = CONFIG.target.approachRingLineWidth;
      ctx.stroke();
    } else {
      // Halo bloccato sul nodo già colpito dal primo pollice in attesa del gemello
      ctx.beginPath();
      ctx.arc(x, y, radius * 1.18, 0, Math.PI * 2);
      ctx.strokeStyle = CONFIG.colors.armedStroke;
      ctx.lineWidth = CONFIG.target.approachRingLineWidth;
      ctx.stroke();
    }

    // 2. Cerchio principale del target
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = palette.fill;
    ctx.fill();
    ctx.lineWidth = CONFIG.target.targetBorderWidth;
    ctx.strokeStyle = palette.stroke;
    ctx.stroke();

    // 3. Indicatore centrale: freccia/coda per swipe, punto centrale per tap/double
    if (target.type === 'swipe') {
      drawSwipeIndicator(x, y, target, radius, palette);
    } else {
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = palette.stroke;
      ctx.fill();
    }

    ctx.restore();
  }

  function drawEffects(effects, now, radius) {
    ctx.save();

    for (const fx of effects) {
      const elapsed = now - fx.createdAt;
      const t = clamp(elapsed / fx.durationMs, 0, 1);
      const fade = 1 - t;

      if (fx.kind === 'ring') {
        const x = fx.nx * width;
        const y = fx.ny * height;
        const expandedRadius = radius * (1 + fx.expandScale * t);

        ctx.globalAlpha = fade;
        ctx.beginPath();
        ctx.arc(x, y, expandedRadius, 0, Math.PI * 2);
        ctx.strokeStyle = fx.color;
        ctx.lineWidth = Math.max(1.5, 4.5 * fade);
        ctx.stroke();
      } else if (fx.kind === 'flash') {
        const x = fx.nx * width;
        const y = fx.ny * height;

        ctx.globalAlpha = fade * CONFIG.juice.colorFlash.alpha;
        ctx.beginPath();
        ctx.arc(x, y, radius * (1 + 0.25 * t), 0, Math.PI * 2);
        ctx.fillStyle = fx.color;
        ctx.fill();
      } else if (fx.kind === 'linkFlash') {
        ctx.globalAlpha = fade * 0.9;
        ctx.strokeStyle = fx.color;
        ctx.lineWidth = CONFIG.target.doubleLinkLineWidth + 3 * fade;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(fx.nx1 * width, fx.ny1 * height);
        ctx.lineTo(fx.nx2 * width, fx.ny2 * height);
        ctx.stroke();
      } else if (fx.kind === 'swipeStreak') {
        const x = fx.nx * width;
        const y = fx.ny * height;
        const travel = radius * (0.8 + 1.8 * t);
        const length = radius * (0.9 * fade + 0.3);

        ctx.save();
        ctx.globalAlpha = fade;
        ctx.translate(x, y);
        ctx.rotate(fx.angleRad);
        ctx.strokeStyle = fx.color;
        ctx.lineWidth = Math.max(2, 6 * fade);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(travel - length, 0);
        ctx.lineTo(travel, 0);
        ctx.stroke();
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

        ctx.globalAlpha = fade;
        ctx.fillStyle = fx.color;
        for (const p of fx.particles) {
          const dist = radius * 0.7 + p.distancePx * eased;
          ctx.beginPath();
          ctx.arc(cx + p.cos * dist, cy + p.sin * dist, p.sizePx * (1 - 0.5 * t), 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (fx.kind === 'label') {
        const x = fx.nx * width;
        const y = fx.ny * height - CONFIG.effects.judgmentRisePx * t;

        ctx.globalAlpha = fade;
        ctx.fillStyle = fx.color;
        ctx.font = `700 ${CONFIG.juice.floatingText.fontSizePx}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(fx.text, x, y);
      }
    }

    ctx.restore();
  }

  function drawArcadeMeter(state, now, dtSeconds, topY) {
    if (state.maxHealth === null || state.health === null) {
      return;
    }

    if (displayedHealth === null) {
      displayedHealth = state.health;
    } else if (dtSeconds > 0) {
      displayedHealth +=
        (state.health - displayedHealth) * clamp(CONFIG.render.healthEasePerSecond * dtSeconds, 0, 1);
    }

    const ratio = clamp(displayedHealth / state.maxHealth, 0, 1);
    const barW = Math.min(CONFIG.render.healthBarMaxWidthPx, width * CONFIG.render.healthBarWidthRatio);
    const barH = CONFIG.render.healthBarHeightPx;
    const barX = (width - barW) / 2;
    const barY = topY + CONFIG.render.healthBarOffsetY;

    const arcadeHealthCfg = MODES.arcade.health;
    const lowRatio = arcadeHealthCfg ? arcadeHealthCfg.lowThreshold / arcadeHealthCfg.max : 0.3;

    let fillColor = CONFIG.colors.healthHigh;
    if (ratio <= lowRatio) {
      fillColor = CONFIG.colors.healthLow;
    } else if (ratio <= 0.55) {
      fillColor = CONFIG.colors.healthMid;
    }

    ctx.save();

    // Sfondo barra energia
    drawRoundedRect(ctx, barX, barY, barW, barH, barH / 2);
    ctx.fillStyle = CONFIG.colors.healthTrack;
    ctx.fill();

    // Riempimento energia con lieve pulsazione quando critica
    if (ratio > 0.005) {
      const fillW = Math.max(barH, barW * ratio);
      const lowPulse =
        ratio <= lowRatio ? 0.72 + 0.28 * Math.sin((now / 1000) * Math.PI * 5) : 1;

      drawRoundedRect(ctx, barX, barY, fillW, barH, barH / 2);
      ctx.globalAlpha = lowPulse;
      ctx.fillStyle = fillColor;
      ctx.fill();
    }

    // Indicatore onda discreto appena sotto la barra energia
    ctx.globalAlpha = 1;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    const isBreather = state.wavePhase === 'breather';
    ctx.fillStyle = isBreather ? CONFIG.colors.breatherAccent : CONFIG.colors.waveAccent;
    const waveText = isBreather ? `WAVE ${state.wave} · RESPIRO` : `WAVE ${state.wave}`;
    ctx.fillText(waveText, width / 2, barY + barH + 7);

    ctx.restore();
  }

  function drawHud(state, now, dtSeconds) {
    // Nel menu principale lo sfondo resta pulito senza numeri di gioco
    if (state.phase === 'menu') {
      return;
    }

    const topY = safeAreaTop + CONFIG.render.hudTopOffsetPx;
    const padX = CONFIG.render.hudHorizontalPaddingPx;

    ctx.save();

    // Score a sinistra
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = CONFIG.colors.hudSecondary;
    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText('SCORE', padX, topY);

    ctx.fillStyle = CONFIG.colors.hudPrimary;
    ctx.font = '700 28px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(String(state.score), padX, topY + 14);

    // Combo a destra
    ctx.textAlign = 'right';
    ctx.fillStyle = CONFIG.colors.hudSecondary;
    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText('COMBO', width - padX, topY);

    ctx.fillStyle = state.combo > 0 ? CONFIG.colors.hudComboAccent : CONFIG.colors.hudPrimary;
    ctx.font = '700 28px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(`${state.combo}x`, width - padX, topY + 14);

    ctx.restore();

    drawArcadeMeter(state, now, dtSeconds, topY);
  }

  function render(state, now, dtSeconds = 0) {
    // Riallinea sempre la matrice DPR per sicurezza
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const radius = getTargetRadius();
    const clampedDt = clamp(dtSeconds, 0, CONFIG.loop.maxDtSeconds);

    // Sfondo e glow restano fermi: solo il mondo di gioco trema
    drawBackground();
    drawComboGlow(state, now, clampedDt);
    drawDamageFlash(state, now);

    const shake = getShakeOffset(state, now);
    ctx.save();
    ctx.translate(shake.x, shake.y);

    drawComfortZoneGuide();

    if (state.phase !== 'menu') {
      drawDoubleLinks(state.targets);

      for (const target of state.targets) {
        drawTarget(target, now, radius);
      }

      drawEffects(state.effects, now, radius);
    }

    ctx.restore();

    drawHud(state, now, clampedDt);
  }

  return {
    resize,
    render,
    resetVisuals,
    getMetrics() {
      return {
        width,
        height,
        dpr,
        targetRadius: getTargetRadius(),
      };
    },
  };
}
