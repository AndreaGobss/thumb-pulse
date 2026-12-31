import { CONFIG } from '../../config.js';

const rgbCache = new Map();

function hexToRgb(hex) {
  let cached = rgbCache.get(hex);
  if (cached) return cached;
  const clean = String(hex || '#ffffff').replace('#', '');
  const n = parseInt(clean, 16);
  cached = Number.isNaN(n)
    ? { r: 255, g: 255, b: 255 }
    : { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  rgbCache.set(hex, cached);
  return cached;
}

function rgba(hex, alpha) {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function traceRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function traceRoundedPolygon(ctx, sides, radius, rotationRad = -Math.PI / 2, cornerRatio = 0.18) {
  const pts = [];
  for (let i = 0; i < sides; i += 1) {
    const a = rotationRad + (i * Math.PI * 2) / sides;
    pts.push({ x: Math.cos(a) * radius, y: Math.sin(a) * radius });
  }

  ctx.beginPath();
  for (let i = 0; i < sides; i += 1) {
    const prev = pts[(i - 1 + sides) % sides];
    const curr = pts[i];
    const next = pts[(i + 1) % sides];
    const p1x = curr.x + (prev.x - curr.x) * cornerRatio;
    const p1y = curr.y + (prev.y - curr.y) * cornerRatio;
    const p2x = curr.x + (next.x - curr.x) * cornerRatio;
    const p2y = curr.y + (next.y - curr.y) * cornerRatio;

    if (i === 0) ctx.moveTo(p1x, p1y);
    else ctx.lineTo(p1x, p1y);
    ctx.quadraticCurveTo(curr.x, curr.y, p2x, p2y);
  }
  ctx.closePath();
}

function traceStar(ctx, radius, points = 5, innerRatio = 0.54) {
  ctx.beginPath();
  const total = points * 2;
  for (let i = 0; i < total; i += 1) {
    const r = i % 2 === 0 ? radius : radius * innerRatio;
    const a = -Math.PI / 2 + (i * Math.PI) / points;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function traceNodeShape(ctx, shape, radius) {
  if (shape === 'diamond') {
    traceRoundedPolygon(ctx, 4, radius * 1.12, -Math.PI / 2, 0.2);
  } else if (shape === 'hexagon') {
    traceRoundedPolygon(ctx, 6, radius * 1.06, -Math.PI / 2, 0.16);
  } else if (shape === 'square') {
    const side = radius * 1.64;
    traceRoundedRect(ctx, -side / 2, -side / 2, side, side, radius * 0.44);
  } else if (shape === 'triangle') {
    ctx.save();
    ctx.translate(0, radius * 0.12);
    traceRoundedPolygon(ctx, 3, radius * 1.16, -Math.PI / 2, 0.22);
    ctx.restore();
  } else if (shape === 'star') {
    traceStar(ctx, radius * 1.12, 5, 0.54);
  } else {
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
  }
}

/**
 * World renderer di LinkClear:
 * disegna il frame dark-glass della griglia, i nodi normali (forma + colore),
 * i 3 nodi speciali (`nova`, `prism`, `beam`), i raggi laser live/allo sparo,
 * la scia di selezione (multicolore attraverso Prism) e il preview di Loop/esplosioni.
 */
export function createLinkRenderer(getConfig) {
  // Cache offscreen per frame statico della griglia, layer nodi fermi e sprite dei nodi
  let boardCache = { key: '', canvas: null };
  let staticNodesCache = { key: '', canvas: null, ctx: null };
  let spriteBucketKey = '';
  const spriteCache = new Map();
  // Buffer riusati per ridurre le allocazioni per-frame (zero GC churn)
  const selectedIdsScratch = new Set();
  const chainPtsScratch = [];
  const dynamicNodesScratch = [];
  const transformOut = { scaleX: 1, scaleY: 1 };

  function createOffscreenCanvas(physW, physH) {
    if (typeof document === 'undefined') return null;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(physW));
    c.height = Math.max(1, Math.ceil(physH));
    return c;
  }

  function ensureSpriteBucket(layout, dpr, cfg) {
    const key = `${layout.nodeRadius.toFixed(2)}|${dpr}|${cfg.juice.loopGlow}|${cfg.juice.novaColor}|${cfg.juice.novaCore}|${cfg.juice.beamColor}|${cfg.juice.beamCore}|${cfg.juice.prismColor}|${cfg.juice.sparkColor}|${cfg.juice.sparkCore}`;
    if (key !== spriteBucketKey) {
      spriteBucketKey = key;
      spriteCache.clear();
    }
  }

  function getNormalNodeSprite(typeIndex, variant, r, dpr, cfg) {
    const key = `n|${typeIndex}|${variant}`;
    const cached = spriteCache.get(key);
    if (cached) return cached;

    const spec = getTypeSpec(typeIndex);
    const st = CONFIG.target.style || {};
    const isSelected = variant === 'selected';
    const isLoopTarget = variant === 'loop';
    const isBlastTarget = variant === 'blast';
    const highlight = variant !== 'idle';
    const color = isLoopTarget
      ? cfg.juice.loopGlow
      : isBlastTarget
        ? cfg.juice.novaCore
        : spec.stroke;
    const glowBlur = highlight
      ? Math.max(14, (st.glowBlurPx ?? 18) * 0.85)
      : Math.min(11, (st.glowBlurPx ?? 14) * 0.52);

    // Bounding-box aderente al raggio effettivo di forma + glow visibile (taglia ~45% di pixel trasparenti)
    const shapeExtra =
      spec.shape === 'star' || spec.shape === 'triangle' || spec.shape === 'diamond'
        ? r * 0.18
        : r * 0.08;
    const glowMargin = highlight ? glowBlur * 1.35 + 4 : glowBlur * 1.15 + 3;
    const pad = Math.ceil(glowMargin + shapeExtra);
    const halfCss = Math.ceil(r + pad);
    const sizeCss = halfCss * 2;
    const off = createOffscreenCanvas(sizeCss * dpr, sizeCss * dpr);
    if (!off) return null;

    const sctx = off.getContext('2d');
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    sctx.translate(halfCss, halfCss);

    if (glowBlur > 0) {
      sctx.save();
      sctx.shadowColor = rgba(color, highlight ? 0.72 : 0.34);
      sctx.shadowBlur = glowBlur;
      traceNodeShape(sctx, spec.shape, r);
      sctx.strokeStyle = rgba(color, highlight ? 0.92 : 0.55);
      sctx.lineWidth = highlight ? 2.6 : 2.1;
      sctx.stroke();
      sctx.restore();
    }

    const fillAlpha = highlight ? 0.44 : 0.25;
    sctx.save();
    traceNodeShape(sctx, spec.shape, r);
    const grad = sctx.createRadialGradient(0, 0, r * 0.1, 0, 0, r * 1.15);
    grad.addColorStop(0, rgba(spec.stroke, fillAlpha * 0.16));
    grad.addColorStop(0.68, rgba(spec.stroke, fillAlpha * 0.58));
    grad.addColorStop(1, rgba(spec.stroke, Math.min(0.85, fillAlpha * 1.45)));
    sctx.fillStyle = grad;
    sctx.fill();
    sctx.restore();

    traceNodeShape(sctx, spec.shape, r);
    sctx.lineWidth = highlight ? 2.75 : 2.15;
    sctx.strokeStyle = isSelected ? '#ffffff' : color;
    sctx.stroke();

    sctx.beginPath();
    sctx.arc(0, 0, highlight ? Math.max(3, r * 0.2) : Math.max(2, r * 0.13), 0, Math.PI * 2);
    sctx.fillStyle = highlight ? '#ffffff' : rgba(spec.stroke, 0.9);
    sctx.fill();

    const entry = { canvas: off, halfCss, sizeCss };
    spriteCache.set(key, entry);
    return entry;
  }

  function getSpecialBodySprite(special, isSelected, r, dpr, cfg) {
    const key = `s|${special}|${isSelected ? 1 : 0}`;
    const cached = spriteCache.get(key);
    if (cached) return cached;

    const blur = isSelected ? 22 : 14;
    const pad = Math.ceil(blur * 1.35 + r * 0.18 + 4);
    const halfCss = Math.ceil(r + pad);
    const sizeCss = halfCss * 2;
    const off = createOffscreenCanvas(sizeCss * dpr, sizeCss * dpr);
    if (!off) return null;

    const sctx = off.getContext('2d');
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    sctx.translate(halfCss, halfCss);

    if (special === 'nova') {
      const outer = cfg.juice.novaColor || '#fb923c';
      const core = cfg.juice.novaCore || '#fef08a';
      sctx.save();
      sctx.shadowColor = outer;
      sctx.shadowBlur = blur;
      const g = sctx.createRadialGradient(0, 0, r * 0.1, 0, 0, r);
      g.addColorStop(0, rgba(core, 0.72));
      g.addColorStop(0.55, rgba(outer, 0.45));
      g.addColorStop(1, rgba(outer, 0.85));
      sctx.fillStyle = g;
      sctx.beginPath();
      sctx.arc(0, 0, r, 0, Math.PI * 2);
      sctx.fill();
      sctx.lineWidth = 2.6;
      sctx.strokeStyle = isSelected ? '#ffffff' : core;
      sctx.stroke();
      sctx.restore();

      sctx.strokeStyle = '#ffffff';
      sctx.lineWidth = 1.9;
      sctx.lineCap = 'round';
      for (let i = 0; i < 8; i += 1) {
        const a = (i * Math.PI) / 4;
        const innerR = r * 0.28;
        const outerR = i % 2 === 0 ? r * 0.64 : r * 0.5;
        sctx.beginPath();
        sctx.moveTo(Math.cos(a) * innerR, Math.sin(a) * innerR);
        sctx.lineTo(Math.cos(a) * outerR, Math.sin(a) * outerR);
        sctx.stroke();
      }
    } else if (special === 'beam') {
      const outer = cfg.juice.beamColor || '#38bdf8';
      const core = cfg.juice.beamCore || '#e0f2fe';
      sctx.save();
      sctx.shadowColor = outer;
      sctx.shadowBlur = blur;
      const g = sctx.createRadialGradient(0, 0, r * 0.1, 0, 0, r);
      g.addColorStop(0, rgba(core, 0.62));
      g.addColorStop(0.65, rgba(outer, 0.36));
      g.addColorStop(1, rgba(outer, 0.78));
      sctx.fillStyle = g;
      sctx.beginPath();
      sctx.arc(0, 0, r, 0, Math.PI * 2);
      sctx.fill();
      sctx.lineWidth = 2.6;
      sctx.strokeStyle = isSelected ? '#ffffff' : core;
      sctx.stroke();
      sctx.restore();
    } else if (special === 'spark') {
      const outer = cfg.juice.sparkColor || '#a3e635';
      const core = cfg.juice.sparkCore || '#ecfccb';
      sctx.save();
      sctx.shadowColor = outer;
      sctx.shadowBlur = blur;
      const g = sctx.createRadialGradient(0, 0, r * 0.1, 0, 0, r);
      g.addColorStop(0, rgba(core, 0.65));
      g.addColorStop(0.62, rgba(outer, 0.36));
      g.addColorStop(1, rgba(outer, 0.82));
      sctx.fillStyle = g;
      sctx.beginPath();
      sctx.arc(0, 0, r, 0, Math.PI * 2);
      sctx.fill();
      sctx.lineWidth = 2.6;
      sctx.strokeStyle = isSelected ? '#ffffff' : core;
      sctx.stroke();
      sctx.restore();

      // Fulmine centrale nitido
      sctx.save();
      sctx.fillStyle = '#ffffff';
      sctx.beginPath();
      sctx.moveTo(r * 0.12, -r * 0.56);
      sctx.lineTo(-r * 0.36, r * 0.05);
      sctx.lineTo(-r * 0.02, r * 0.05);
      sctx.lineTo(-r * 0.14, r * 0.56);
      sctx.lineTo(r * 0.36, -r * 0.06);
      sctx.lineTo(r * 0.02, -r * 0.06);
      sctx.closePath();
      sctx.fill();
      sctx.restore();
    } else if (special === 'prism') {
      // Corpo prismatico completo pre-renderizzato (ruotato via ctx.rotate senza createLinearGradient a 120Hz)
      sctx.save();
      sctx.shadowColor = cfg.juice.prismColor || '#e879f9';
      sctx.shadowBlur = blur;
      traceRoundedPolygon(sctx, 6, r * 1.08, -Math.PI / 2, 0.16);
      sctx.lineWidth = 3;
      sctx.strokeStyle = rgba(cfg.juice.prismColor || '#e879f9', isSelected ? 0.9 : 0.65);
      sctx.stroke();
      sctx.restore();

      const grad = sctx.createLinearGradient(-r, 0, r, 0);
      grad.addColorStop(0, '#38bdf8');
      grad.addColorStop(0.35, '#e879f9');
      grad.addColorStop(0.7, '#facc15');
      grad.addColorStop(1, '#34d399');

      traceRoundedPolygon(sctx, 6, r * 1.08, -Math.PI / 2, 0.16);
      sctx.fillStyle = grad;
      sctx.globalAlpha = isSelected ? 0.52 : 0.34;
      sctx.fill();
      sctx.globalAlpha = 1;
      sctx.lineWidth = 2.8;
      sctx.strokeStyle = isSelected ? '#ffffff' : grad;
      sctx.stroke();

      // Diamante bianco interno
      traceRoundedPolygon(sctx, 4, r * 0.52, -Math.PI / 2, 0.15);
      sctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      sctx.fill();
    }

    const entry = { canvas: off, halfCss, sizeCss };
    spriteCache.set(key, entry);
    return entry;
  }

  function getLayout(metrics) {
    const cfg = getConfig();
    const g = cfg.grid;
    const { width, height, safeAreaTop = 0 } = metrics;
    const cols = Math.max(3, Math.round(g.cols));
    const rows = Math.max(3, Math.round(g.rows));
    const pad = g.boardPaddingPx ?? 10;

    const availW = Math.max(120, width * (1 - g.marginXRatio * 2) - pad * 2);
    const topLimit = Math.max(safeAreaTop + (g.minTopHudReservePx ?? 126), height * g.topRatio);
    const bottomLimit = height * g.bottomRatio;
    const availH = Math.max(120, bottomLimit - topLimit - pad * 2);

    const cellSize = Math.floor(Math.min(availW / cols, availH / rows));
    const gridW = cellSize * cols;
    const gridH = cellSize * rows;
    const gridX = (width - gridW) / 2;
    const gridY = topLimit + (availH - gridH) / 2;

    return {
      cols,
      rows,
      cellSize,
      gridX,
      gridY,
      gridW,
      gridH,
      boardX: gridX - pad,
      boardY: gridY - pad,
      boardW: gridW + pad * 2,
      boardH: gridH + pad * 2,
      nodeRadius: Math.max(8, cellSize * (g.nodeRadiusRatio ?? 0.36)),
    };
  }

  function cellCenterPx(visualX, visualY, layout) {
    return {
      x: layout.gridX + (visualX + 0.5) * layout.cellSize,
      y: layout.gridY + (visualY + 0.5) * layout.cellSize,
    };
  }

  function cellToNormalized(visualX, visualY, metrics) {
    const layout = getLayout(metrics);
    const pt = cellCenterPx(visualX, visualY, layout);
    return {
      nx: pt.x / Math.max(1, metrics.width),
      ny: pt.y / Math.max(1, metrics.height),
    };
  }

  function getTypeSpec(typeIndex, special = null) {
    const cfg = getConfig();
    if (special === 'nova') {
      return {
        id: -1,
        name: 'Nova',
        shape: 'circle',
        stroke: cfg.juice.novaColor || '#fb923c',
        fill: 'rgba(251, 146, 60, 0.32)',
      };
    }
    if (special === 'beam') {
      return {
        id: -1,
        name: 'Beam',
        shape: 'circle',
        stroke: cfg.juice.beamColor || '#38bdf8',
        fill: 'rgba(56, 189, 248, 0.30)',
      };
    }
    if (special === 'spark') {
      return {
        id: -1,
        name: 'Arco',
        shape: 'circle',
        stroke: cfg.juice.sparkColor || '#a3e635',
        fill: 'rgba(163, 230, 53, 0.30)',
      };
    }
    if (special === 'prism') {
      return {
        id: -1,
        name: 'Prism',
        shape: 'diamond',
        stroke: cfg.juice.prismColor || '#e879f9',
        fill: 'rgba(232, 121, 249, 0.30)',
      };
    }
    const idx = Math.max(0, typeIndex ?? 0) % cfg.types.length;
    return cfg.types[idx] || cfg.types[0];
  }

  function computeNodeTransform(node, now, cfg) {
    let scaleX = 1;
    let scaleY = 1;

    if (node.squashAt !== null) {
      const age = now - node.squashAt;
      const dur = cfg.animation.landingBounceDurationMs ?? 145;
      if (age >= 0 && age < dur) {
        const t = age / dur;
        const env = Math.exp(-4.2 * t) * Math.sin(t * Math.PI * 1.5);
        const ampX = (cfg.animation.landingSquashX ?? 1.16) - 1;
        const ampY = 1 - (cfg.animation.landingSquashY ?? 0.84);
        scaleX *= 1 + ampX * env;
        scaleY *= 1 - ampY * env;
      }
    }

    if (node.selectedAt !== null) {
      const age = now - node.selectedAt;
      const dur = cfg.animation.selectPulseDurationMs ?? 150;
      if (age >= 0 && age < dur) {
        const t = age / dur;
        const bump = (cfg.animation.selectPulseAmp ?? 0.14) * Math.sin(t * Math.PI) * (1 - t * 0.3);
        scaleX *= 1 + bump;
        scaleY *= 1 + bump;
      }
    }

    if (node.specialSpawnAt !== null) {
      const age = now - node.specialSpawnAt;
      const dur = cfg.animation.specialSpawnDurationMs ?? 340;
      if (age >= 0 && age < dur) {
        const t = age / dur;
        const pop = 1 + 0.34 * Math.exp(-4 * t) * Math.sin(t * Math.PI * 1.6);
        scaleX *= pop;
        scaleY *= pop;
      }
    }

    if (node.shuffleAt !== null) {
      const age = now - node.shuffleAt;
      const dur = cfg.animation.shuffleDurationMs ?? 280;
      if (age >= 0 && age < dur) {
        const t = age / dur;
        const s = 0.72 + 0.28 * (1 - (1 - t) ** 3);
        scaleX *= s;
        scaleY *= s;
      }
    }

    transformOut.scaleX = scaleX;
    transformOut.scaleY = scaleY;
    return transformOut;
  }

  function drawBoardFrame(ctx, layout, cfg, dpr = 1) {
    const cacheKey = `${layout.boardW}|${layout.boardH}|${layout.cols}|${layout.rows}|${layout.cellSize}|${layout.gridX - layout.boardX}|${dpr}|${cfg.juice.boardFill}|${cfg.juice.boardStroke}|${cfg.juice.cellDot}`;

    if (boardCache.key !== cacheKey) {
      const off = createOffscreenCanvas(layout.boardW * dpr, layout.boardH * dpr);
      if (off) {
        const bctx = off.getContext('2d');
        bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        traceRoundedRect(bctx, 0, 0, layout.boardW, layout.boardH, 22);
        bctx.fillStyle = cfg.juice.boardFill;
        bctx.fill();
        bctx.lineWidth = 1.25;
        bctx.strokeStyle = cfg.juice.boardStroke;
        bctx.stroke();

        const padX = layout.gridX - layout.boardX;
        const padY = layout.gridY - layout.boardY;
        bctx.fillStyle = cfg.juice.cellDot;
        for (let r = 0; r < layout.rows; r += 1) {
          for (let c = 0; c < layout.cols; c += 1) {
            const cx = padX + (c + 0.5) * layout.cellSize;
            const cy = padY + (r + 0.5) * layout.cellSize;
            bctx.beginPath();
            bctx.arc(cx, cy, 1.5, 0, Math.PI * 2);
            bctx.fill();
          }
        }
        boardCache = { key: cacheKey, canvas: off };
      } else {
        boardCache = { key: cacheKey, canvas: null };
      }
    }

    if (boardCache.canvas) {
      ctx.drawImage(boardCache.canvas, layout.boardX, layout.boardY, layout.boardW, layout.boardH);
      return;
    }

    ctx.save();
    traceRoundedRect(ctx, layout.boardX, layout.boardY, layout.boardW, layout.boardH, 22);
    ctx.fillStyle = cfg.juice.boardFill;
    ctx.fill();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = cfg.juice.boardStroke;
    ctx.stroke();

    ctx.fillStyle = cfg.juice.cellDot;
    for (let r = 0; r < layout.rows; r += 1) {
      for (let c = 0; c < layout.cols; c += 1) {
        const pt = cellCenterPx(c, r, layout);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  /**
   * Disegna le scie laser dei Beam sia in anteprima live (durante il drag) sia allo sparo.
   */
  function drawBeamRays(ctx, layout, rays, cfg, { isPreview = false, now = 0 } = {}) {
    if (!rays || rays.length === 0) return;

    ctx.save();
    ctx.lineCap = 'round';

    for (const ray of rays) {
      const a = cellCenterPx(ray.startCol, ray.startRow, layout);
      const b = cellCenterPx(ray.endCol, ray.endRow, layout);
      // Estende leggermente oltre i centri estremi fino ai bordi del frame
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const ext = layout.cellSize * 0.48;
      const x1 = a.x - (dx / len) * ext;
      const y1 = a.y - (dy / len) * ext;
      const x2 = b.x + (dx / len) * ext;
      const y2 = b.y + (dy / len) * ext;

      let alpha = 1;
      let widthMul = 1;
      if (isPreview) {
        alpha = 0.58 + 0.16 * Math.sin(now * 0.014);
        widthMul = 0.72;
      } else {
        const age = now - ray.createdAt;
        const dur = ray.durationMs || cfg.animation.beamRayDurationMs || 280;
        if (age < 0 || age >= dur) continue;
        const t = age / dur;
        alpha = (1 - t) ** 1.3;
        widthMul = 1.35 - 0.55 * t;
      }

      const outerColor = ray.color || cfg.juice.beamColor || '#38bdf8';
      const coreColor = cfg.juice.beamCore || '#e0f2fe';
      const midWidth = Math.max(8, layout.nodeRadius * 0.95 * widthMul);

      // Glow stratificato senza shadowBlur: resa neon identica ma ~15x più leggera su GPU mobile
      ctx.save();
      ctx.globalAlpha = alpha * (isPreview ? 0.16 : 0.22);
      ctx.strokeStyle = outerColor;
      ctx.lineWidth = midWidth * 1.9;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      ctx.globalAlpha = alpha * 0.52;
      ctx.strokeStyle = outerColor;
      ctx.lineWidth = midWidth;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      ctx.globalAlpha = alpha * 0.95;
      ctx.strokeStyle = coreColor;
      ctx.lineWidth = Math.max(2.5, layout.nodeRadius * 0.28 * widthMul);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  }

  /**
   * Disegna le scariche elettriche dello speciale Arco (`spark`) sia in anteprima live sia allo sparo.
   * Segmentazione a 3 tratti con scostamento perpendicolare deterministico (zero shadowBlur a 120Hz).
   */
  function drawSparkArcs(ctx, layout, arcs, cfg, { isPreview = false, now = 0 } = {}) {
    if (!arcs || arcs.length === 0) return;

    const outerColor = cfg.juice.sparkColor || '#a3e635';
    const coreColor = cfg.juice.sparkCore || '#ecfccb';

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let i = 0; i < arcs.length; i += 1) {
      const arc = arcs[i];
      let alpha = 1;
      let widthMul = 1;
      if (isPreview) {
        alpha = 0.62 + 0.18 * Math.sin(now * 0.016 + i * 1.1);
        widthMul = 0.78;
      } else {
        const age = now - arc.createdAt;
        const dur = arc.durationMs || cfg.animation.sparkArcDurationMs || 290;
        if (age < 0 || age >= dur) continue;
        const t = age / dur;
        alpha = (1 - t) ** 1.35;
        widthMul = 1.25 - 0.45 * t;
      }

      const a = cellCenterPx(arc.fromCol, arc.fromRow, layout);
      const b = cellCenterPx(arc.toCol, arc.toRow, layout);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      const jag = Math.min(layout.cellSize * 0.24, len * 0.12);
      const sign = (arc.toCol + arc.toRow + i) % 2 === 0 ? 1 : -1;

      const m1x = a.x + dx * 0.34 + nx * jag * sign;
      const m1y = a.y + dy * 0.34 + ny * jag * sign;
      const m2x = a.x + dx * 0.68 - nx * jag * 0.85 * sign;
      const m2y = a.y + dy * 0.68 - ny * jag * 0.85 * sign;

      const traceBolt = () => {
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(m1x, m1y);
        ctx.lineTo(m2x, m2y);
        ctx.lineTo(b.x, b.y);
      };

      ctx.globalAlpha = alpha * 0.28;
      ctx.strokeStyle = arc.color || outerColor;
      ctx.lineWidth = Math.max(6, layout.nodeRadius * 0.46 * widthMul);
      traceBolt();
      ctx.stroke();

      ctx.globalAlpha = alpha * 0.72;
      ctx.strokeStyle = arc.color || outerColor;
      ctx.lineWidth = Math.max(3, layout.nodeRadius * 0.24 * widthMul);
      traceBolt();
      ctx.stroke();

      ctx.globalAlpha = alpha * 0.96;
      ctx.strokeStyle = coreColor;
      ctx.lineWidth = Math.max(1.6, layout.nodeRadius * 0.11 * widthMul);
      traceBolt();
      ctx.stroke();
    }

    ctx.restore();
  }

  /** Mirino oro attorno al nodo finale quando il buff Impatto sta per detonare un 3×3. */
  function drawImpactReticle(ctx, layout, centerNode, cfg, now) {
    if (!centerNode) return;
    const { x, y } = cellCenterPx(centerNode.visualX ?? centerNode.col, centerNode.visualY, layout);
    const r = layout.nodeRadius * (1.36 + 0.06 * Math.sin(now * 0.012));
    const color = cfg.juice.impactColor || '#facc15';

    ctx.save();
    ctx.translate(x, y);
    ctx.strokeStyle = rgba(color, 0.9);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.stroke();

    const tickIn = r * 0.82;
    const tickOut = r * 1.18;
    for (let i = 0; i < 4; i += 1) {
      const a = (i * Math.PI) / 2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * tickIn, Math.sin(a) * tickIn);
      ctx.lineTo(Math.cos(a) * tickOut, Math.sin(a) * tickOut);
      ctx.stroke();
    }
    ctx.restore();
  }

  function getChainSegmentColor(nodeA, nodeB, isLoopClosed, loopColor) {
    if (isLoopClosed) return loopColor;
    if (nodeB && !nodeB.special) return getTypeSpec(nodeB.type).stroke;
    if (nodeA && !nodeA.special) return getTypeSpec(nodeA.type).stroke;
    return getTypeSpec(0, nodeB?.special || nodeA?.special).stroke;
  }

  function drawChainLine(
    ctx,
    layout,
    chain,
    isLoopClosed,
    loopColor,
    pointerPx,
    now,
    escalationTier = 0,
    cfg = null
  ) {
    if (!chain || chain.length === 0) return;

    const chainLen = chain.length;
    for (let i = 0; i < chainLen; i += 1) {
      const node = chain[i];
      let slot = chainPtsScratch[i];
      if (!slot) {
        slot = { x: 0, y: 0 };
        chainPtsScratch[i] = slot;
      }
      slot.x = layout.gridX + ((node.visualX ?? node.col) + 0.5) * layout.cellSize;
      slot.y = layout.gridY + (node.visualY + 0.5) * layout.cellSize;
    }
    const tailNode = chain[chainLen - 1];
    const tailColor = isLoopClosed
      ? loopColor
      : getTypeSpec(tailNode.type, tailNode.special).stroke;

    const esc = cfg?.chainEscalation;
    const escLive = Boolean(esc?.enabled && esc.liveVisual && escalationTier >= 1);
    const lCfg = esc?.live || {};
    const widthMul = !escLive
      ? 1
      : escalationTier >= 2
        ? (lCfg.lineWidthMulTier2 ?? 1.32)
        : (lCfg.lineWidthMulTier1 ?? 1.16);
    const glowMul = !escLive
      ? 1
      : escalationTier >= 2
        ? (lCfg.lineGlowMulTier2 ?? 1.5)
        : (lCfg.lineGlowMulTier1 ?? 1.25);
    const isHighTension = escLive && escalationTier >= 2;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (chainLen >= 2) {
      const bodyAlpha = isLoopClosed ? 0.56 : isHighTension ? 0.54 : escLive ? 0.48 : 0.42;
      const outerW = Math.max(6, layout.nodeRadius * 0.58 * widthMul);
      const haloW = outerW * (isLoopClosed || isHighTension ? 2.15 : 1.78);
      const haloAlpha = Math.min(0.55, (isLoopClosed ? 0.34 : 0.24) * glowMul);
      const coreW = Math.max(2.6, layout.nodeRadius * 0.22 * (isHighTension ? 1.18 : 1));
      const whiteCore = isLoopClosed || isHighTension;

      // Disegna segmento per segmento: colore solido quando cA === cB (95%+ dei casi), gradiente solo su transizione Prism
      for (let i = 0; i < chainLen - 1; i += 1) {
        const pA = chainPtsScratch[i];
        const pB = chainPtsScratch[i + 1];
        const cA = isLoopClosed
          ? loopColor
          : getTypeSpec(chain[i].type, chain[i].special).stroke;
        const cB = getChainSegmentColor(chain[i], chain[i + 1], isLoopClosed, loopColor);

        let bodyStroke;
        let coreStroke;
        if (cA === cB) {
          bodyStroke = rgba(cA, bodyAlpha);
          coreStroke = whiteCore ? '#ffffff' : rgba(cA, 0.94);
        } else {
          const grad = ctx.createLinearGradient(pA.x, pA.y, pB.x, pB.y);
          grad.addColorStop(0, rgba(cA, bodyAlpha));
          grad.addColorStop(1, rgba(cB, bodyAlpha));
          bodyStroke = grad;

          if (whiteCore) {
            coreStroke = '#ffffff';
          } else {
            const coreGrad = ctx.createLinearGradient(pA.x, pA.y, pB.x, pB.y);
            coreGrad.addColorStop(0, rgba(cA, 0.94));
            coreGrad.addColorStop(1, rgba(cB, 0.94));
            coreStroke = coreGrad;
          }
        }

        // Alone esterno morbido + corpo catena + core senza shadowBlur e senza ctx.save() nel loop
        ctx.globalAlpha = haloAlpha;
        ctx.strokeStyle = bodyStroke;
        ctx.lineWidth = haloW;
        ctx.beginPath();
        ctx.moveTo(pA.x, pA.y);
        ctx.lineTo(pB.x, pB.y);
        ctx.stroke();

        ctx.globalAlpha = 1;
        ctx.lineWidth = outerW;
        ctx.beginPath();
        ctx.moveTo(pA.x, pA.y);
        ctx.lineTo(pB.x, pB.y);
        ctx.stroke();

        ctx.strokeStyle = coreStroke;
        ctx.lineWidth = coreW;
        ctx.beginPath();
        ctx.moveTo(pA.x, pA.y);
        ctx.lineTo(pB.x, pB.y);
        ctx.stroke();
      }
    }

    // Filo elastico morbido dall'ultimo nodo verso il dito
    if (pointerPx && !isLoopClosed && chainLen >= 1) {
      const last = chainPtsScratch[chainLen - 1];
      const dx = pointerPx.x - last.x;
      const dy = pointerPx.y - last.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 4) {
        const clamped = Math.min(dist, layout.cellSize * 1.15);
        const ex = last.x + (dx / dist) * clamped;
        const ey = last.y + (dy / dist) * clamped;
        ctx.strokeStyle = rgba(tailColor, isHighTension ? 0.6 : 0.48);
        ctx.lineWidth = Math.max(2.2, layout.nodeRadius * 0.2 * widthMul);
        ctx.beginPath();
        ctx.moveTo(last.x, last.y);
        ctx.lineTo(ex, ey);
        ctx.stroke();
      }
    }

    // Impulsi luminosi che scorrono lungo la catena selezionata (1 base, 2 in Tier 1, 3 in Tier 2)
    if (chainLen >= 2) {
      const cycle = !escLive
        ? 0.85
        : escalationTier >= 2
          ? (lCfg.flowCycleSecTier2 ?? 0.52)
          : (lCfg.flowCycleSecTier1 ?? 0.68);
      const pulseCount = !escLive
        ? 1
        : Math.max(
            1,
            Math.round(
              escalationTier >= 2 ? (lCfg.flowPulsesTier2 ?? 3) : (lCfg.flowPulsesTier1 ?? 2)
            )
          );
      const baseT = ((now / 1000) % cycle) / cycle;
      const dotR = Math.max(2.5, layout.nodeRadius * (isHighTension ? 0.21 : 0.18));

      for (let k = 0; k < pulseCount; k += 1) {
        const flowT = (baseT + k / pulseCount) % 1;
        const segFloat = flowT * (chainLen - 1);
        const segIdx = Math.min(chainLen - 2, Math.floor(segFloat));
        const localT = segFloat - segIdx;
        const pA = chainPtsScratch[segIdx];
        const pB = chainPtsScratch[segIdx + 1];
        const px = pA.x + (pB.x - pA.x) * localT;
        const py = pA.y + (pB.y - pA.y) * localT;

        const pulseAlpha = Math.sin(flowT * Math.PI);
        ctx.fillStyle = rgba(tailColor, pulseAlpha * (isHighTension ? 0.48 : 0.35));
        ctx.beginPath();
        ctx.arc(px, py, dotR * (isHighTension ? 2.6 : 2.2), 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = rgba('#ffffff', pulseAlpha * (isHighTension ? 0.98 : 0.92));
        ctx.beginPath();
        ctx.arc(px, py, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  /**
   * Traccia 4 parentesi neon minimaliste lungo gli angoli del frame arrotondato del board (Tier 2 live).
   * Zero shadowBlur: due passate alpha pulite allineate al raggio d'angolo 22px.
   */
  function drawCornerBrackets(ctx, x, y, w, h, cornerR, armLen, color, alpha) {
    const traceCorners = () => {
      // Top-left
      ctx.beginPath();
      ctx.moveTo(x, y + cornerR + armLen);
      ctx.lineTo(x, y + cornerR);
      ctx.arcTo(x, y, x + cornerR, y, cornerR);
      ctx.lineTo(x + cornerR + armLen, y);
      // Top-right
      ctx.moveTo(x + w - cornerR - armLen, y);
      ctx.lineTo(x + w - cornerR, y);
      ctx.arcTo(x + w, y, x + w, y + cornerR, cornerR);
      ctx.lineTo(x + w, y + cornerR + armLen);
      // Bottom-right
      ctx.moveTo(x + w, y + h - cornerR - armLen);
      ctx.lineTo(x + w, y + h - cornerR);
      ctx.arcTo(x + w, y + h, x + w - cornerR, y + h, cornerR);
      ctx.lineTo(x + w - cornerR - armLen, y + h);
      // Bottom-left
      ctx.moveTo(x + cornerR + armLen, y + h);
      ctx.lineTo(x + cornerR, y + h);
      ctx.arcTo(x, y + h, x, y + h - cornerR, cornerR);
      ctx.lineTo(x, y + h - cornerR - armLen);
    };

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.globalAlpha = alpha * 0.28;
    ctx.strokeStyle = color;
    ctx.lineWidth = 6.5;
    traceCorners();
    ctx.stroke();

    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.4;
    traceCorners();
    ctx.stroke();

    ctx.globalAlpha = alpha * 0.85;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.1;
    traceCorners();
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Effetti perimetrali sul frame della griglia per escalation LIVE (bordo neon, angoli Tier 2,
   * pulse di passaggio soglia) e RELEASE (flash bordo + lieve bagliore interno Tier 2).
   */
  function drawBoardEscalationFrame(ctx, layout, state, cfg, now) {
    const esc = cfg.chainEscalation;
    if (!esc || !esc.enabled) return;

    const { boardX: x, boardY: y, boardW: w, boardH: h } = layout;
    const cornerR = 22;

    // 1. Tensione live durante il drag (Tier 1 bordo energizzato, Tier 2 bordo + parentesi angolari)
    const liveTier = state.liveEscalationTier || 0;
    if (esc.liveVisual && liveTier >= 1 && state.activeChain?.length >= 2) {
      const lCfg = esc.live || {};
      const lastNormal = [...state.activeChain].reverse().find((n) => !n.special);
      const accent = state.activeBuffs?.surge
        ? cfg.juice.surgeColor || '#fb7185'
        : state.isLoopClosed
          ? cfg.juice.loopGlow
          : getTypeSpec(lastNormal?.type ?? 0, lastNormal ? null : state.activeChain[0].special)
              .stroke;

      const wave = 0.82 + 0.18 * Math.sin(now * (liveTier >= 2 ? 0.011 : 0.008));
      const baseAlpha =
        (liveTier >= 2 ? (lCfg.frameRimAlphaTier2 ?? 0.72) : (lCfg.frameRimAlphaTier1 ?? 0.42)) *
        wave;

      ctx.save();
      traceRoundedRect(ctx, x, y, w, h, cornerR);
      ctx.globalAlpha = baseAlpha * 0.3;
      ctx.strokeStyle = accent;
      ctx.lineWidth = liveTier >= 2 ? 7 : 5;
      ctx.stroke();

      ctx.globalAlpha = baseAlpha;
      ctx.strokeStyle = accent;
      ctx.lineWidth = liveTier >= 2 ? 2.1 : 1.6;
      ctx.stroke();
      ctx.restore();

      if (liveTier >= 2) {
        const bracketAlpha = (lCfg.cornerBracketAlphaTier2 ?? 0.9) * wave;
        const armLen = Math.max(12, Math.min(22, layout.cellSize * 0.42));
        drawCornerBrackets(ctx, x, y, w, h, cornerR, armLen, accent, bracketAlpha);
      }
    }

    // 2. Pulse espansivo sul perimetro al momento esatto del superamento soglia live
    const tp = state.thresholdPulse;
    if (esc.liveVisual && tp) {
      const dur = esc.live?.thresholdPulseDurationMs ?? 320;
      const age = now - tp.startedAt;
      if (age >= 0 && age < dur) {
        const t = age / dur;
        const eased = 1 - (1 - t) ** 3;
        const fade = (1 - t) ** 1.45;
        const pad = eased * (tp.tier >= 2 ? 12 : 8);

        ctx.save();
        traceRoundedRect(ctx, x - pad, y - pad, w + pad * 2, h + pad * 2, cornerR + pad * 0.7);
        ctx.globalAlpha = fade * (tp.tier >= 2 ? 0.72 : 0.52);
        ctx.strokeStyle = tp.color || cfg.juice.loopGlow;
        ctx.lineWidth = (tp.tier >= 2 ? 3.0 : 2.2) * (0.4 + 0.6 * fade);
        ctx.stroke();

        if (tp.tier >= 2) {
          traceRoundedRect(ctx, x, y, w, h, cornerR);
          ctx.globalAlpha = fade * 0.45;
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 3. Bagliore pulito del frame allo scoppio finale della cascata (release Tier 1 / Tier 2)
    const bf = state.boardFlash;
    if (esc.releaseVisual && bf) {
      const age = now - bf.startedAt;
      if (age >= 0 && age < bf.durationMs) {
        const t = age / bf.durationMs;
        const fade = (1 - t) ** 1.6;
        const isClimax = bf.tier >= 2;

        // Lieve wash radiale interno al board (solo Tier 2, decadimento rapido)
        if (isClimax && bf.innerWashAlpha > 0 && age < bf.innerWashDurationMs) {
          const wt = age / bf.innerWashDurationMs;
          const wFade = (1 - wt) ** 1.7;
          ctx.save();
          traceRoundedRect(ctx, x, y, w, h, cornerR);
          ctx.globalAlpha = bf.innerWashAlpha * wFade;
          ctx.fillStyle = bf.color;
          ctx.fill();
          ctx.restore();
        }

        ctx.save();
        traceRoundedRect(ctx, x, y, w, h, cornerR);
        ctx.globalAlpha = fade * bf.alpha * 0.34;
        ctx.strokeStyle = bf.color;
        ctx.lineWidth = isClimax ? 9 : 6;
        ctx.stroke();

        ctx.globalAlpha = fade * bf.alpha;
        ctx.strokeStyle = bf.color;
        ctx.lineWidth = isClimax ? 2.8 : 2.0;
        ctx.stroke();

        if (isClimax) {
          const exp = (1 - (1 - t) ** 3) * 14;
          traceRoundedRect(ctx, x - exp, y - exp, w + exp * 2, h + exp * 2, cornerR + exp * 0.65);
          ctx.globalAlpha = fade * 0.55;
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.6 * fade;
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  }

  /** Disegna i nodi speciali usando corpi/halo pre-cachati (zero shadowBlur per frame). */
  function drawSpecialNode(
    ctx,
    node,
    layout,
    now,
    cfg,
    dpr,
    { isSelected, isArmed, beamAngleRad, beamCross = false }
  ) {
    const { x, y } = cellCenterPx(node.visualX ?? node.col, node.visualY, layout);
    const { scaleX, scaleY } = computeNodeTransform(node, now, cfg);
    const r = layout.nodeRadius;
    const boost = isSelected ? 1.12 : isArmed ? 1.08 : 1.02;
    const bodySprite = getSpecialBodySprite(node.special, isSelected, r, dpr, cfg);

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scaleX * boost, scaleY * boost);

    if (node.special === 'nova') {
      const core = cfg.juice.novaCore || '#fef08a';
      const pulse = 1 + Math.sin(now * 0.0085) * 0.07;

      // Doppio anello pulsante (stile Pulse)
      ctx.strokeStyle = rgba(core, isSelected ? 0.9 : 0.52);
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.18 * pulse, 0, Math.PI * 2);
      ctx.stroke();

      if (bodySprite) {
        ctx.drawImage(
          bodySprite.canvas,
          -bodySprite.halfCss,
          -bodySprite.halfCss,
          bodySprite.sizeCss,
          bodySprite.sizeCss
        );
      }
    } else if (node.special === 'prism') {
      // Rotazione fluida dello sprite prismatico pre-cachato (zero createLinearGradient o poligoni per frame)
      if (bodySprite) {
        const rot = Math.sin(now * 0.0022) * 0.18;
        if (Math.abs(rot) > 0.002) {
          ctx.rotate(rot);
        }
        ctx.drawImage(
          bodySprite.canvas,
          -bodySprite.halfCss,
          -bodySprite.halfCss,
          bodySprite.sizeCss,
          bodySprite.sizeCss
        );
      }
    } else if (node.special === 'beam') {
      const hasLiveAxis = typeof beamAngleRad === 'number';
      const rotAngle = hasLiveAxis ? beamAngleRad : 0;

      if (bodySprite) {
        ctx.drawImage(
          bodySprite.canvas,
          -bodySprite.halfCss,
          -bodySprite.halfCss,
          bodySprite.sizeCss,
          bodySprite.sizeCss
        );
      }

      // Icona bidirezionale: se agganciato ruota lungo la direzione esatta del laser
      ctx.save();
      ctx.rotate(rotAngle);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.3;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const span = r * 0.56;
      const chev = r * 0.24;

      ctx.beginPath();
      ctx.moveTo(-span, 0);
      ctx.lineTo(span, 0);
      ctx.moveTo(span - chev, -chev);
      ctx.lineTo(span, 0);
      ctx.lineTo(span - chev, chev);
      ctx.moveTo(-span + chev, -chev);
      ctx.lineTo(-span, 0);
      ctx.lineTo(-span + chev, chev);
      ctx.stroke();

      if (hasLiveAxis && beamCross) {
        // Overcharge 6+: accende anche l'asse perpendicolare in bianco pieno (croce + / ×)
        ctx.beginPath();
        ctx.moveTo(0, -span);
        ctx.lineTo(0, span);
        ctx.moveTo(-chev, -span + chev);
        ctx.lineTo(0, -span);
        ctx.lineTo(chev, -span + chev);
        ctx.moveTo(-chev, span - chev);
        ctx.lineTo(0, span);
        ctx.lineTo(chev, span - chev);
        ctx.stroke();
      } else if (!hasLiveAxis) {
        ctx.globalAlpha = 0.45;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(0, -span * 0.78);
        ctx.lineTo(0, span * 0.78);
        ctx.stroke();
      }
      ctx.restore();
    } else if (node.special === 'spark') {
      const outer = cfg.juice.sparkColor || '#a3e635';
      const pulse = 1 + Math.sin(now * 0.011) * 0.06;

      ctx.strokeStyle = rgba(outer, isSelected ? 0.92 : 0.48);
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.18 * pulse, 0, Math.PI * 2);
      ctx.stroke();

      if (bodySprite) {
        ctx.drawImage(
          bodySprite.canvas,
          -bodySprite.halfCss,
          -bodySprite.halfCss,
          bodySprite.sizeCss,
          bodySprite.sizeCss
        );
      }
    }

    if (isArmed) {
      const pulse = 1 + Math.sin(now * 0.011) * 0.06;
      ctx.strokeStyle = CONFIG.colors.armedStroke;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.28 * pulse, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();
  }

  function drawNode(
    ctx,
    node,
    layout,
    now,
    cfg,
    dpr,
    {
      isSelected,
      isArmed,
      isLoopTarget,
      isBlastTarget,
      dimmed,
      softAlpha = 1,
      highTensionAura = false,
      beamAngleRad,
      beamCross = false,
    }
  ) {
    if (node.special) {
      drawSpecialNode(ctx, node, layout, now, cfg, dpr, {
        isSelected,
        isArmed,
        beamAngleRad,
        beamCross,
      });
      return;
    }

    const { x, y } = cellCenterPx(node.visualX ?? node.col, node.visualY, layout);
    const { scaleX, scaleY } = computeNodeTransform(node, now, cfg);
    const r = layout.nodeRadius;
    const variant = isSelected
      ? 'selected'
      : isLoopTarget
        ? 'loop'
        : isBlastTarget
          ? 'blast'
          : isArmed
            ? 'armed'
            : 'idle';
    const sprite = getNormalNodeSprite(node.type, variant, r, dpr, cfg);

    // Fast-path per il ~95% dei nodi a riposo: singolo drawImage senza save/restore/translate
    if (
      sprite &&
      variant === 'idle' &&
      !dimmed &&
      softAlpha >= 0.999 &&
      scaleX === 1 &&
      scaleY === 1
    ) {
      ctx.drawImage(
        sprite.canvas,
        x - sprite.halfCss,
        y - sprite.halfCss,
        sprite.sizeCss,
        sprite.sizeCss
      );
      return;
    }

    const spec = getTypeSpec(node.type);
    const boostScale = isSelected ? 1.09 : isArmed ? 1.07 : isLoopTarget || isBlastTarget ? 1.05 : 1;

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scaleX * boostScale, scaleY * boostScale);
    if (dimmed) ctx.globalAlpha = 0.36;
    else if (softAlpha < 0.999) ctx.globalAlpha = softAlpha;

    if (isArmed || isLoopTarget || isBlastTarget) {
      const pulse = 1 + Math.sin(now * 0.011) * 0.06;
      ctx.strokeStyle = isArmed
        ? CONFIG.colors.armedStroke
        : isLoopTarget
          ? rgba(cfg.juice.loopGlow, 0.85)
          : rgba(cfg.juice.novaCore, 0.78);
      ctx.lineWidth = 2;
      traceNodeShape(ctx, spec.shape, r * 1.24 * pulse);
      ctx.stroke();
    } else if (highTensionAura) {
      const auraAlpha = cfg.chainEscalation?.live?.tier2NodeAuraAlpha ?? 0.48;
      if (auraAlpha > 0.01) {
        const pulse = 1 + Math.sin(now * 0.014 + (node.col + node.row) * 0.4) * 0.05;
        ctx.strokeStyle = rgba(spec.stroke, auraAlpha);
        ctx.lineWidth = 1.65;
        traceNodeShape(ctx, spec.shape, r * 1.24 * pulse);
        ctx.stroke();
      }
    }

    if (sprite) {
      ctx.drawImage(
        sprite.canvas,
        -sprite.halfCss,
        -sprite.halfCss,
        sprite.sizeCss,
        sprite.sizeCss
      );
    }

    ctx.restore();
  }

  function drawChainPreviewPill(ctx, layout, state, cfg) {
    const chain = state.activeChain;
    const isShuffle = state.lastShuffleAt !== null && state.now - state.lastShuffleAt < 900;
    const banner = state.statusBanner;
    const showBanner = banner && state.now - banner.startedAt < banner.durationMs;

    let text = null;
    let accent = CONFIG.colors.hudPrimary;

    if (chain && chain.length >= 2) {
      const blastCount = state.specialPreview?.blastNodeIds?.size || 0;
      const totalEstimate = Math.max(chain.length, blastCount);
      const hasPrism = chain.some((n) => n.special === 'prism');
      const hasNova = chain.some((n) => n.special === 'nova');
      const hasBeam = chain.some((n) => n.special === 'beam');
      const hasSpark = chain.some((n) => n.special === 'spark');
      const impactTriggered = Boolean(state.specialPreview?.impactTriggered);
      const surgeArmed = Boolean(state.activeBuffs?.surge);
      const surgePrefix = surgeArmed ? 'SURGE ×2 · ' : '';
      const lastNormal = [...chain].reverse().find((n) => !n.special);
      const spec = getTypeSpec(lastNormal?.type ?? 0, lastNormal ? null : chain[0].special);

      if (state.isLoopClosed) {
        const count =
          cfg.rules.loopMode === 'clear-color'
            ? Math.max(state.loopPreviewCount || chain.length, totalEstimate)
            : totalEstimate;
        const clearPrismTag =
          cfg.noRefill && cfg.clear.prismOnLoop && !hasPrism && state.canEarnClearPrism
            ? ' · +PRISM!'
            : '';
        text =
          cfg.rules.loopMode === 'clear-color'
            ? `${surgePrefix}LOOP · ×${count} ${spec.name.toUpperCase()}`
            : `LOOP BONUS · ×${count}${clearPrismTag}`;
        accent = surgeArmed
          ? cfg.juice.surgeColor || '#fb7185'
          : clearPrismTag
            ? cfg.juice.prismColor
            : cfg.juice.loopGlow;
      } else if (impactTriggered) {
        text = `${surgePrefix}IMPATTO 3×3 · ×${totalEstimate}`;
        accent = surgeArmed
          ? cfg.juice.surgeColor || '#fb7185'
          : cfg.juice.impactColor || '#facc15';
      } else if (hasNova || hasBeam || hasSpark) {
        const tags = [];
        if (hasNova) tags.push(state.specialPreview?.novaOvercharged ? 'NOVA+' : 'NOVA');
        if (hasBeam) tags.push(state.specialPreview?.beamOvercharged ? 'BEAM+' : 'BEAM');
        if (hasSpark) tags.push('ARCO');
        text = `${surgePrefix}${tags.join(' + ')} · ×${totalEstimate}`;
        accent = surgeArmed
          ? cfg.juice.surgeColor || '#fb7185'
          : hasSpark && !hasNova && !hasBeam
            ? cfg.juice.sparkColor || '#a3e635'
            : hasNova
              ? cfg.juice.novaCore
              : cfg.juice.beamCore;
      } else if (hasPrism) {
        text = `${surgePrefix}PRISM · CATENA ×${chain.length}`;
        accent = surgeArmed ? cfg.juice.surgeColor || '#fb7185' : cfg.juice.prismColor;
      } else {
        const monsterTag =
          !cfg.noRefill && chain.length >= (cfg.moves.monsterChainBonusMovesAt || 10)
            ? ' · +1 MOSSA!'
            : '';
        const clearPrismMin = cfg.clear.prismMinChainLength ?? 6;
        const clearPrismTag =
          cfg.noRefill &&
          clearPrismMin > 0 &&
          chain.length >= clearPrismMin &&
          state.canEarnClearPrism
            ? ' · +PRISM!'
            : '';
        text = `${surgePrefix}CATENA ×${chain.length}${monsterTag || clearPrismTag}`;
        accent = surgeArmed
          ? cfg.juice.surgeColor || '#fb7185'
          : monsterTag
            ? CONFIG.colors.uiSuccess
            : clearPrismTag
              ? cfg.juice.prismColor
              : spec.stroke;
      }
    } else if (showBanner) {
      text = banner.text;
      accent = banner.color || CONFIG.colors.uiSuccess;
    } else if (isShuffle) {
      text = 'RIMESCOLATO';
      accent = CONFIG.colors.uiAccent;
    } else if (state.activeBuffs?.surge || state.activeBuffs?.impact) {
      if (state.activeBuffs.surge && state.activeBuffs.impact) {
        text = 'SURGE ×2 · IMPATTO 3×3 PRONTI';
        accent = cfg.juice.surgeColor || '#fb7185';
      } else if (state.activeBuffs.surge) {
        text = 'SURGE ×2 PRONTO · PROSSIMA CATENA';
        accent = cfg.juice.surgeColor || '#fb7185';
      } else {
        text = 'IMPATTO 3×3 PRONTO · CATENA 4+';
        accent = cfg.juice.impactColor || '#facc15';
      }
    }

    if (!text) return;

    const esc = cfg.chainEscalation;
    const escLive = Boolean(esc?.enabled && esc.liveVisual);
    const liveTier = chain && chain.length >= 2 ? state.liveEscalationTier || 0 : 0;
    if (escLive && liveTier >= 1) {
      const marker = liveTier >= 2 ? '✦ ' : '◆ ';
      text = `${marker}${text}`;
    }

    let pillScale = 1;
    const tp = state.thresholdPulse;
    if (escLive && tp && chain && chain.length >= 2) {
      const bumpDur = esc.live?.pillBumpDurationMs ?? 220;
      const age = state.now - tp.startedAt;
      if (age >= 0 && age < bumpDur) {
        const t = age / bumpDur;
        const targetScale =
          tp.tier >= 2
            ? (esc.live?.pillBumpScaleTier2 ?? 1.18)
            : (esc.live?.pillBumpScaleTier1 ?? 1.1);
        pillScale = 1 + (targetScale - 1) * Math.sin(t * Math.PI) * (1 - t * 0.25);
      }
    }

    const pillY = layout.boardY - 16;
    const cx = layout.boardX + layout.boardW / 2;

    ctx.save();
    ctx.translate(cx, pillY);
    if (pillScale !== 1) {
      ctx.scale(pillScale, pillScale);
    }
    ctx.font = '700 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = accent;
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }

  function renderWorld(ctx, metrics, state, visualNow) {
    const cfg = getConfig();
    const layout = getLayout(metrics);
    const dpr = metrics.dpr || 1;

    ensureSpriteBucket(layout, dpr, cfg);
    drawBoardFrame(ctx, layout, cfg, dpr);

    if (state.phase === 'menu' || !state.grid) {
      return;
    }

    const activeChain = state.activeChain || [];
    selectedIdsScratch.clear();
    for (let i = 0; i < activeChain.length; i += 1) {
      selectedIdsScratch.add(activeChain[i].id);
    }
    const armedId = state.armedNodeId ?? null;
    const preview = state.specialPreview || null;
    const blastIds = preview?.blastNodeIds || null;
    const beamAnglesById = preview?.beamAnglesById || null;
    const liveEscalationTier = state.liveEscalationTier || 0;
    const esc = cfg.chainEscalation;
    const escLiveEnabled = Boolean(esc?.enabled && esc.liveVisual);
    const tier2SoftAlpha =
      escLiveEnabled && liveEscalationTier >= 2
        ? (esc.live?.tier2NonChainNodeAlpha ?? 0.85)
        : 1;

    const loopClearType =
      state.isLoopClosed && cfg.rules.loopMode === 'clear-color' && activeChain.length > 0
        ? state.loopTargetType
        : null;

    const grid = state.grid;
    const bounceDur = cfg.animation.landingBounceDurationMs ?? 145;
    const selectDur = cfg.animation.selectPulseDurationMs ?? 150;
    const spawnDur = cfg.animation.specialSpawnDurationMs ?? 340;
    const shuffleDur = cfg.animation.shuffleDurationMs ?? 280;

    // Classifica in una sola passata: nodi in movimento/animazione vs nodi statici cachabili,
    // e verifica se serve lo scissor clip rettangolare (solo per nodi sopra il bordo o raggi Beam)
    let anyFallingOrSliding = false;
    let needsClip =
      (preview?.beamRays?.length || 0) > 0 || (state.beamFlashes?.length || 0) > 0;
    dynamicNodesScratch.length = 0;

    let staticHash1 = 2166136261;
    let staticHash2 = 0;
    let staticCount = 0;

    for (let r = 0; r < grid.length; r += 1) {
      const row = grid[r];
      for (let c = 0; c < row.length; c += 1) {
        const node = row[c];
        if (!node || node.popped) continue;

        if (node.falling || node.sliding) {
          anyFallingOrSliding = true;
          if (node.visualY < 0.25) {
            needsClip = true;
          }
          dynamicNodesScratch.push(node);
          continue;
        }

        const isSelected = selectedIdsScratch.has(node.id);
        const isArmed = armedId !== null && node.id === armedId;
        const isLoopTarget = loopClearType !== null && !node.special && node.type === loopClearType;
        const isBlastTarget = Boolean(blastIds && blastIds.has(node.id) && !isSelected);
        const hasNodeAnim =
          (node.squashAt !== null && visualNow - node.squashAt < bounceDur) ||
          (node.selectedAt !== null && visualNow - node.selectedAt < selectDur) ||
          (node.specialSpawnAt !== null && visualNow - node.specialSpawnAt < spawnDur) ||
          (node.shuffleAt !== null && visualNow - node.shuffleAt < shuffleDur);

        if (node.special || isSelected || isArmed || isLoopTarget || isBlastTarget || hasNodeAnim) {
          dynamicNodesScratch.push(node);
          continue;
        }

        staticCount += 1;
        // Hash veloce a 2 accumulatori su (row, col, type) per invalidazione 100% esatta del layer statico
        const cellCode = ((r * 16 + c) << 4) | (node.type & 0x0f);
        staticHash1 = Math.imul(staticHash1 ^ cellCode, 16777619);
        staticHash2 = (staticHash2 * 31 + node.id) | 0;
      }
    }

    // Clip rettangolare hardware scissor SOLO quando necessario (mai rounded-rect clip stencil!)
    if (needsClip) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(layout.boardX, layout.boardY, layout.boardW, layout.boardH);
      ctx.clip();
    }

    // 1. Scie laser Beam + scariche elettriche Arco (anteprima durante drag e flash allo sparo)
    if (preview?.beamRays?.length > 0) {
      drawBeamRays(ctx, layout, preview.beamRays, cfg, { isPreview: true, now: visualNow });
    }
    if (state.beamFlashes?.length > 0) {
      drawBeamRays(ctx, layout, state.beamFlashes, cfg, { isPreview: false, now: visualNow });
    }
    if (preview?.sparkArcs?.length > 0) {
      drawSparkArcs(ctx, layout, preview.sparkArcs, cfg, { isPreview: true, now: visualNow });
    }
    if (state.sparkFlashes?.length > 0) {
      drawSparkArcs(ctx, layout, state.sparkFlashes, cfg, { isPreview: false, now: visualNow });
    }

    // 2. Linea di collegamento catena
    drawChainLine(
      ctx,
      layout,
      activeChain,
      Boolean(state.isLoopClosed),
      cfg.juice.loopGlow,
      state.dragPointerPx,
      visualNow,
      liveEscalationTier,
      cfg
    );

    // 3. Layer dei nodi statici: durante drag e idle-ambient blitta tutti i ~45-55 nodi fermi in 1 solo drawImage
    const staticAlpha = loopClearType !== null ? 0.36 : tier2SoftAlpha;
    const useStaticLayer = !anyFallingOrSliding && staticCount >= 6 && typeof document !== 'undefined';

    if (useStaticLayer) {
      const staticKey = `${boardCache.key}|${spriteBucketKey}|${staticCount}|${staticHash1}|${staticHash2}|${staticAlpha.toFixed(2)}`;
      if (staticNodesCache.key !== staticKey || !staticNodesCache.canvas) {
        const physW = Math.max(1, Math.ceil(layout.boardW * dpr));
        const physH = Math.max(1, Math.ceil(layout.boardH * dpr));
        if (
          !staticNodesCache.canvas ||
          staticNodesCache.canvas.width !== physW ||
          staticNodesCache.canvas.height !== physH
        ) {
          staticNodesCache.canvas = createOffscreenCanvas(physW, physH);
          staticNodesCache.ctx = staticNodesCache.canvas
            ? staticNodesCache.canvas.getContext('2d')
            : null;
        }
        const sctx = staticNodesCache.ctx;
        if (sctx) {
          sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          sctx.clearRect(0, 0, layout.boardW, layout.boardH);
          const padX = layout.gridX - layout.boardX;
          const padY = layout.gridY - layout.boardY;
          const r = layout.nodeRadius;
          if (staticAlpha < 0.999) {
            sctx.globalAlpha = staticAlpha;
          }
          for (let rowIdx = 0; rowIdx < grid.length; rowIdx += 1) {
            const row = grid[rowIdx];
            for (let colIdx = 0; colIdx < row.length; colIdx += 1) {
              const node = row[colIdx];
              if (!node || node.popped || node.special || node.falling || node.sliding) continue;
              if (
                selectedIdsScratch.has(node.id) ||
                (armedId !== null && node.id === armedId) ||
                (loopClearType !== null && node.type === loopClearType) ||
                (blastIds && blastIds.has(node.id))
              ) {
                continue;
              }
              if (
                (node.squashAt !== null && visualNow - node.squashAt < bounceDur) ||
                (node.selectedAt !== null && visualNow - node.selectedAt < selectDur) ||
                (node.specialSpawnAt !== null && visualNow - node.specialSpawnAt < spawnDur) ||
                (node.shuffleAt !== null && visualNow - node.shuffleAt < shuffleDur)
              ) {
                continue;
              }
              const sprite = getNormalNodeSprite(node.type, 'idle', r, dpr, cfg);
              if (sprite) {
                const cx = padX + (colIdx + 0.5) * layout.cellSize;
                const cy = padY + (rowIdx + 0.5) * layout.cellSize;
                sctx.drawImage(
                  sprite.canvas,
                  cx - sprite.halfCss,
                  cy - sprite.halfCss,
                  sprite.sizeCss,
                  sprite.sizeCss
                );
              }
            }
          }
          sctx.globalAlpha = 1;
          staticNodesCache.key = staticKey;
        }
      }

      if (staticNodesCache.canvas) {
        ctx.drawImage(
          staticNodesCache.canvas,
          layout.boardX,
          layout.boardY,
          layout.boardW,
          layout.boardH
        );
      }

      // Disegna live SOLO i nodi dinamici (selezionati, speciali, armati, animati)
      for (let i = 0; i < dynamicNodesScratch.length; i += 1) {
        const node = dynamicNodesScratch[i];
        const isSelected = selectedIdsScratch.has(node.id);
        const isArmed = armedId !== null && node.id === armedId;
        const isLoopTarget = loopClearType !== null && !node.special && node.type === loopClearType;
        const isBlastTarget = Boolean(blastIds && blastIds.has(node.id) && !isSelected);
        const dimmed = loopClearType !== null && !isLoopTarget && !isSelected && !isBlastTarget;
        const softAlpha =
          !dimmed && !isSelected && !isBlastTarget && !isLoopTarget ? tier2SoftAlpha : 1;
        const highTensionAura = escLiveEnabled && liveEscalationTier >= 2 && isSelected;
        const beamAngleRad = beamAnglesById ? beamAnglesById.get(node.id) : undefined;
        const beamCross = Boolean(preview?.beamOvercharged);

        drawNode(ctx, node, layout, visualNow, cfg, dpr, {
          isSelected,
          isArmed,
          isLoopTarget,
          isBlastTarget,
          dimmed,
          softAlpha,
          highTensionAura,
          beamAngleRad,
          beamCross,
        });
      }
    } else {
      // Caduta gravitazionale / ambiente headless: disegna tutti i nodi direttamente con sprite snelli
      for (let r = 0; r < grid.length; r += 1) {
        const row = grid[r];
        for (let c = 0; c < row.length; c += 1) {
          const node = row[c];
          if (!node || node.popped) continue;

          const isSelected = selectedIdsScratch.has(node.id);
          const isArmed = armedId !== null && node.id === armedId;
          const isLoopTarget = loopClearType !== null && !node.special && node.type === loopClearType;
          const isBlastTarget = Boolean(blastIds && blastIds.has(node.id) && !isSelected);
          const dimmed = loopClearType !== null && !isLoopTarget && !isSelected && !isBlastTarget;
          const softAlpha =
            !dimmed && !isSelected && !isBlastTarget && !isLoopTarget ? tier2SoftAlpha : 1;
          const highTensionAura = escLiveEnabled && liveEscalationTier >= 2 && isSelected;
          const beamAngleRad = beamAnglesById ? beamAnglesById.get(node.id) : undefined;
          const beamCross = Boolean(preview?.beamOvercharged);

          drawNode(ctx, node, layout, visualNow, cfg, dpr, {
            isSelected,
            isArmed,
            isLoopTarget,
            isBlastTarget,
            dimmed,
            softAlpha,
            highTensionAura,
            beamAngleRad,
            beamCross,
          });
        }
      }
    }

    if (preview?.impactTriggered && preview.impactCenter) {
      drawImpactReticle(ctx, layout, preview.impactCenter, cfg, visualNow);
    }

    if (needsClip) {
      ctx.restore();
    }

    // 4. Effetti perimetrali sul frame della griglia (tensione live + pulse soglia + flash release)
    drawBoardEscalationFrame(ctx, layout, state, cfg, visualNow);

    drawChainPreviewPill(ctx, layout, { ...state, now: visualNow }, cfg);
  }

  return {
    getLayout,
    cellCenterPx,
    cellToNormalized,
    getTypeSpec,
    getEffectRadius(metrics) {
      return getLayout(metrics).nodeRadius;
    },
    getEffectPalette(snapshot) {
      if (snapshot?.fill && snapshot?.stroke) {
        return { fill: snapshot.fill, stroke: snapshot.stroke };
      }
      const spec = getTypeSpec(snapshot?.type ?? 0, snapshot?.special || null);
      return { fill: spec.fill, stroke: spec.stroke };
    },
    renderWorld,
  };
}
