import { CONFIG, MODES } from '../config.js';

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function hexToRgba(hex, alpha) {
  if (typeof hex !== 'string' || !hex.startsWith('#')) {
    return `rgba(248, 250, 252, ${alpha})`;
  }
  const clean = hex.slice(1);
  const full =
    clean.length === 3
      ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
      : clean;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) {
    return `rgba(248, 250, 252, ${alpha})`;
  }
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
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
 * Vive sempre sopra la comfort zone rispettando safe-area-inset-top e senza subire screen shake.
 */
export function createHud() {
  let displayedMeter = null; // interpolazione fluida della barra centrale

  function resetVisuals() {
    displayedMeter = null;
  }

  function resolveMeter(state, mode) {
    if (state.hud?.meter) {
      return state.hud.meter;
    }
    if (state.maxHealth !== null && state.maxHealth !== undefined && state.health !== null && state.health !== undefined) {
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

  function drawModeAndMeter(ctx, width, state, now, dtSeconds, topY) {
    const mode = MODES[state.modeId] || MODES.zen;
    const modeLabel = (mode.label || state.modeId || '').toUpperCase();
    const meter = resolveMeter(state, mode);
    const hasMeter = meter !== null && meter.max > 0;

    const barW = Math.min(CONFIG.render.healthBarMaxWidthPx, width * CONFIG.render.healthBarWidthRatio);
    const barH = CONFIG.render.healthBarHeightPx;
    const barX = (width - barW) / 2;
    const barY = topY + CONFIG.render.healthBarOffsetY;
    const barR = barH / 2;

    ctx.save();

    if (hasMeter) {
      if (displayedMeter === null) {
        displayedMeter = meter.value;
      } else if (dtSeconds > 0) {
        displayedMeter +=
          (meter.value - displayedMeter) * clamp(CONFIG.render.healthEasePerSecond * dtSeconds, 0, 1);
      }

      const ratio = clamp(displayedMeter / meter.max, 0, 1);
      const lowRatio = meter.lowRatio ?? 0.3;
      const isLowCritical = Boolean(meter.pulseWhenLow && lowRatio > 0 && ratio <= lowRatio);
      const isNearFull = Boolean(!meter.pulseWhenLow && ratio >= 0.85);
      const pulseWave = 0.5 + 0.5 * Math.sin((now / 1000) * Math.PI * 5);

      let fillColor = meter.color;
      if (!fillColor) {
        fillColor = CONFIG.colors.healthHigh;
        if (ratio <= lowRatio) {
          fillColor = CONFIG.colors.healthLow;
        } else if (ratio <= 0.55) {
          fillColor = CONFIG.colors.healthMid;
        }
      }

      // 1. Alone perimetrale leggero (zero shadowBlur: resta a costo trascurabile anche a 120Hz)
      if (isLowCritical || isNearFull) {
        const haloAlpha = isLowCritical ? 0.14 + 0.2 * pulseWave : 0.16;
        drawRoundedRect(ctx, barX - 1.5, barY - 1.5, barW + 3, barH + 3, barR + 1.5);
        ctx.strokeStyle = hexToRgba(fillColor, haloAlpha);
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }

      // 2. Track incassato dark-slate coerente con le superfici matte della UI
      drawRoundedRect(ctx, barX, barY, barW, barH, barR);
      ctx.fillStyle = CONFIG.colors.healthTrack;
      ctx.fill();

      // 3. Interno clippato nel track: ombra superiore, tacche di scala e riempimento neon
      ctx.save();
      drawRoundedRect(ctx, barX, barY, barW, barH, barR);
      ctx.clip();

      // Sottile scanalatura superiore per dare profondità tattile al track
      ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
      ctx.fillRect(barX, barY, barW, 2.2);

      // Riempimento neon incassato con padding interno 1.5px
      const pad = 1.5;
      const innerX = barX + pad;
      const innerY = barY + pad;
      const innerMaxW = Math.max(2, barW - pad * 2);
      const innerH = Math.max(3, barH - pad * 2);
      const innerR = innerH / 2;
      const fillW = ratio > 0.005 ? Math.max(innerH, innerMaxW * ratio) : 0;

      if (fillW > 0) {
        const fillAlpha = isLowCritical ? 0.74 + 0.26 * pulseWave : 1;

        ctx.save();
        drawRoundedRect(ctx, innerX, innerY, fillW, innerH, innerR);
        ctx.clip();

        ctx.globalAlpha = fillAlpha;
        ctx.fillStyle = fillColor;
        ctx.fillRect(innerX, innerY, fillW, innerH);

        // Riflesso superiore pulito (stile sheen minimal-neon)
        ctx.fillStyle = 'rgba(255, 255, 255, 0.32)';
        ctx.fillRect(innerX, innerY, fillW, Math.max(1.5, innerH * 0.38));

        // Punta luminosa sul fronte di riempimento per leggibilità immediata in visione periferica
        if (ratio > 0.04 && ratio < 0.985) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.68)';
          ctx.fillRect(innerX + fillW - 2.2, innerY, 2.2, innerH);
        }
        ctx.restore();
      }

      // Tacche geometriche discrete ai quarti (25% / 50% / 75%)
      ctx.lineWidth = 1;
      for (const mark of [0.25, 0.5, 0.75]) {
        const mx = Math.round(innerX + innerMaxW * mark) + 0.5;
        const isFilled = fillW > innerMaxW * mark;
        ctx.strokeStyle = isFilled ? 'rgba(11, 14, 23, 0.28)' : 'rgba(248, 250, 252, 0.11)';
        ctx.beginPath();
        ctx.moveTo(mx, innerY);
        ctx.lineTo(mx, innerY + innerH);
        ctx.stroke();
      }

      // Tacca discreta della soglia critica sulle barre HP (Arcade / Hardcore)
      if (meter.pulseWhenLow && lowRatio > 0.05 && lowRatio < 0.95) {
        const lx = Math.round(innerX + innerMaxW * lowRatio) + 0.5;
        ctx.strokeStyle = hexToRgba(CONFIG.colors.healthLow, isLowCritical ? 0.7 : 0.42);
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(lx, barY + 1);
        ctx.lineTo(lx, barY + barH - 1);
        ctx.stroke();
      }

      ctx.restore();

      // 4. Bordo sottile 1.25px (reattivo su stato critico o barra quasi carica)
      drawRoundedRect(ctx, barX, barY, barW, barH, barR);
      ctx.lineWidth = 1.25;
      if (isLowCritical) {
        ctx.strokeStyle = hexToRgba(fillColor, 0.5 + 0.35 * pulseWave);
      } else if (isNearFull) {
        ctx.strokeStyle = hexToRgba(fillColor, 0.52);
      } else if (ratio > 0.005) {
        ctx.strokeStyle = hexToRgba(fillColor, 0.3);
      } else {
        ctx.strokeStyle = CONFIG.colors.healthTrackBorder || 'rgba(248, 250, 252, 0.16)';
      }
      ctx.stroke();
    }

    // Badge modalità discreto sopra l'area di gioco
    ctx.globalAlpha = 1;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = '700 10.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

    const badgeY = hasMeter ? barY + barH + 6 : barY + 2;

    if (state.hud?.badgeText) {
      ctx.fillStyle = state.hud.badgeColor || CONFIG.colors.waveAccent;
      if (state.hud.badgePulse) {
        ctx.globalAlpha = 0.8 + 0.2 * Math.sin((now / 1000) * Math.PI * 3);
      }
      ctx.fillText(state.hud.badgeText, width / 2, badgeY);
    } else if (mode.waves?.enabled) {
      const isBreather = state.wavePhase === 'breather';
      ctx.fillStyle = isBreather ? CONFIG.colors.breatherAccent : CONFIG.colors.waveAccent;
      const text = isBreather
        ? `${modeLabel} · WAVE ${state.wave} · RESPIRO`
        : `${modeLabel} · WAVE ${state.wave}`;
      ctx.fillText(text, width / 2, badgeY);
    } else if (mode.scaling?.enabled) {
      const isAtCap = Boolean(state.isAtCap || state.wavePhase === 'max');
      const pct = Math.min(99, Math.round(clamp(state.rampProgress || 0, 0, 1) * 100));
      ctx.fillStyle = isAtCap
        ? CONFIG.colors.hardcoreMaxAccent || CONFIG.colors.hudComboAccent
        : CONFIG.colors.hardcoreAccent || CONFIG.colors.healthLow;
      if (isAtCap) {
        ctx.globalAlpha = 0.8 + 0.2 * Math.sin((now / 1000) * Math.PI * 3);
      }
      const text = isAtCap ? `${modeLabel} · MAX` : `${modeLabel} · ${pct}%`;
      ctx.fillText(text, width / 2, badgeY);
    } else {
      ctx.fillStyle = CONFIG.colors.waveAccent;
      ctx.fillText(modeLabel, width / 2, badgeY);
    }

    ctx.restore();
  }

  function drawHud(ctx, width, safeAreaTop, state, now, dtSeconds) {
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
    ctx.fillText(state.hud?.leftLabel || 'SCORE', padX, topY);

    ctx.fillStyle = CONFIG.colors.hudPrimary;
    ctx.font = '700 28px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(String(state.score ?? 0), padX, topY + 14);

    // Metrica a destra (di default Combo con bump elastico sulle milestone)
    let rightScale = 1;
    const ms = state.milestone;
    const mCfg = CONFIG.juice.milestones;
    if (ms && mCfg && mCfg.enabled) {
      const age = now - ms.startedAt;
      if (age >= 0 && age < ms.bumpDurationMs) {
        const intensity = mCfg.modeIntensity?.[ms.modeId] ?? 1;
        const t = age / ms.bumpDurationMs;
        // Impulso elastico morbido che sale subito e rientra a 1.0
        const bumpEnv = Math.sin(t * Math.PI) * (1 - t * 0.35);
        rightScale = 1 + mCfg.comboBumpScale * intensity * bumpEnv;
      }
    }

    const rightLabel = state.hud?.rightLabel || 'COMBO';
    const rightValue =
      state.hud?.rightValue !== undefined ? String(state.hud.rightValue) : `${state.combo ?? 0}x`;
    const rightColor =
      state.hud?.rightColor ||
      ((state.hud?.rightAccent ?? (state.combo > 0))
        ? CONFIG.colors.hudComboAccent
        : CONFIG.colors.hudPrimary);

    ctx.textAlign = 'right';
    ctx.fillStyle = CONFIG.colors.hudSecondary;
    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(rightLabel, width - padX, topY);

    ctx.save();
    ctx.translate(width - padX, topY + 28);
    if (rightScale !== 1) {
      ctx.scale(rightScale, rightScale);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = rightColor;
    ctx.font = '700 28px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(rightValue, 0, 0);
    ctx.restore();

    ctx.restore();

    drawModeAndMeter(ctx, width, state, now, dtSeconds, topY);
  }

  return {
    drawHud,
    resetVisuals,
  };
}
