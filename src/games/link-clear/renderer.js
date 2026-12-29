import { CONFIG } from '../../config.js';

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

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

/**
 * Traccia un poligono regolare con angoli leggermente arrotondati centrato in (0, 0).
 */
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

    if (i === 0) {
      ctx.moveTo(p1x, p1y);
    } else {
      ctx.lineTo(p1x, p1y);
    }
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
    // Leggero spostamento ottico verso il basso per centrare visivamente il triangolo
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
 * disegna il frame dark-glass della griglia, i nodi neon (forma + colore) con
 * animazioni di caduta/squash elastico, la linea di catena live e il preview dei Loop.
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

  function getTypeSpec(typeIndex) {
    const cfg = getConfig();
    return cfg.types[typeIndex % cfg.types.length] || cfg.types[0];
  }

  function computeNodeTransform(node, now, cfg) {
    let scaleX = 1;
    let scaleY = 1;

    // 1. Micro-squash elastico all'atterraggio (oscillazione smorzata su dt virtuale)
    if (node.squashAt !== null) {
      const age = now - node.squashAt;
      const dur = cfg.animation.landingBounceDurationMs ?? 145;
      if (age >= 0 && age < dur) {
        const t = age / dur;
        // Primo picco di schiacciamento seguito da lieve rebound verticale
        const env = Math.exp(-4.2 * t) * Math.sin(t * Math.PI * 1.5);
        const ampX = (cfg.animation.landingSquashX ?? 1.16) - 1;
        const ampY = 1 - (cfg.animation.landingSquashY ?? 0.84);
        scaleX *= 1 + ampX * env;
        scaleY *= 1 - ampY * env;
      }
    }

    // 2. Micro-pulse elastico quando il nodo entra nella catena o viene armato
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

    // 3. Micro-hop su shuffle deadlock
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

    // Micro-puntini discreti al centro di ogni cella per dare ritmo visivo alla griglia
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

  function drawChainLine(ctx, layout, chain, isLoopClosed, loopColor, pointerPx, now) {
    if (!chain || chain.length === 0) return;

    const firstSpec = getTypeSpec(chain[0].type);
    const strokeHex = isLoopClosed ? loopColor : firstSpec.stroke;
    const pts = chain.map((node) => cellCenterPx(node.visualX ?? node.col, node.visualY, layout));

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (pts.length >= 2) {
      // Traccia glow esterna
      ctx.save();
      ctx.shadowColor = strokeHex;
      ctx.shadowBlur = isLoopClosed ? 18 : 12;
      ctx.strokeStyle = rgba(strokeHex, isLoopClosed ? 0.52 : 0.34);
      ctx.lineWidth = Math.max(6, layout.nodeRadius * 0.58);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i += 1) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
      ctx.stroke();
      ctx.restore();

      // Core luminoso centrale
      ctx.strokeStyle = isLoopClosed ? '#ffffff' : rgba(strokeHex, 0.92);
      ctx.lineWidth = Math.max(2.6, layout.nodeRadius * 0.22);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i += 1) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
      ctx.stroke();
    }

    // Filo elastico morbido dall'ultimo nodo verso il dito mentre si trascina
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
        grad.addColorStop(0, rgba(strokeHex, 0.72));
        grad.addColorStop(1, rgba(strokeHex, 0.12));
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
      const px = pts[segIdx].x + (pts[segIdx + 1].x - pts[segIdx].x) * localT;
      const py = pts[segIdx].y + (pts[segIdx + 1].y - pts[segIdx].y) * localT;

      ctx.save();
      ctx.shadowColor = strokeHex;
      ctx.shadowBlur = 10;
      ctx.fillStyle = rgba('#ffffff', Math.sin(flowT * Math.PI) * 0.88);
      ctx.beginPath();
      ctx.arc(px, py, Math.max(2.5, layout.nodeRadius * 0.18), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
  }

  function drawNode(ctx, node, layout, now, cfg, { isSelected, isArmed, isLoopTarget, dimmed }) {
    const spec = getTypeSpec(node.type);
    const { x, y } = cellCenterPx(node.visualX ?? node.col, node.visualY, layout);
    const { scaleX, scaleY } = computeNodeTransform(node, now, cfg);
    const r = layout.nodeRadius;
    const st = CONFIG.target.style || {};

    const highlight = isSelected || isArmed || isLoopTarget;
    const color = isLoopTarget && !isSelected ? cfg.juice.loopGlow : spec.stroke;
    const boostScale = isSelected ? 1.09 : isArmed ? 1.07 : isLoopTarget ? 1.05 : 1;

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scaleX * boostScale, scaleY * boostScale);
    ctx.globalAlpha = dimmed ? 0.36 : 1;

    // 1. Halo esterno quando armato (tap-tap) o target di un Loop chiuso
    if (isArmed || isLoopTarget) {
      const pulse = 1 + Math.sin(now * 0.011) * 0.06;
      ctx.save();
      ctx.strokeStyle = isArmed
        ? CONFIG.colors.armedStroke
        : rgba(cfg.juice.loopGlow, 0.85);
      ctx.lineWidth = 2;
      traceNodeShape(ctx, spec.shape, r * 1.24 * pulse);
      ctx.stroke();
      ctx.restore();
    }

    // 2. Glow neon coerente con il Target Lab
    const glowBlur = highlight ? Math.max(14, (st.glowBlurPx ?? 18) * 0.85) : Math.min(11, (st.glowBlurPx ?? 14) * 0.52);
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

    // 3. Riempimento radial-rim (stessa identità visiva di ThumbPulse Classic)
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

    // 4. Bordo nitido
    traceNodeShape(ctx, spec.shape, r);
    ctx.lineWidth = highlight ? 2.75 : 2.15;
    ctx.strokeStyle = isSelected ? '#ffffff' : color;
    ctx.stroke();

    // 5. Micro-nucleo interno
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
      const count = state.isLoopClosed && cfg.rules.loopMode === 'clear-color'
        ? state.loopPreviewCount || chain.length
        : chain.length;
      const spec = getTypeSpec(chain[0].type);
      if (state.isLoopClosed) {
        text = cfg.rules.loopMode === 'clear-color'
          ? `LOOP · ×${count} ${spec.name.toUpperCase()}`
          : `LOOP BONUS · ×${count}`;
        accent = cfg.juice.loopGlow;
      } else {
        text = `CATENA ×${count}`;
        accent = spec.stroke;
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
    const loopClearType =
      state.isLoopClosed && cfg.rules.loopMode === 'clear-color' && activeChain.length > 0
        ? activeChain[0].type
        : null;

    // Clip al frame della griglia così i nodi di refill entrano morbidi dal bordo superiore
    ctx.save();
    traceRoundedRect(ctx, layout.boardX, layout.boardY, layout.boardW, layout.boardH, 22);
    ctx.clip();

    drawChainLine(
      ctx,
      layout,
      activeChain,
      Boolean(state.isLoopClosed),
      cfg.juice.loopGlow,
      state.dragPointerPx,
      visualNow
    );

    const grid = state.grid;
    for (let r = 0; r < grid.length; r += 1) {
      const row = grid[r];
      for (let c = 0; c < row.length; c += 1) {
        const node = row[c];
        if (!node || node.popped) continue;

        const isSelected = selectedIds.has(node.id);
        const isArmed = armedId !== null && node.id === armedId;
        const isLoopTarget = loopClearType !== null && node.type === loopClearType;
        const dimmed = loopClearType !== null && !isLoopTarget;

        drawNode(ctx, node, layout, visualNow, cfg, {
          isSelected,
          isArmed,
          isLoopTarget,
          dimmed,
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
      const spec = getTypeSpec(snapshot?.type ?? 0);
      return { fill: spec.fill, stroke: spec.stroke };
    },
    renderWorld,
  };
}
