import { CONFIG } from '../config.js';

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * Stage Canvas 2D condiviso da tutte le modalità di gioco:
 * - gestisce devicePixelRatio (DPR), resize e safe-area-inset-top;
 * - disegna sfondo, glow di combo, pulse perimetrale e flash danno (stabili, senza shake);
 * - applica screen shake isolato al solo mondo di gioco delegando il disegno a `gameRenderer`;
 * - disegna gli effetti visivi condivisi (`effects`) e infine l'HUD (`hud`) sopra tutto.
 */
export function createStage(canvas, { effects, hud }) {
  // alpha: false evita al compositor mobile di fare alpha-blending full-screen a 120Hz
  const ctx = canvas.getContext('2d', { alpha: false }) || canvas.getContext('2d');

  let width = 1;
  let height = 1;
  let dpr = 1;
  let safeAreaTop = 0;

  // Cache offscreen dello sfondo statico: evita di ricreare un radialGradient full-screen ogni frame
  let bgCacheCanvas = null;
  let bgCacheValid = false;

  function renderBackgroundTo(targetCtx) {
    targetCtx.fillStyle = CONFIG.colors.background;
    targetCtx.fillRect(0, 0, width, height);

    // Leggero glow radiale centrato sulla comfort zone per dare profondità
    const glowY = height * ((CONFIG.comfortZone.top + CONFIG.comfortZone.bottom) / 2);
    const gradient = targetCtx.createRadialGradient(
      width * 0.5,
      glowY,
      10,
      width * 0.5,
      glowY,
      Math.max(width, height) * 0.65
    );
    gradient.addColorStop(0, CONFIG.colors.backgroundGlow);
    gradient.addColorStop(1, 'rgba(11, 14, 23, 0)');
    targetCtx.fillStyle = gradient;
    targetCtx.fillRect(0, 0, width, height);
  }

  function rebuildBackgroundCache() {
    bgCacheValid = false;
    if (typeof document === 'undefined') {
      return;
    }
    if (!bgCacheCanvas) {
      bgCacheCanvas = document.createElement('canvas');
    }
    const physW = Math.max(1, Math.round(width * dpr));
    const physH = Math.max(1, Math.round(height * dpr));
    bgCacheCanvas.width = physW;
    bgCacheCanvas.height = physH;
    const bgCtx = bgCacheCanvas.getContext('2d', { alpha: false }) || bgCacheCanvas.getContext('2d');
    if (!bgCtx) {
      return;
    }
    bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderBackgroundTo(bgCtx);
    bgCacheValid = true;
  }

  function resetVisuals() {
    effects.resetVisuals();
    hud.resetVisuals();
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
    rebuildBackgroundCache();
  }

  function getMetrics() {
    return {
      width,
      height,
      dpr,
      safeAreaTop,
    };
  }

  function drawBackground() {
    if (bgCacheValid && bgCacheCanvas) {
      ctx.drawImage(bgCacheCanvas, 0, 0, width, height);
      return;
    }
    renderBackgroundTo(ctx);
  }

  function render(state, now, dtSeconds = 0, gameRenderer = null) {
    // Riallinea sempre la matrice DPR per sicurezza
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const clampedDt = clamp(dtSeconds, 0, CONFIG.loop.maxDtSeconds);
    const visualNow = effects.getVisualNow(state, now);
    const effectNow = CONFIG.juice.hitstop?.freezeImpactEffects ? visualNow : now;
    const metrics = getMetrics();

    // Sfondo, glow e pulse perimetrale restano fermi: solo il mondo di gioco trema
    drawBackground();
    effects.drawComboGlow(ctx, width, height, state, now, clampedDt);
    effects.drawMilestoneBorderPulse(ctx, width, height, state, now);
    effects.drawDamageFlash(ctx, width, height, state, now);

    const shake = effects.getShakeOffset(state, now);
    ctx.save();
    ctx.translate(shake.x, shake.y);

    if (gameRenderer) {
      gameRenderer.renderWorld(ctx, metrics, state, visualNow, clampedDt);
    }

    if (state.phase !== 'menu' && Array.isArray(state.effects) && state.effects.length > 0) {
      const effectRadius = gameRenderer?.getEffectRadius
        ? gameRenderer.getEffectRadius(metrics)
        : clamp(width * CONFIG.target.radiusRatio, CONFIG.target.minRadiusPx, CONFIG.target.maxRadiusPx);
      const getEffectPalette = gameRenderer?.getEffectPalette || null;
      effects.drawEffects(
        ctx,
        width,
        height,
        state.effects,
        effectNow,
        effectRadius,
        getEffectPalette
      );
    }

    ctx.restore();

    hud.drawHud(ctx, width, safeAreaTop, state, now, clampedDt);
  }

  return {
    resize,
    render,
    resetVisuals,
    getMetrics,
  };
}
