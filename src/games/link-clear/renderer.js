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

    return { scaleX, scaleY };
  }

  function drawBoardFrame(ctx, layout, cfg) {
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

      ctx.save();
      ctx.globalAlpha = alpha * 0.52;
      ctx.shadowColor = outerColor;
      ctx.shadowBlur = isPreview ? 12 : 20;
      ctx.strokeStyle = outerColor;
      ctx.lineWidth = Math.max(8, layout.nodeRadius * 0.95 * widthMul);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      ctx.globalAlpha = alpha * 0.95;
      ctx.shadowBlur = 0;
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

  function getChainSegmentColor(nodeA, nodeB, isLoopClosed, loopColor) {
    if (isLoopClosed) return loopColor;
    if (nodeB && !nodeB.special) return getTypeSpec(nodeB.type).stroke;
    if (nodeA && !nodeA.special) return getTypeSpec(nodeA.type).stroke;
    return getTypeSpec(0, nodeB?.special || nodeA?.special).stroke;
  }

  function drawChainLine(ctx, layout, chain, isLoopClosed, loopColor, pointerPx, now) {
    if (!chain || chain.length === 0) return;

    const pts = chain.map((node) => cellCenterPx(node.visualX ?? node.col, node.visualY, layout));
    const tailNode = chain[chain.length - 1];
    const tailColor = isLoopClosed
      ? loopColor
      : getTypeSpec(tailNode.type, tailNode.special).stroke;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (pts.length >= 2) {
      // Disegna segmento per segmento così l'attraversamento di un Prism sfuma dal vecchio al nuovo colore!
      for (let i = 0; i < pts.length - 1; i += 1) {
        const pA = pts[i];
        const pB = pts[i + 1];
        const cA = isLoopClosed
          ? loopColor
          : getTypeSpec(chain[i].type, chain[i].special).stroke;
        const cB = getChainSegmentColor(chain[i], chain[i + 1], isLoopClosed, loopColor);

        const grad = ctx.createLinearGradient(pA.x, pA.y, pB.x, pB.y);
        grad.addColorStop(0, rgba(cA, isLoopClosed ? 0.56 : 0.42));
        grad.addColorStop(1, rgba(cB, isLoopClosed ? 0.56 : 0.42));

        ctx.save();
        ctx.shadowColor = cB;
        ctx.shadowBlur = isLoopClosed ? 18 : 11;
        ctx.strokeStyle = grad;
        ctx.lineWidth = Math.max(6, layout.nodeRadius * 0.58);
        ctx.beginPath();
        ctx.moveTo(pA.x, pA.y);
        ctx.lineTo(pB.x, pB.y);
        ctx.stroke();
        ctx.restore();

        const coreGrad = ctx.createLinearGradient(pA.x, pA.y, pB.x, pB.y);
        coreGrad.addColorStop(0, isLoopClosed ? '#ffffff' : rgba(cA, 0.94));
        coreGrad.addColorStop(1, isLoopClosed ? '#ffffff' : rgba(cB, 0.94));
        ctx.strokeStyle = coreGrad;
        ctx.lineWidth = Math.max(2.6, layout.nodeRadius * 0.22);
        ctx.beginPath();
        ctx.moveTo(pA.x, pA.y);
        ctx.lineTo(pB.x, pB.y);
        ctx.stroke();
      }
    }

    // Filo elastico morbido dall'ultimo nodo verso il dito
    if (pointerPx && !isLoopClosed && pts.length >= 1) {
      const last = pts[pts.length - 1];
      const dx = pointerPx.x - last.x;
      const dy = pointerPx.y - last.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 4) {
        const clamped = Math.min(dist, layout.cellSize * 1.15);
        const ex = last.x + (dx / dist) * clamped;
        const ey = last.y + (dy / dist) * clamped;
        const grad = ctx.createLinearGradient(last.x, last.y, ex, ey);
        grad.addColorStop(0, rgba(tailColor, 0.72));
        grad.addColorStop(1, rgba(tailColor, 0.12));
        ctx.strokeStyle = grad;
        ctx.lineWidth = Math.max(2.2, layout.nodeRadius * 0.2);
        ctx.beginPath();
        ctx.moveTo(last.x, last.y);
        ctx.lineTo(ex, ey);
        ctx.stroke();
      }
    }

    // Impulso luminoso che scorre lungo la catena selezionata
    if (pts.length >= 2) {
      const cycle = 0.85;
      const flowT = ((now / 1000) % cycle) / cycle;
      const segFloat = flowT * (pts.length - 1);
      const segIdx = Math.min(pts.length - 2, Math.floor(segFloat));
      const localT = segFloat - segIdx;
      const pA = pts[segIdx];
      const pB = pts[segIdx + 1];
      const px = pA.x + (pB.x - pA.x) * localT;
      const py = pA.y + (pB.y - pA.y) * localT;

      ctx.save();
      ctx.shadowColor = tailColor;
      ctx.shadowBlur = 10;
      ctx.fillStyle = rgba('#ffffff', Math.sin(flowT * Math.PI) * 0.88);
      ctx.beginPath();
      ctx.arc(px, py, Math.max(2.5, layout.nodeRadius * 0.18), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
  }

  /** Disegna i 3 nodi speciali con iconografia neon inconfondibile stile ThumbPulse. */
  function drawSpecialNode(ctx, node, layout, now, cfg, { isSelected, isArmed, beamAngleRad }) {
    const { x, y } = cellCenterPx(node.visualX ?? node.col, node.visualY, layout);
    const { scaleX, scaleY } = computeNodeTransform(node, now, cfg);
    const r = layout.nodeRadius;
    const boost = isSelected ? 1.12 : isArmed ? 1.08 : 1.02;

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scaleX * boost, scaleY * boost);

    if (node.special === 'nova') {
      const outer = cfg.juice.novaColor || '#fb923c';
      const core = cfg.juice.novaCore || '#fef08a';
      const pulse = 1 + Math.sin(now * 0.0085) * 0.07;

      // Doppio anello pulsante (stile Pulse)
      ctx.save();
      ctx.strokeStyle = rgba(core, isSelected ? 0.9 : 0.52);
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.18 * pulse, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Corpo glow radiale caldo
      ctx.save();
      ctx.shadowColor = outer;
      ctx.shadowBlur = isSelected ? 22 : 14;
      const g = ctx.createRadialGradient(0, 0, r * 0.1, 0, 0, r);
      g.addColorStop(0, rgba(core, 0.72));
      g.addColorStop(0.55, rgba(outer, 0.45));
      g.addColorStop(1, rgba(outer, 0.85));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 2.6;
      ctx.strokeStyle = isSelected ? '#ffffff' : core;
      ctx.stroke();
      ctx.restore();

      // 8 micro-raggi radiali (3×3 blast cue)
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.9;
      ctx.lineCap = 'round';
      for (let i = 0; i < 8; i += 1) {
        const a = (i * Math.PI) / 4;
        const innerR = r * 0.28;
        const outerR = i % 2 === 0 ? r * 0.64 : r * 0.5;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * innerR, Math.sin(a) * innerR);
        ctx.lineTo(Math.cos(a) * outerR, Math.sin(a) * outerR);
        ctx.stroke();
      }
    } else if (node.special === 'prism') {
      const rot = (now * 0.0014) % (Math.PI * 2);
      const gx = Math.cos(rot) * r;
      const gy = Math.sin(rot) * r;
      const grad = ctx.createLinearGradient(-gx, -gy, gx, gy);
      grad.addColorStop(0, '#38bdf8');
      grad.addColorStop(0.35, '#e879f9');
      grad.addColorStop(0.7, '#facc15');
      grad.addColorStop(1, '#34d399');

      // Halo prismatico rotante
      ctx.save();
      ctx.shadowColor = '#e879f9';
      ctx.shadowBlur = isSelected ? 22 : 14;
      traceRoundedPolygon(ctx, 6, r * 1.08, -Math.PI / 2, 0.16);
      ctx.fillStyle = grad;
      ctx.globalAlpha = isSelected ? 0.52 : 0.34;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.lineWidth = 2.8;
      ctx.strokeStyle = isSelected ? '#ffffff' : grad;
      ctx.stroke();
      ctx.restore();

      // Diamante bianco interno
      ctx.save();
      traceRoundedPolygon(ctx, 4, r * 0.52, -Math.PI / 2 + Math.sin(now * 0.003) * 0.12, 0.15);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.fill();
      ctx.restore();
    } else if (node.special === 'beam') {
      const outer = cfg.juice.beamColor || '#38bdf8';
      const core = cfg.juice.beamCore || '#e0f2fe';
      const hasLiveAxis = typeof beamAngleRad === 'number';
      const rotAngle = hasLiveAxis ? beamAngleRad : 0;

      ctx.save();
      ctx.shadowColor = outer;
      ctx.shadowBlur = isSelected ? 22 : 14;
      const g = ctx.createRadialGradient(0, 0, r * 0.1, 0, 0, r);
      g.addColorStop(0, rgba(core, 0.62));
      g.addColorStop(0.65, rgba(outer, 0.36));
      g.addColorStop(1, rgba(outer, 0.78));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 2.6;
      ctx.strokeStyle = isSelected ? '#ffffff' : core;
      ctx.stroke();
      ctx.restore();

      // Icona bidirezionale: se agganciato ruota lungo la direzione esatta del laser!
      ctx.save();
      ctx.rotate(rotAngle);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.3;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const span = r * 0.56;
      const chev = r * 0.24;

      // Linea centrale + punte opposte (← →)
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

      // Se non ancora agganciato, disegna anche un leggero asse incrociato per indicare "multidirezionale"
      if (!hasLiveAxis) {
        ctx.globalAlpha = 0.45;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(0, -span * 0.78);
        ctx.lineTo(0, span * 0.78);
        ctx.stroke();
      }
      ctx.restore();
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
    { isSelected, isArmed, isLoopTarget, isBlastTarget, dimmed, beamAngleRad }
  ) {
    if (node.special) {
      drawSpecialNode(ctx, node, layout, now, cfg, { isSelected, isArmed, beamAngleRad });
      return;
    }

    const spec = getTypeSpec(node.type);
    const { x, y } = cellCenterPx(node.visualX ?? node.col, node.visualY, layout);
    const { scaleX, scaleY } = computeNodeTransform(node, now, cfg);
    const r = layout.nodeRadius;
    const st = CONFIG.target.style || {};

    const highlight = isSelected || isArmed || isLoopTarget || isBlastTarget;
    const color =
      isLoopTarget && !isSelected
        ? cfg.juice.loopGlow
        : isBlastTarget && !isSelected
          ? cfg.juice.novaCore
          : spec.stroke;
    const boostScale = isSelected ? 1.09 : isArmed ? 1.07 : isLoopTarget || isBlastTarget ? 1.05 : 1;

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scaleX * boostScale, scaleY * boostScale);
    ctx.globalAlpha = dimmed ? 0.36 : 1;

    if (isArmed || isLoopTarget || isBlastTarget) {
      const pulse = 1 + Math.sin(now * 0.011) * 0.06;
      ctx.save();
      ctx.strokeStyle = isArmed
        ? CONFIG.colors.armedStroke
        : isLoopTarget
          ? rgba(cfg.juice.loopGlow, 0.85)
          : rgba(cfg.juice.novaCore, 0.78);
      ctx.lineWidth = 2;
      traceNodeShape(ctx, spec.shape, r * 1.24 * pulse);
      ctx.stroke();
      ctx.restore();
    }

    const glowBlur = highlight
      ? Math.max(14, (st.glowBlurPx ?? 18) * 0.85)
      : Math.min(11, (st.glowBlurPx ?? 14) * 0.52);
    if (glowBlur > 0) {
      ctx.save();
      ctx.shadowColor = rgba(color, highlight ? 0.72 : 0.34);
      ctx.shadowBlur = glowBlur;
      traceNodeShape(ctx, spec.shape, r);
      ctx.strokeStyle = rgba(color, highlight ? 0.92 : 0.55);
      ctx.lineWidth = highlight ? 2.6 : 2.1;
      ctx.stroke();
      ctx.restore();
    }

    const fillAlpha = highlight ? 0.44 : 0.25;
    ctx.save();
    traceNodeShape(ctx, spec.shape, r);
    const grad = ctx.createRadialGradient(0, 0, r * 0.1, 0, 0, r * 1.15);
    grad.addColorStop(0, rgba(spec.stroke, fillAlpha * 0.16));
    grad.addColorStop(0.68, rgba(spec.stroke, fillAlpha * 0.58));
    grad.addColorStop(1, rgba(spec.stroke, Math.min(0.85, fillAlpha * 1.45)));
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();

    traceNodeShape(ctx, spec.shape, r);
    ctx.lineWidth = highlight ? 2.75 : 2.15;
    ctx.strokeStyle = isSelected ? '#ffffff' : color;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, 0, highlight ? Math.max(3, r * 0.2) : Math.max(2, r * 0.13), 0, Math.PI * 2);
    ctx.fillStyle = highlight ? '#ffffff' : rgba(spec.stroke, 0.9);
    ctx.fill();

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
      const lastNormal = [...chain].reverse().find((n) => !n.special);
      const spec = getTypeSpec(lastNormal?.type ?? 0, lastNormal ? null : chain[0].special);

      if (state.isLoopClosed) {
        const count =
          cfg.rules.loopMode === 'clear-color'
            ? Math.max(state.loopPreviewCount || chain.length, totalEstimate)
            : totalEstimate;
        text =
          cfg.rules.loopMode === 'clear-color'
            ? `LOOP · ×${count} ${spec.name.toUpperCase()}`
            : `LOOP BONUS · ×${count}`;
        accent = cfg.juice.loopGlow;
      } else if (hasNova || hasBeam) {
        const tag = hasNova && hasBeam ? 'NOVA + BEAM' : hasNova ? 'NOVA 3×3' : 'BEAM';
        text = `${tag} · ×${totalEstimate}`;
        accent = hasNova ? cfg.juice.novaCore : cfg.juice.beamCore;
      } else if (hasPrism) {
        text = `PRISM · CATENA ×${chain.length}`;
        accent = cfg.juice.prismColor;
      } else {
        const monsterTag =
          !cfg.noRefill && chain.length >= (cfg.moves.monsterChainBonusMovesAt || 10)
            ? ' · +1 MOSSA!'
            : '';
        text = `CATENA ×${chain.length}${monsterTag}`;
        accent = monsterTag ? CONFIG.colors.uiSuccess : spec.stroke;
      }
    } else if (showBanner) {
      text = banner.text;
      accent = banner.color || CONFIG.colors.uiSuccess;
    } else if (isShuffle) {
      text = 'RIMESCOLATO';
      accent = CONFIG.colors.uiAccent;
    }

    if (!text) return;

    const pillY = layout.boardY - 16;
    const cx = layout.boardX + layout.boardW / 2;

    ctx.save();
    ctx.font = '700 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = accent;
    ctx.fillText(text, cx, pillY);
    ctx.restore();
  }

  function renderWorld(ctx, metrics, state, visualNow) {
    const cfg = getConfig();
    const layout = getLayout(metrics);

    drawBoardFrame(ctx, layout, cfg);

    if (state.phase === 'menu' || !state.grid) {
      return;
    }

    const activeChain = state.activeChain || [];
    const selectedIds = new Set(activeChain.map((n) => n.id));
    const armedId = state.armedNodeId ?? null;
    const preview = state.specialPreview || null;
    const blastIds = preview?.blastNodeIds || null;
    const beamAnglesById = preview?.beamAnglesById || null;

    const loopClearType =
      state.isLoopClosed && cfg.rules.loopMode === 'clear-color' && activeChain.length > 0
        ? state.loopTargetType
        : null;

    ctx.save();
    traceRoundedRect(ctx, layout.boardX, layout.boardY, layout.boardW, layout.boardH, 22);
    ctx.clip();

    // 1. Scie laser Beam in anteprima durante il drag + flash laser allo sparo
    if (preview?.beamRays?.length > 0) {
      drawBeamRays(ctx, layout, preview.beamRays, cfg, { isPreview: true, now: visualNow });
    }
    if (state.beamFlashes?.length > 0) {
      drawBeamRays(ctx, layout, state.beamFlashes, cfg, { isPreview: false, now: visualNow });
    }

    // 2. Linea di collegamento catena
    drawChainLine(
      ctx,
      layout,
      activeChain,
      Boolean(state.isLoopClosed),
      cfg.juice.loopGlow,
      state.dragPointerPx,
      visualNow
    );

    // 3. Tutti i nodi (normali e speciali)
    const grid = state.grid;
    for (let r = 0; r < grid.length; r += 1) {
      const row = grid[r];
      for (let c = 0; c < row.length; c += 1) {
        const node = row[c];
        if (!node || node.popped) continue;

        const isSelected = selectedIds.has(node.id);
        const isArmed = armedId !== null && node.id === armedId;
        const isLoopTarget = loopClearType !== null && !node.special && node.type === loopClearType;
        const isBlastTarget = Boolean(blastIds && blastIds.has(node.id) && !isSelected);
        const dimmed =
          loopClearType !== null && !isLoopTarget && !isSelected && !isBlastTarget;
        const beamAngleRad = beamAnglesById ? beamAnglesById.get(node.id) : undefined;

        drawNode(ctx, node, layout, visualNow, cfg, {
          isSelected,
          isArmed,
          isLoopTarget,
          isBlastTarget,
          dimmed,
          beamAngleRad,
        });
      }
    }

    ctx.restore();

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
