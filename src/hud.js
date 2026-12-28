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
 * HUD su Canvas 2D: Score, Combo (con bump sulle milestone), barra energia Arcade e badge Wave.
 * Vive sempre sopra la comfort zone rispettando safe-area-inset-top e senza subire screen shake.
 */
export function createHud() {
  let displayedHealth = null; // interpolazione fluida della barra energia Arcade

  function resetVisuals() {
    displayedHealth = null;
  }

  function drawArcadeMeter(ctx, width, state, now, dtSeconds, topY) {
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
    ctx.fillText('SCORE', padX, topY);

    ctx.fillStyle = CONFIG.colors.hudPrimary;
    ctx.font = '700 28px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(String(state.score), padX, topY + 14);

    // Combo a destra (con lieve bump di scala al raggiungimento di una milestone)
    let comboScale = 1;
    const ms = state.milestone;
    const mCfg = CONFIG.juice.milestones;
    if (ms && mCfg && mCfg.enabled) {
      const age = now - ms.startedAt;
      if (age >= 0 && age < ms.bumpDurationMs) {
        const intensity = mCfg.modeIntensity?.[ms.modeId] ?? 1;
        const t = age / ms.bumpDurationMs;
        // Impulso elastico morbido che sale subito e rientra a 1.0
        const bumpEnv = Math.sin(t * Math.PI) * (1 - t * 0.35);
        comboScale = 1 + mCfg.comboBumpScale * intensity * bumpEnv;
      }
    }

    ctx.textAlign = 'right';
    ctx.fillStyle = CONFIG.colors.hudSecondary;
    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText('COMBO', width - padX, topY);

    ctx.save();
    ctx.translate(width - padX, topY + 28);
    if (comboScale !== 1) {
      ctx.scale(comboScale, comboScale);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = state.combo > 0 ? CONFIG.colors.hudComboAccent : CONFIG.colors.hudPrimary;
    ctx.font = '700 28px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(`${state.combo}x`, 0, 0);
    ctx.restore();

    ctx.restore();

    drawArcadeMeter(ctx, width, state, now, dtSeconds, topY);
  }

  return {
    drawHud,
    resetVisuals,
  };
}
