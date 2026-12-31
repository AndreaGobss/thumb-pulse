import { CONFIG, MODES } from '../config.js';

const FONT_LABEL = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const FONT_VALUE = '700 28px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const FONT_BADGE = '700 10.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

const rgbCache = new Map();

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function hexToRgba(hex, alpha) {
  let rgb = rgbCache.get(hex);
  if (!rgb) {
    if (typeof hex !== 'string' || !hex.startsWith('#')) {
      rgb = '248, 250, 252';
    } else {
      const clean = hex.slice(1);
      const full =
        clean.length === 3
          ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
          : clean;
      const n = parseInt(full, 16);
      rgb = Number.isNaN(n)
        ? '248, 250, 252'
        : `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
    }
    rgbCache.set(hex, rgb);
  }
  return `rgba(${rgb}, ${alpha})`;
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
 * HUD su Canvas 2D: Score a sinistra, metrica principale a destra (Combo con bump milestone
 * o override `state.hud.rightLabel/rightValue`), barra centrale (energia Classic o meter generico)
 * e badge discreto della modalità attiva.
 *
 * Ottimizzazione termica:
 * - Zero `ctx.clip()` arrotondati (evita stencil/AA clip mask per-frame su GPU mobile).
 * - Offscreen cache della fascia HUD: ridisegna testi e barra SOLO quando un valore cambia
 *   (o durante brevi transizioni di easing/pulsazione), riducendo ~95% dei frame a 1 solo `drawImage`.
 */
export function createHud() {
  let displayedMeter = null; // interpolazione fluida della barra centrale

  // Cache offscreen della sola fascia superiore HUD
  let cacheCanvas = null;
  let cacheCtx = null;
  let cacheKey = '';
  let cacheWidth = 0;
  let cacheHeight = 0;
  let cacheDpr = 1;

  function resetVisuals() {
    displayedMeter = null;
    cacheKey = '';
  }

  function resolveMeter(state, mode) {
    if (state.hud?.meter) {
      return state.hud.meter;
    }
    if (
      state.maxHealth !== null &&
      state.maxHealth !== undefined &&
      state.health !== null &&
      state.health !== undefined
    ) {
      const healthCfg = mode.health;
      const lowRatio = healthCfg ? healthCfg.lowThreshold / healthCfg.max : 0.3;
      return {
        value: state.health,
        max: state.maxHealth,
        lowRatio,
        pulseWhenLow: true,
        color: null, // usa la scala semaforo healthHigh / healthMid / healthLow
      };
    }
    return null;
  }

  function ensureCacheSurface(cssW, cssH, dpr) {
    if (typeof document === 'undefined') {
      return null;
    }
    const physW = Math.max(1, Math.ceil(cssW * dpr));
    const physH = Math.max(1, Math.ceil(cssH * dpr));
    if (!cacheCanvas) {
      cacheCanvas = document.createElement('canvas');
    }
    if (cacheCanvas.width !== physW || cacheCanvas.height !== physH || !cacheCtx) {
      cacheCanvas.width = physW;
      cacheCanvas.height = physH;
      cacheCtx = cacheCanvas.getContext('2d');
      cacheKey = '';
    }
    cacheWidth = cssW;
    cacheHeight = cssH;
    cacheDpr = dpr;
    return cacheCtx;
  }

  function drawHudContent(
    ctx,
    width,
    topY,
    {
      leftLabel,
      scoreText,
      rightLabel,
      rightValue,
      rightColor,
      rightScale,
      hasMeter,
      meterRatio,
      meterFillColor,
      lowRatio,
      pulseWhenLow,
      isLowCritical,
      isNearFull,
      pulseWave,
      badgeText,
      badgeColor,
      badgeAlpha,
    }
  ) {
    const padX = CONFIG.render.hudHorizontalPaddingPx;

    // 1. Score a sinistra
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = CONFIG.colors.hudSecondary;
    ctx.font = FONT_LABEL;
    ctx.fillText(leftLabel, padX, topY);

    ctx.fillStyle = CONFIG.colors.hudPrimary;
    ctx.font = FONT_VALUE;
    ctx.fillText(scoreText, padX, topY + 14);

    // 2. Metrica a destra (Combo o Mosse/Rimasti)
    ctx.textAlign = 'right';
    ctx.fillStyle = CONFIG.colors.hudSecondary;
    ctx.font = FONT_LABEL;
    ctx.fillText(rightLabel, width - padX, topY);

    if (rightScale !== 1) {
      ctx.save();
      ctx.translate(width - padX, topY + 28);
      ctx.scale(rightScale, rightScale);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = rightColor;
      ctx.font = FONT_VALUE;
      ctx.fillText(rightValue, 0, 0);
      ctx.restore();
    } else {
      ctx.textBaseline = 'middle';
      ctx.fillStyle = rightColor;
      ctx.font = FONT_VALUE;
      ctx.fillText(rightValue, width - padX, topY + 28);
    }

    // 3. Barra centrale (zero ctx.clip() arrotondati)
    const barW = Math.min(CONFIG.render.healthBarMaxWidthPx, width * CONFIG.render.healthBarWidthRatio);
    const barH = CONFIG.render.healthBarHeightPx;
    const barX = (width - barW) / 2;
    const barY = topY + CONFIG.render.healthBarOffsetY;
    const barR = barH / 2;

    if (hasMeter) {
      // Alone perimetrale leggero (zero shadowBlur)
      if (isLowCritical || isNearFull) {
        const haloAlpha = isLowCritical ? 0.14 + 0.2 * pulseWave : 0.16;
        drawRoundedRect(ctx, barX - 1.5, barY - 1.5, barW + 3, barH + 3, barR + 1.5);
        ctx.strokeStyle = hexToRgba(meterFillColor, haloAlpha);
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }

      // Track incassato dark-slate
      drawRoundedRect(ctx, barX, barY, barW, barH, barR);
      ctx.fillStyle = CONFIG.colors.healthTrack;
      ctx.fill();

      // Sottile scanalatura superiore senza clip (allineata dentro gli archi del track)
      const grooveInset = barR * 0.55;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
      ctx.fillRect(barX + grooveInset, barY + 0.5, Math.max(0, barW - grooveInset * 2), 2);

      // Riempimento neon incassato con padding interno 1.5px (disegnato diretto senza clip)
      const pad = 1.5;
      const innerX = barX + pad;
      const innerY = barY + pad;
      const innerMaxW = Math.max(2, barW - pad * 2);
      const innerH = Math.max(3, barH - pad * 2);
      const innerR = innerH / 2;
      const fillW = meterRatio > 0.005 ? Math.max(innerH, innerMaxW * meterRatio) : 0;

      if (fillW > 0) {
        const fillAlpha = isLowCritical ? 0.74 + 0.26 * pulseWave : 1;
        ctx.globalAlpha = fillAlpha;

        drawRoundedRect(ctx, innerX, innerY, fillW, innerH, innerR);
        ctx.fillStyle = meterFillColor;
        ctx.fill();

        // Riflesso superiore pulito (pillola sottile interna, zero clip)
        const sheenH = Math.max(1.5, innerH * 0.36);
        const sheenPadX = Math.min(innerR * 0.4, fillW * 0.2);
        const sheenW = Math.max(2, fillW - sheenPadX * 2);
        drawRoundedRect(ctx, innerX + sheenPadX, innerY + 0.4, sheenW, sheenH, sheenH / 2);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.32)';
        ctx.fill();

        // Punta luminosa sul fronte di riempimento
        if (meterRatio > 0.04 && meterRatio < 0.985) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.68)';
          ctx.fillRect(innerX + fillW - 2.6, innerY + 1, 1.8, Math.max(1, innerH - 2));
        }

        ctx.globalAlpha = 1;
      }

      // Tacche geometriche discrete ai quarti (25% / 50% / 75%)
      ctx.lineWidth = 1;
      const marks = [0.25, 0.5, 0.75];
      for (let i = 0; i < marks.length; i += 1) {
        const mark = marks[i];
        const mx = Math.round(innerX + innerMaxW * mark) + 0.5;
        const isFilled = fillW > innerMaxW * mark;
        ctx.strokeStyle = isFilled ? 'rgba(11, 14, 23, 0.28)' : 'rgba(248, 250, 252, 0.11)';
        ctx.beginPath();
        ctx.moveTo(mx, innerY);
        ctx.lineTo(mx, innerY + innerH);
        ctx.stroke();
      }

      // Tacca discreta della soglia critica sulle barre HP (Arcade / Hardcore)
      if (pulseWhenLow && lowRatio > 0.05 && lowRatio < 0.95) {
        const lx = Math.round(innerX + innerMaxW * lowRatio) + 0.5;
        ctx.strokeStyle = hexToRgba(CONFIG.colors.healthLow, isLowCritical ? 0.7 : 0.42);
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(lx, barY + 1);
        ctx.lineTo(lx, barY + barH - 1);
        ctx.stroke();
      }

      // Bordo sottile 1.25px
      drawRoundedRect(ctx, barX, barY, barW, barH, barR);
      ctx.lineWidth = 1.25;
      if (isLowCritical) {
        ctx.strokeStyle = hexToRgba(meterFillColor, 0.5 + 0.35 * pulseWave);
      } else if (isNearFull) {
        ctx.strokeStyle = hexToRgba(meterFillColor, 0.52);
      } else if (meterRatio > 0.005) {
        ctx.strokeStyle = hexToRgba(meterFillColor, 0.3);
      } else {
        ctx.strokeStyle = CONFIG.colors.healthTrackBorder || 'rgba(248, 250, 252, 0.16)';
      }
      ctx.stroke();
    }

    // 4. Badge modalità discreto sopra l'area di gioco
    const badgeY = hasMeter ? barY + barH + 6 : barY + 2;
    ctx.globalAlpha = badgeAlpha;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = FONT_BADGE;
    ctx.fillStyle = badgeColor;
    ctx.fillText(badgeText, width / 2, badgeY);
    ctx.globalAlpha = 1;
  }

  function drawHud(ctx, width, safeAreaTop, state, now, dtSeconds, dpr = 1) {
    // Nel menu principale lo sfondo resta pulito senza numeri di gioco
    if (state.phase === 'menu') {
      return;
    }

    const topY = safeAreaTop + CONFIG.render.hudTopOffsetPx;
    const mode = MODES[state.modeId] || MODES.zen;
    const modeLabel = (mode.label || state.modeId || '').toUpperCase();
    const meter = resolveMeter(state, mode);
    const hasMeter = meter !== null && meter.max > 0;

    // Interpolazione barra con snap di convergenza per consentire cache-hit immediato a barra ferma
    let meterRatio = 0;
    let meterFillColor = CONFIG.colors.healthHigh;
    let lowRatio = 0.3;
    let pulseWhenLow = false;
    let isLowCritical = false;
    let isNearFull = false;
    let pulseWave = 0;

    if (hasMeter) {
      if (displayedMeter === null) {
        displayedMeter = meter.value;
      } else if (dtSeconds > 0 && displayedMeter !== meter.value) {
        const diff = meter.value - displayedMeter;
        if (Math.abs(diff) <= meter.max * 0.0015) {
          displayedMeter = meter.value;
        } else {
          displayedMeter += diff * clamp(CONFIG.render.healthEasePerSecond * dtSeconds, 0, 1);
        }
      }

      meterRatio = clamp(displayedMeter / meter.max, 0, 1);
      lowRatio = meter.lowRatio ?? 0.3;
      pulseWhenLow = Boolean(meter.pulseWhenLow);
      isLowCritical = Boolean(pulseWhenLow && lowRatio > 0 && meterRatio <= lowRatio);
      isNearFull = Boolean(!pulseWhenLow && meterRatio >= 0.85);
      if (isLowCritical) {
        pulseWave = 0.5 + 0.5 * Math.sin((now / 1000) * Math.PI * 5);
      }

      meterFillColor = meter.color;
      if (!meterFillColor) {
        meterFillColor = CONFIG.colors.healthHigh;
        if (meterRatio <= lowRatio) {
          meterFillColor = CONFIG.colors.healthLow;
        } else if (meterRatio <= 0.55) {
          meterFillColor = CONFIG.colors.healthMid;
        }
      }
    }

    // Bump elastico metrica destra sulle milestone
    let rightScale = 1;
    const ms = state.milestone;
    const mCfg = CONFIG.juice.milestones;
    if (ms && mCfg && mCfg.enabled && ms.bumpDurationMs > 0) {
      const age = now - ms.startedAt;
      if (age >= 0 && age < ms.bumpDurationMs) {
        const intensity = mCfg.modeIntensity?.[ms.modeId] ?? 1;
        const t = age / ms.bumpDurationMs;
        const bumpEnv = Math.sin(t * Math.PI) * (1 - t * 0.35);
        rightScale = 1 + mCfg.comboBumpScale * intensity * bumpEnv;
      }
    }

    const leftLabel = state.hud?.leftLabel || 'SCORE';
    const scoreText = String(state.score ?? 0);
    const rightLabel = state.hud?.rightLabel || 'COMBO';
    const rightValue =
      state.hud?.rightValue !== undefined ? String(state.hud.rightValue) : `${state.combo ?? 0}x`;
    const rightColor =
      state.hud?.rightColor ||
      ((state.hud?.rightAccent ?? state.combo > 0)
        ? CONFIG.colors.hudComboAccent
        : CONFIG.colors.hudPrimary);

    // Testo, colore e opacità del badge
    let badgeText = modeLabel;
    let badgeColor = CONFIG.colors.waveAccent;
    let badgeAlpha = 1;

    if (state.hud?.badgeText) {
      badgeText = state.hud.badgeText;
      badgeColor = state.hud.badgeColor || CONFIG.colors.waveAccent;
      if (state.hud.badgePulse) {
        badgeAlpha = 0.8 + 0.2 * Math.sin((now / 1000) * Math.PI * 3);
      }
    } else if (mode.waves?.enabled) {
      const isBreather = state.wavePhase === 'breather';
      badgeColor = isBreather ? CONFIG.colors.breatherAccent : CONFIG.colors.waveAccent;
      badgeText = isBreather
        ? `${modeLabel} · WAVE ${state.wave} · RESPIRO`
        : `${modeLabel} · WAVE ${state.wave}`;
    } else if (mode.scaling?.enabled) {
      const isAtCap = Boolean(state.isAtCap || state.wavePhase === 'max');
      const pct = Math.min(99, Math.round(clamp(state.rampProgress || 0, 0, 1) * 100));
      badgeColor = isAtCap
        ? CONFIG.colors.hardcoreMaxAccent || CONFIG.colors.hudComboAccent
        : CONFIG.colors.hardcoreAccent || CONFIG.colors.healthLow;
      if (isAtCap) {
        badgeAlpha = 0.8 + 0.2 * Math.sin((now / 1000) * Math.PI * 3);
      }
      badgeText = isAtCap ? `${modeLabel} · MAX` : `${modeLabel} · ${pct}%`;
    }

    const barH = CONFIG.render.healthBarHeightPx;
    const stripOriginY = Math.max(0, Math.floor(topY - 8));
    const localTopY = topY - stripOriginY;
    const stripHeight = Math.ceil(localTopY + CONFIG.render.healthBarOffsetY + barH + 28);

    // Chiave di cache quantizzata al mezzo pixel sulla barra per evitare ridisegni superflui
    const ratioBucket = hasMeter ? Math.round(meterRatio * 512) : -1;
    const pulseBucket = isLowCritical ? Math.round(pulseWave * 30) : 0;
    const scaleBucket = rightScale !== 1 ? Math.round(rightScale * 200) : 200;
    const badgeAlphaBucket = badgeAlpha < 0.999 ? Math.round(badgeAlpha * 40) : 40;
    const nextKey = `${width}|${stripHeight}|${dpr}|${leftLabel}|${scoreText}|${rightLabel}|${rightValue}|${rightColor}|${scaleBucket}|${hasMeter ? 1 : 0}|${ratioBucket}|${meterFillColor}|${isLowCritical ? 1 : 0}|${isNearFull ? 1 : 0}|${pulseBucket}|${badgeText}|${badgeColor}|${badgeAlphaBucket}`;

    const offCtx = ensureCacheSurface(width, stripHeight, dpr);
    if (offCtx && cacheCanvas) {
      if (nextKey !== cacheKey) {
        cacheKey = nextKey;
        offCtx.setTransform(cacheDpr, 0, 0, cacheDpr, 0, 0);
        offCtx.clearRect(0, 0, cacheWidth, cacheHeight);
        drawHudContent(offCtx, width, localTopY, {
          leftLabel,
          scoreText,
          rightLabel,
          rightValue,
          rightColor,
          rightScale,
          hasMeter,
          meterRatio,
          meterFillColor,
          lowRatio,
          pulseWhenLow,
          isLowCritical,
          isNearFull,
          pulseWave,
          badgeText,
          badgeColor,
          badgeAlpha,
        });
      }
      ctx.drawImage(cacheCanvas, 0, stripOriginY, cacheWidth, cacheHeight);
      return;
    }

    // Fallback diretto (es. ambiente headless senza document)
    ctx.save();
    drawHudContent(ctx, width, topY, {
      leftLabel,
      scoreText,
      rightLabel,
      rightValue,
      rightColor,
      rightScale,
      hasMeter,
      meterRatio,
      meterFillColor,
      lowRatio,
      pulseWhenLow,
      isLowCritical,
      isNearFull,
      pulseWave,
      badgeText,
      badgeColor,
      badgeAlpha,
    });
    ctx.restore();
  }

  return {
    drawHud,
    resetVisuals,
  };
}
