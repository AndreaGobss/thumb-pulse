import { CONFIG, MODES } from '../config.js';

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

      let fillColor = meter.color;
      if (!fillColor) {
        fillColor = CONFIG.colors.healthHigh;
        if (ratio <= lowRatio) {
          fillColor = CONFIG.colors.healthLow;
        } else if (ratio <= 0.55) {
          fillColor = CONFIG.colors.healthMid;
        }
      }

      // Sfondo barra
      drawRoundedRect(ctx, barX, barY, barW, barH, barH / 2);
      ctx.fillStyle = CONFIG.colors.healthTrack;
      ctx.fill();

      // Riempimento con eventuale pulsazione critica
      if (ratio > 0.005) {
        const fillW = Math.max(barH, barW * ratio);
        const lowPulse =
          meter.pulseWhenLow && ratio <= lowRatio
            ? 0.72 + 0.28 * Math.sin((now / 1000) * Math.PI * 5)
            : 1;

        drawRoundedRect(ctx, barX, barY, fillW, barH, barH / 2);
        ctx.globalAlpha = lowPulse;
        ctx.fillStyle = fillColor;
        ctx.fill();
      }
    }

    // Badge modalità discreto sopra l'area di gioco
    ctx.globalAlpha = 1;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

    const badgeY = hasMeter ? barY + barH + 7 : barY + 2;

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
