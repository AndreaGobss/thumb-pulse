import { CONFIG } from '../../config.js';

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

const rgbCache = new Map();

function hexToRgb(hex) {
  let cached = rgbCache.get(hex);
  if (cached) {
    return cached;
  }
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

function lerpHexColor(hexA, hexB, t) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const k = clamp(t, 0, 1);
  const r = Math.round(a.r + (b.r - a.r) * k);
  const g = Math.round(a.g + (b.g - a.g) * k);
  const bl = Math.round(a.b + (b.b - a.b) * k);
  return (
    '#' +
    r.toString(16).padStart(2, '0') +
    g.toString(16).padStart(2, '0') +
    bl.toString(16).padStart(2, '0')
  );
}

/**
 * World renderer dedicato alla modalità Classic (Zen / Arcade / Hardcore).
 * Disegna comfort zone, collegamenti double-tap, archi burst e tutti i target
 * dentro il contesto già configurato dallo stage condiviso (`core/stage.js`).
 */
export function createClassicRenderer() {
  // Cache offscreen per i corpi dei target circolari e nodi burst (elimina shadowBlur, Bezier ripetuti e radialGradient a 120Hz)
  let targetBucketKey = '';
  const targetSpriteCache = new Map();
  const burstSpriteCache = new Map();
  // Collezioni riusate per azzerare allocazioni di Map/Set per frame
  const doublePairsMap = new Map();
  const burstHeadsMinMap = new Map();
  const burstHeadsSet = new Set();
  const burstChainsMap = new Map();

  function getBurstNodeSprite(radius, dpr, shape, concaveDepth, concaveSmooth, color, isBurstHead) {
    if (typeof document === 'undefined') return null;
    const st = CONFIG.target.style || {};
    const b = CONFIG.burst;
    const headStyle = b.headStyle || 'launch-arrow';
    const key = `${radius.toFixed(1)}|${dpr}|${shape}|${concaveDepth.toFixed(2)}|${concaveSmooth ? 1 : 0}|${color}|${isBurstHead ? 1 : 0}|${headStyle}|${st.fillStyle}|${st.fillAlpha}|${st.glowBlurPx}|${st.glowAlpha}`;
    const cached = burstSpriteCache.get(key);
    if (cached) return cached;

    if (burstSpriteCache.size >= 40) {
      const oldest = burstSpriteCache.keys().next().value;
      if (oldest !== undefined) burstSpriteCache.delete(oldest);
    }

    const glowBlur = st.glowBlurPx ?? 0;
    const glowAlpha = st.glowAlpha ?? 0;
    const pad = Math.ceil(Math.max(10, glowBlur * 0.9 + CONFIG.target.targetBorderWidth + 6));
    const halfCss = Math.ceil(radius * 1.15 + pad);
    const sizeCss = halfCss * 2;

    const off = document.createElement('canvas');
    off.width = Math.max(1, Math.ceil(sizeCss * dpr));
    off.height = Math.max(1, Math.ceil(sizeCss * dpr));
    const sctx = off.getContext('2d');
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    sctx.translate(halfCss, halfCss);

    // 1. Aura esterna (glow stratificato)
    if (glowBlur > 0 && glowAlpha > 0.01) {
      const gAlpha = Math.min(1, glowAlpha * (isBurstHead ? 1.15 : 0.8));
      traceLocalBurstShape(sctx, radius, shape, concaveDepth, concaveSmooth);
      sctx.strokeStyle = rgba(color, gAlpha * 0.24);
      sctx.lineWidth = CONFIG.target.targetBorderWidth + Math.min(14, glowBlur * 0.65);
      sctx.stroke();

      sctx.strokeStyle = rgba(color, gAlpha * 0.42);
      sctx.lineWidth = CONFIG.target.targetBorderWidth + Math.min(7, glowBlur * 0.32);
      sctx.stroke();
    }

    // 2. Riempimento corpo
    const fillAlphaBase = st.fillAlpha ?? 0.26;
    if (fillAlphaBase > 0.005) {
      const fillStyle = st.fillStyle || 'radial-rim';
      const aFill = Math.min(0.65, fillAlphaBase * (isBurstHead ? 1.25 : 1.0));
      sctx.save();
      traceLocalBurstShape(sctx, radius, shape, concaveDepth, concaveSmooth);
      if (fillStyle === 'flat') {
        sctx.fillStyle = rgba(color, aFill);
      } else if (fillStyle === 'radial-center') {
        const g = sctx.createRadialGradient(radius * 0.15, 0, radius * 0.1, 0, 0, radius);
        g.addColorStop(0, rgba(color, Math.min(1, aFill * 1.5)));
        g.addColorStop(1, rgba(color, aFill * 0.35));
        sctx.fillStyle = g;
      } else if (fillStyle === 'radial-rim') {
        const g = sctx.createRadialGradient(0, 0, radius * 0.12, 0, 0, radius);
        g.addColorStop(0, rgba(color, aFill * 0.1));
        g.addColorStop(0.7, rgba(color, aFill * 0.48));
        g.addColorStop(1, rgba(color, Math.min(1, aFill * 1.45)));
        sctx.fillStyle = g;
      } else {
        const g = sctx.createLinearGradient(-radius, 0, radius, 0);
        g.addColorStop(0, rgba(color, aFill * 0.55));
        g.addColorStop(1, rgba(color, Math.min(1, aFill * 1.45)));
        sctx.fillStyle = g;
      }
      sctx.fill();
      sctx.restore();
    }

    // 3. Bordo esterno nitido
    traceLocalBurstShape(sctx, radius, shape, concaveDepth, concaveSmooth);
    sctx.lineWidth = isBurstHead
      ? CONFIG.target.targetBorderWidth + 0.6
      : CONFIG.target.targetBorderWidth;
    sctx.strokeStyle = color;
    sctx.stroke();

    if (st.innerRing) {
      traceLocalBurstShape(
        sctx,
        radius * (st.innerRingRatio ?? 0.76),
        shape,
        concaveDepth * 0.85,
        concaveSmooth
      );
      sctx.lineWidth = 1.2;
      sctx.strokeStyle = rgba(color, st.innerRingAlpha ?? 0.36);
      sctx.stroke();
    }

    // 4. Iconografia interna statica (tranne 'numbered' che dipende da chainIndex)
    const innerShift = shape === 'concave' ? radius * concaveDepth * 0.28 : 0;
    if (isBurstHead && headStyle === 'launch-arrow') {
      const s = radius * 0.32;
      sctx.strokeStyle = '#ffffff';
      sctx.lineWidth = 2.6;
      sctx.lineCap = 'round';
      sctx.lineJoin = 'round';
      sctx.beginPath();
      sctx.moveTo(-s * 0.65, 0);
      sctx.lineTo(s * 0.75, 0);
      sctx.moveTo(s * 0.1, -s * 0.65);
      sctx.lineTo(s * 0.75, 0);
      sctx.lineTo(s * 0.1, s * 0.65);
      sctx.stroke();
    } else if (headStyle !== 'numbered') {
      if (shape === 'chevron-disc') {
        const s = radius * 0.28;
        sctx.strokeStyle = isBurstHead ? '#ffffff' : color;
        sctx.lineWidth = isBurstHead ? 2.6 : 2.1;
        sctx.lineCap = 'round';
        sctx.lineJoin = 'round';
        sctx.beginPath();
        sctx.moveTo(-s * 0.35, -s * 0.85);
        sctx.lineTo(s * 0.55, 0);
        sctx.lineTo(-s * 0.35, s * 0.85);
        sctx.stroke();
      } else {
        const coreSize = st.coreSizePx ?? 2.5;
        const dotR = isBurstHead ? Math.max(4, coreSize * 1.4) : Math.max(2.2, coreSize);
        sctx.beginPath();
        sctx.arc(innerShift, 0, dotR, 0, Math.PI * 2);
        if (st.coreStyle === 'ring' && !isBurstHead) {
          sctx.strokeStyle = color;
          sctx.lineWidth = 1.8;
          sctx.stroke();
        } else {
          sctx.fillStyle = isBurstHead ? '#ffffff' : color;
          sctx.fill();
        }
      }
    }

    const entry = { canvas: off, halfCss, sizeCss };
    burstSpriteCache.set(key, entry);
    return entry;
  }

  function getTargetBodySprite(radius, dpr, color, fillAlpha, withCore) {
    if (typeof document === 'undefined') return null;
    const st = CONFIG.target.style || {};
    const bucketKey = `${radius.toFixed(2)}|${dpr}|${st.fillStyle}|${st.glowBlurPx}|${st.glowAlpha}|${st.specularAlpha}|${st.innerRing}|${st.innerRingRatio}|${st.innerRingAlpha}|${st.cardinalTicks}|${st.coreStyle}|${st.coreSizePx}`;
    if (bucketKey !== targetBucketKey) {
      targetBucketKey = bucketKey;
      targetSpriteCache.clear();
    }

    const key = `${color}|${fillAlpha.toFixed(3)}|${withCore ? 1 : 0}`;
    const cached = targetSpriteCache.get(key);
    if (cached) return cached;

    const glowBlur = st.glowBlurPx ?? 0;
    const glowAlpha = st.glowAlpha ?? 0;
    const pad = Math.ceil(Math.max(8, glowBlur * 1.65 + CONFIG.target.targetBorderWidth + 4));
    const halfCss = Math.ceil(radius + pad);
    const sizeCss = halfCss * 2;

    const off = document.createElement('canvas');
    off.width = Math.max(1, Math.ceil(sizeCss * dpr));
    off.height = Math.max(1, Math.ceil(sizeCss * dpr));
    const sctx = off.getContext('2d');
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    sctx.translate(halfCss, halfCss);

    if (glowBlur > 0 && glowAlpha > 0.01) {
      sctx.save();
      sctx.shadowColor = rgba(color, glowAlpha);
      sctx.shadowBlur = glowBlur;
      sctx.beginPath();
      sctx.arc(0, 0, radius, 0, Math.PI * 2);
      sctx.strokeStyle = rgba(color, Math.min(1, glowAlpha + 0.35));
      sctx.lineWidth = CONFIG.target.targetBorderWidth;
      sctx.stroke();
      sctx.restore();
    }

    drawCircleFill(sctx, 0, 0, radius, color, fillAlpha);

    if ((st.specularAlpha ?? 0) > 0.01) {
      sctx.save();
      sctx.beginPath();
      sctx.arc(
        0,
        0,
        radius - CONFIG.target.targetBorderWidth * 0.8,
        -Math.PI * 0.82,
        -Math.PI * 0.18
      );
      sctx.strokeStyle = `rgba(255, 255, 255, ${st.specularAlpha})`;
      sctx.lineWidth = 2;
      sctx.lineCap = 'round';
      sctx.stroke();
      sctx.restore();
    }

    sctx.beginPath();
    sctx.arc(0, 0, radius, 0, Math.PI * 2);
    sctx.lineWidth = CONFIG.target.targetBorderWidth;
    sctx.strokeStyle = color;
    sctx.stroke();

    if (st.innerRing) {
      sctx.beginPath();
      sctx.arc(0, 0, radius * (st.innerRingRatio ?? 0.76), 0, Math.PI * 2);
      sctx.lineWidth = 1.25;
      sctx.strokeStyle = rgba(color, st.innerRingAlpha ?? 0.36);
      sctx.stroke();
    }

    if (st.cardinalTicks) {
      const inner = radius * 0.78;
      const outer = radius * 0.96;
      sctx.strokeStyle = rgba(color, 0.75);
      sctx.lineWidth = 1.5;
      sctx.lineCap = 'round';
      for (let i = 0; i < 4; i += 1) {
        const a = (i * Math.PI) / 2;
        sctx.beginPath();
        sctx.moveTo(Math.cos(a) * inner, Math.sin(a) * inner);
        sctx.lineTo(Math.cos(a) * outer, Math.sin(a) * outer);
        sctx.stroke();
      }
    }

    if (withCore) {
      drawCore(sctx, 0, 0, color);
    }

    const entry = { canvas: off, halfCss, sizeCss };
    targetSpriteCache.set(key, entry);
    return entry;
  }

  function getTargetRadius(width) {
    const { radiusRatio, minRadiusPx, maxRadiusPx } = CONFIG.target;
    return clamp(width * radiusRatio, minRadiusPx, maxRadiusPx);
  }

  function toPixelPos(target, width, height) {
    return {
      x: target.nx * width,
      y: target.ny * height,
    };
  }

  function drawComfortZoneGuide(ctx, width, height) {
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

  function drawDoubleLinks(ctx, width, height, targets) {
    doublePairsMap.clear();

    for (const target of targets) {
      if (target.pairId === null) {
        continue;
      }
      let pair = doublePairsMap.get(target.pairId);
      if (!pair) {
        pair = [];
        doublePairsMap.set(target.pairId, pair);
      }
      pair.push(target);
    }

    if (doublePairsMap.size === 0) {
      return;
    }

    const linkStyle = CONFIG.target.style?.linkStyle || 'solid';

    ctx.save();
    ctx.lineWidth = CONFIG.target.doubleLinkLineWidth;
    ctx.lineCap = 'round';

    for (const pair of doublePairsMap.values()) {
      if (pair.length !== 2) {
        continue;
      }
      const [a, b] = pair;
      const posA = toPixelPos(a, width, height);
      const posB = toPixelPos(b, width, height);
      const isAnyArmed = a.status === 'armed' || b.status === 'armed';
      const baseColor = isAnyArmed ? CONFIG.colors.armedStroke : CONFIG.colors.doubleStroke;

      ctx.save();
      if (linkStyle === 'dashed') {
        ctx.setLineDash([7, 7]);
        ctx.strokeStyle = rgba(baseColor, isAnyArmed ? 0.85 : 0.5);
      } else if (linkStyle === 'gradient') {
        const grad = ctx.createLinearGradient(posA.x, posA.y, posB.x, posB.y);
        grad.addColorStop(0, rgba(baseColor, isAnyArmed ? 0.9 : 0.65));
        grad.addColorStop(0.5, rgba(baseColor, isAnyArmed ? 0.45 : 0.22));
        grad.addColorStop(1, rgba(baseColor, isAnyArmed ? 0.9 : 0.65));
        ctx.strokeStyle = grad;
      } else {
        ctx.strokeStyle = isAnyArmed ? CONFIG.colors.doubleLinkArmed : CONFIG.colors.doubleLink;
      }

      ctx.beginPath();
      ctx.moveTo(posA.x, posA.y);
      ctx.lineTo(posB.x, posB.y);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  }

  function getBurstHeadIds(targets) {
    burstHeadsMinMap.clear();
    burstHeadsSet.clear();
    for (const target of targets) {
      if (target.type !== 'burst' || target.chainId === null) {
        continue;
      }
      const existing = burstHeadsMinMap.get(target.chainId);
      if (!existing || target.chainIndex < existing.chainIndex) {
        burstHeadsMinMap.set(target.chainId, target);
      }
    }
    for (const head of burstHeadsMinMap.values()) {
      burstHeadsSet.add(head.id);
    }
    return burstHeadsSet;
  }

  /**
   * Traccia una curva morbida passante per i punti (x, y) mediante interpolazione
   * quadratica sui punti medi: rende l'arco burst fluido senza spezzature.
   */
  function traceSmoothArcPath(ctx, points) {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    if (points.length === 2) {
      ctx.lineTo(points[1].x, points[1].y);
      return;
    }
    for (let i = 1; i < points.length - 1; i += 1) {
      const midX = (points[i].x + points[i + 1].x) * 0.5;
      const midY = (points[i].y + points[i + 1].y) * 0.5;
      ctx.quadraticCurveTo(points[i].x, points[i].y, midX, midY);
    }
    const last = points[points.length - 1];
    ctx.lineTo(last.x, last.y);
  }

  /**
   * Traccia la silhouette di un nodo burst nello spazio locale (centrato in 0,0, orientato lungo +X).
   * Supporta cerchio standard, cerchio concavo sul retro (mezzaluna direzionale) e goccia/cometa.
   */
  function traceLocalBurstShape(ctx, radius, shape, concaveDepth, concaveSmooth) {
    ctx.beginPath();
    if (shape === 'concave' && concaveDepth > 0.01) {
      const d = clamp(concaveDepth, 0, 0.82);
      const alpha = Math.PI * (0.64 + 0.08 * (1 - d));
      const xBack = radius * Math.cos(alpha);
      const yBack = radius * Math.sin(alpha);
      const xApex = -radius + d * radius * 1.48;
      const ctrlX = 2 * xApex - xBack;

      ctx.arc(0, 0, radius, -alpha, alpha, false);
      if (concaveSmooth) {
        // Variante morbida con curva cubica tangente vicino alle spalle
        ctx.bezierCurveTo(
          xBack + radius * 0.14,
          yBack * 0.55,
          xApex,
          yBack * 0.35,
          xApex,
          0
        );
        ctx.bezierCurveTo(
          xApex,
          -yBack * 0.35,
          xBack + radius * 0.14,
          -yBack * 0.55,
          xBack,
          -yBack
        );
      } else {
        // Variante nitida tarata nel Target Lab (burstConcaveSmooth: false)
        ctx.quadraticCurveTo(ctrlX, 0, xBack, -yBack);
      }
      ctx.closePath();
      return;
    }

    if (shape === 'teardrop' && concaveDepth > 0.01) {
      const d = clamp(concaveDepth, 0, 0.82);
      const noseX = radius * (1 + d * 0.42);
      const split = Math.PI * 0.42;
      const sx = radius * Math.cos(split);
      const sy = radius * Math.sin(split);

      ctx.arc(0, 0, radius, split, Math.PI * 2 - split, false);
      ctx.quadraticCurveTo(radius * (0.75 + d * 0.18), -sy * 0.65, noseX, 0);
      ctx.quadraticCurveTo(radius * (0.75 + d * 0.18), sy * 0.65, sx, sy);
      ctx.closePath();
      return;
    }

    ctx.arc(0, 0, radius, 0, Math.PI * 2);
  }

  function getBurstNodeRadius(target, baseRadius) {
    const b = CONFIG.burst;
    if (target.chainIndex === 0) {
      return baseRadius * (b.headScale ?? 1.11);
    }
    const total = Math.max(2, target.chainTotal || 2);
    const progressRatio = clamp(target.chainIndex / (total - 1), 0, 1);
    const tailScale = b.tailScale ?? b.nodeRadiusScale ?? 0.86;
    const taper = b.taper ?? 0;
    return baseRadius * Math.max(0.45, tailScale - progressRatio * taper);
  }

  /**
   * Disegna la traccia dell'arco di collegamento dietro i nodi burst attivi
   * con flusso luminoso direzionale e micro-chevron animati dallo Start verso la coda.
   */
  function drawBurstArcs(ctx, width, height, targets, now) {
    burstChainsMap.clear();

    for (const target of targets) {
      if (target.type !== 'burst' || target.chainId === null) {
        continue;
      }
      let list = burstChainsMap.get(target.chainId);
      if (!list) {
        list = [];
        burstChainsMap.set(target.chainId, list);
      }
      list.push(target);
    }

    if (burstChainsMap.size === 0) {
      return;
    }

    const b = CONFIG.burst;
    const trackStyle = b.trackStyle || 'animated-flow';
    const trackW = b.arcTrackLineWidth || 7.5;
    const flowSpeed = b.flowSpeed ?? 1.3;
    const showChevrons = b.chevrons !== false;
    const headColor = CONFIG.colors.burstHead || CONFIG.colors.burstActiveStroke;
    const tailColor = CONFIG.colors.burstTail || CONFIG.colors.burstStroke;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const nodes of burstChainsMap.values()) {
      if (nodes.length < 2) {
        continue;
      }
      nodes.sort((a, bNode) => a.chainIndex - bNode.chainIndex);
      const pts = nodes.map((node) => toPixelPos(node, width, height));
      const first = pts[0];
      const last = pts[pts.length - 1];
      const alpha = clamp((now - nodes[0].spawnTime) / 120, 0, 1);

      ctx.globalAlpha = alpha;

      if (trackStyle === 'tapered') {
        for (let i = 0; i < pts.length - 1; i += 1) {
          const pA = pts[i];
          const pB = pts[i + 1];
          const frac = i / Math.max(1, pts.length - 1);
          const segW = Math.max(2, trackW * (1.15 - frac * 0.62));
          const grad = ctx.createLinearGradient(pA.x, pA.y, pB.x, pB.y);
          grad.addColorStop(0, rgba(lerpHexColor(headColor, tailColor, frac), 0.42));
          grad.addColorStop(
            1,
            rgba(lerpHexColor(headColor, tailColor, Math.min(1, frac + 0.35)), 0.24)
          );

          ctx.strokeStyle = grad;
          ctx.lineWidth = segW;
          ctx.beginPath();
          ctx.moveTo(pA.x, pA.y);
          ctx.lineTo(pB.x, pB.y);
          ctx.stroke();

          ctx.strokeStyle = rgba(headColor, 0.52 - frac * 0.26);
          ctx.lineWidth = Math.max(1.2, segW * 0.3);
          ctx.beginPath();
          ctx.moveTo(pA.x, pA.y);
          ctx.lineTo(pB.x, pB.y);
          ctx.stroke();
        }
      } else if (trackStyle === 'dashed-flow') {
        const grad = ctx.createLinearGradient(first.x, first.y, last.x, last.y);
        grad.addColorStop(0, rgba(headColor, 0.72));
        grad.addColorStop(1, rgba(tailColor, 0.28));
        traceSmoothArcPath(ctx, pts);
        ctx.save();
        ctx.strokeStyle = grad;
        ctx.lineWidth = Math.max(2, trackW * 0.65);
        ctx.setLineDash([8, 9]);
        ctx.lineDashOffset = -(now * 0.032 * flowSpeed);
        ctx.stroke();
        ctx.restore();
      } else {
        // 'animated-flow' o 'ribbon'
        const grad = ctx.createLinearGradient(first.x, first.y, last.x, last.y);
        grad.addColorStop(0, rgba(headColor, 0.38));
        grad.addColorStop(1, rgba(tailColor, 0.18));
        traceSmoothArcPath(ctx, pts);
        ctx.strokeStyle = grad;
        ctx.lineWidth = trackW;
        ctx.stroke();

        const coreGrad = ctx.createLinearGradient(first.x, first.y, last.x, last.y);
        coreGrad.addColorStop(0, rgba(headColor, 0.7));
        coreGrad.addColorStop(1, rgba(tailColor, 0.34));
        traceSmoothArcPath(ctx, pts);
        ctx.strokeStyle = coreGrad;
        ctx.lineWidth = Math.max(1.5, trackW * 0.32);
        ctx.stroke();
      }

      // Impulso luminoso che viaggia continuamente dallo Start verso la coda
      if ((trackStyle === 'animated-flow' || trackStyle === 'tapered') && flowSpeed > 0.02) {
        const cycleSec = 1.25 / flowSpeed;
        const flowT = ((now / 1000) % cycleSec) / cycleSec;
        const segFloat = flowT * (pts.length - 1);
        const segIdx = Math.min(pts.length - 2, Math.floor(segFloat));
        const localT = segFloat - segIdx;
        const pA = pts[segIdx];
        const pB = pts[segIdx + 1];
        const px = pA.x + (pB.x - pA.x) * localT;
        const py = pA.y + (pB.y - pA.y) * localT;

        const dotR = Math.max(2.6, trackW * 0.45);
        const dotAlpha = Math.sin(flowT * Math.PI) * alpha;
        ctx.fillStyle = rgba(headColor, dotAlpha * 0.36);
        ctx.beginPath();
        ctx.arc(px, py, dotR * 2.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = rgba('#ffffff', dotAlpha * 0.94);
        ctx.beginPath();
        ctx.arc(px, py, dotR, 0, Math.PI * 2);
        ctx.fill();
      }

      // Micro-chevron direzionali pulsanti in onda dallo Start verso la coda
      if (showChevrons) {
        const chev = Math.max(5, trackW * 0.85);
        for (let i = 0; i < pts.length - 1; i += 1) {
          const pA = pts[i];
          const pB = pts[i + 1];
          const mx = (pA.x + pB.x) * 0.5;
          const my = (pA.y + pB.y) * 0.5;
          const angle = Math.atan2(pB.y - pA.y, pB.x - pA.x);
          const wavePulse =
            flowSpeed > 0.02
              ? 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(now * 0.008 * flowSpeed - i * 1.1))
              : 0.75;

          ctx.save();
          ctx.translate(mx, my);
          ctx.rotate(angle);
          ctx.strokeStyle = rgba(headColor, wavePulse * alpha);
          ctx.lineWidth = 2.1;
          ctx.beginPath();
          ctx.moveTo(-chev * 0.65, -chev * 0.7);
          ctx.lineTo(chev * 0.55, 0);
          ctx.lineTo(-chev * 0.65, chev * 0.7);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    ctx.restore();
  }

  function getTargetPalette(target, isBurstHead = false) {
    if (!target) {
      return {
        fill: CONFIG.colors.leftFill,
        stroke: CONFIG.colors.leftStroke,
      };
    }
    if (target.status === 'armed') {
      return {
        fill: CONFIG.colors.armedFill,
        stroke: CONFIG.colors.armedStroke,
      };
    }
    if (target.type === 'burst') {
      if (isBurstHead || target.isBurstHead) {
        return {
          fill: CONFIG.colors.burstActiveFill,
          stroke: CONFIG.colors.burstActiveStroke,
        };
      }
      return {
        fill: CONFIG.colors.burstFill,
        stroke: CONFIG.colors.burstStroke,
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

  function drawApproachRing(ctx, x, y, radius, progress, strokeColor, isArmed, alphaMul = 1) {
    const st = CONFIG.target.style || {};
    const approachLineWidth = CONFIG.target.approachRingLineWidth;

    ctx.save();
    if (isArmed) {
      ctx.beginPath();
      ctx.arc(x, y, radius * 1.18, 0, Math.PI * 2);
      ctx.strokeStyle = CONFIG.colors.armedStroke;
      ctx.lineWidth = approachLineWidth;
      ctx.stroke();
      ctx.restore();
      return;
    }

    const approachScale = 1 + (CONFIG.target.approachStartScale - 1) * progress;
    const approachRadius = radius * approachScale;
    const approachStyle = st.approachStyle || 'solid';
    const baseAlpha = st.approachAlpha ?? 0.82;
    const fadeIn = Math.min(1, (1 - progress) * 4.5 + 0.18);
    const alpha =
      (approachStyle === 'fading' ? baseAlpha * (0.3 + 0.7 * (1 - progress)) : baseAlpha * fadeIn) *
      alphaMul;

    ctx.lineCap = 'round';

    const drawRingGeometry = () => {
      if (approachStyle === 'segmented') {
        const segs = 4;
        const gap = 0.22;
        const span = (Math.PI * 2) / segs - gap;
        const spin = (1 - progress) * 0.55;
        for (let i = 0; i < segs; i += 1) {
          const a0 = spin + i * ((Math.PI * 2) / segs);
          ctx.beginPath();
          ctx.arc(x, y, approachRadius, a0, a0 + span);
          ctx.stroke();
        }
      } else {
        ctx.beginPath();
        ctx.arc(x, y, approachRadius, 0, Math.PI * 2);
        ctx.stroke();
      }
    };

    if (approachStyle === 'soft-glow') {
      // Alone stratificato al posto di shadowBlur: neon pulito senza Gaussian blur a 120Hz
      ctx.lineWidth = approachLineWidth * 3.2;
      ctx.strokeStyle = rgba(strokeColor, clamp(alpha * 0.22, 0, 1));
      drawRingGeometry();

      ctx.lineWidth = approachLineWidth;
      ctx.strokeStyle = rgba(strokeColor, clamp(alpha * 0.95, 0, 1));
      drawRingGeometry();
    } else {
      ctx.lineWidth = approachLineWidth;
      ctx.strokeStyle = `rgba(248, 250, 252, ${clamp(alpha, 0, 1)})`;
      drawRingGeometry();
    }

    ctx.restore();
  }

  function drawCircleFill(ctx, x, y, radius, color, fillAlphaOverride = null) {
    const st = CONFIG.target.style || {};
    const fillAlpha = fillAlphaOverride !== null ? fillAlphaOverride : (st.fillAlpha ?? 0.22);
    if (fillAlpha <= 0.005) {
      return;
    }
    const fillStyle = st.fillStyle || 'flat';

    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);

    if (fillStyle === 'flat') {
      ctx.fillStyle = rgba(color, fillAlpha);
    } else if (fillStyle === 'radial-center') {
      const g = ctx.createRadialGradient(x, y - radius * 0.2, radius * 0.1, x, y, radius);
      g.addColorStop(0, rgba(color, Math.min(1, fillAlpha * 1.45)));
      g.addColorStop(1, rgba(color, fillAlpha * 0.35));
      ctx.fillStyle = g;
    } else if (fillStyle === 'radial-rim') {
      const g = ctx.createRadialGradient(x, y, radius * 0.15, x, y, radius);
      g.addColorStop(0, rgba(color, fillAlpha * 0.08));
      g.addColorStop(0.7, rgba(color, fillAlpha * 0.45));
      g.addColorStop(1, rgba(color, Math.min(1, fillAlpha * 1.4)));
      ctx.fillStyle = g;
    } else {
      // soft-glass
      const g = ctx.createLinearGradient(x, y - radius, x, y + radius);
      g.addColorStop(0, rgba(color, Math.min(1, fillAlpha * 1.35)));
      g.addColorStop(0.55, rgba(color, fillAlpha * 0.55));
      g.addColorStop(1, rgba(color, fillAlpha * 0.95));
      ctx.fillStyle = g;
    }
    ctx.fill();
  }

  function drawCore(ctx, x, y, color) {
    const st = CONFIG.target.style || {};
    const coreStyle = st.coreStyle || 'dot';
    const sz = st.coreSizePx ?? 4.5;

    ctx.save();
    if (coreStyle === 'dot') {
      ctx.beginPath();
      ctx.arc(x, y, sz, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    } else if (coreStyle === 'ring') {
      ctx.beginPath();
      ctx.arc(x, y, sz, 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.stroke();
    } else if (coreStyle === 'double-dot') {
      ctx.beginPath();
      ctx.arc(x, y, sz * 1.25, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(color, 0.5);
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, Math.max(2, sz * 0.48), 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
    ctx.restore();
  }

  /**
   * Disegna l'icona direzionale degli swipe (supporta minimal-chevron, detached-arc e classic)
   * più la micro-traccia live mentre il pollice sta eseguendo il flick.
   */
  function drawSwipeIndicator(ctx, x, y, target, radius, palette) {
    const swipeStyle = CONFIG.target.style?.swipeStyle || 'classic';

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(target.angleRad);
    ctx.strokeStyle = palette.stroke;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (swipeStyle === 'minimal-chevron') {
      const s = radius * 0.26;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(-s * 0.9, -s * 0.85);
      ctx.lineTo(-s * 0.05, 0);
      ctx.lineTo(-s * 0.9, s * 0.85);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(s * 0.15, -s * 0.85);
      ctx.lineTo(s, 0);
      ctx.lineTo(s * 0.15, s * 0.85);
      ctx.stroke();

      // Piccola guida direzionale esterna pulita
      const tipX = radius * 1.48;
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(tipX - 6, -5.5);
      ctx.lineTo(tipX, 0);
      ctx.lineTo(tipX - 6, 5.5);
      ctx.stroke();
    } else if (swipeStyle === 'detached-arc') {
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, radius * 1.26, -0.42, 0.42);
      ctx.stroke();

      const tipX = radius * 1.46;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(tipX - 5.5, -5);
      ctx.lineTo(tipX, 0);
      ctx.lineTo(tipX - 5.5, 5);
      ctx.stroke();

      const s = radius * 0.28;
      ctx.beginPath();
      ctx.moveTo(-s * 0.4, -s * 0.85);
      ctx.lineTo(s * 0.55, 0);
      ctx.lineTo(-s * 0.4, s * 0.85);
      ctx.stroke();
    } else {
      const tailLen = radius * CONFIG.swipe.tailLengthRatio;
      const tipX = radius + tailLen;
      const headSize = Math.max(8, radius * 0.24);

      const tailGrad = ctx.createLinearGradient(radius * 0.7, 0, tipX, 0);
      tailGrad.addColorStop(0, CONFIG.colors.swipeTail);
      tailGrad.addColorStop(1, palette.stroke);

      ctx.strokeStyle = tailGrad;
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.moveTo(radius * 0.85, 0);
      ctx.lineTo(tipX, 0);
      ctx.stroke();

      ctx.strokeStyle = palette.stroke;
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(tipX - headSize, -headSize * 0.72);
      ctx.lineTo(tipX, 0);
      ctx.lineTo(tipX - headSize, headSize * 0.72);
      ctx.stroke();

      const innerSize = radius * 0.34;
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(-innerSize * 0.65, 0);
      ctx.lineTo(innerSize * 0.65, 0);
      ctx.moveTo(innerSize * 0.05, -innerSize * 0.6);
      ctx.lineTo(innerSize * 0.65, 0);
      ctx.lineTo(innerSize * 0.05, innerSize * 0.6);
      ctx.stroke();
    }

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

  /**
   * Disegna un singolo nodo burst-arc: Start prominente con freccia di lancio (`launch-arrow`),
   * nodi successivi con forma concava orientata lungo la tangente dell'arco in spazio pixel.
   */
  function drawBurstTarget(ctx, width, height, target, now, baseRadius, isBurstHead, dpr = 1) {
    const { x, y } = toPixelPos(target, width, height);
    const st = CONFIG.target.style || {};
    const b = CONFIG.burst;
    const radius = getBurstNodeRadius(target, baseRadius);

    const headColor = CONFIG.colors.burstHead || CONFIG.colors.burstActiveStroke;
    const tailColor = CONFIG.colors.burstTail || CONFIG.colors.burstStroke;
    const total = Math.max(2, target.chainTotal || 2);
    const colorMix = clamp(target.chainIndex / (total - 1), 0, 1);
    const color = isBurstHead
      ? headColor
      : lerpHexColor(headColor, tailColor, 0.35 + colorMix * 0.65);

    const approachMs = target.approachTimeMs || CONFIG.timing.approachTimeMs;
    const remainingMs = target.hitTime - now;
    const progress = clamp(remainingMs / approachMs, 0, 1);

    const ageMs = now - target.spawnTime;
    const baseAlpha = clamp(ageMs / 120, 0, 1);
    const alpha = isBurstHead ? baseAlpha : baseAlpha * (b.queuedNodeAlpha ?? 0.71);

    const applyDirectionalShape = b.shapeScope === 'all' || target.chainIndex > 0;
    const shape = applyDirectionalShape ? b.tailShape || 'concave' : 'circle';
    const concaveDepth = b.concaveDepth ?? 0.44;
    const concaveSmooth = Boolean(b.concaveSmooth);
    const headStyle = b.headStyle || 'launch-arrow';

    // Converte la tangente normalizzata in angolo pixel reale (immune ad aspect ratio / resize)
    const tangentRad = Math.atan2(
      (target.tangentNy ?? -1) * height,
      (target.tangentNx ?? 0) * width
    );

    // 1. Anello di approccio (pieno sul nodo attivo, discreto sulla coda quando entra nel proprio approachTimeMs)
    if (isBurstHead) {
      drawApproachRing(ctx, x, y, radius, progress, color, false, baseAlpha);
    } else if (remainingMs <= approachMs) {
      drawApproachRing(ctx, x, y, radius, progress, color, false, alpha * 0.42);
    }

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(x, y);
    ctx.rotate(tangentRad);

    // Halo / Beacon opzionale sullo Start
    if (isBurstHead && (headStyle === 'ring-pulse' || headStyle === 'beacon')) {
      const pulse = 1 + Math.sin(now * 0.012) * 0.05;
      ctx.save();
      ctx.strokeStyle = rgba(color, 0.55);
      ctx.lineWidth = 2.2;
      traceLocalBurstShape(
        ctx,
        radius * (b.activeHaloScale || 1.2) * pulse,
        shape,
        concaveDepth,
        concaveSmooth
      );
      ctx.stroke();
      if (headStyle === 'beacon') {
        ctx.strokeStyle = rgba('#ffffff', 0.85);
        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(0, 0, radius * 1.32, -0.45, 0.45);
        ctx.stroke();
      }
      ctx.restore();
    }

    const sprite = getBurstNodeSprite(
      radius,
      dpr,
      shape,
      concaveDepth,
      concaveSmooth,
      color,
      isBurstHead
    );
    if (sprite) {
      ctx.drawImage(
        sprite.canvas,
        -sprite.halfCss,
        -sprite.halfCss,
        sprite.sizeCss,
        sprite.sizeCss
      );
      if (headStyle === 'numbered') {
        const innerShift = shape === 'concave' ? radius * concaveDepth * 0.28 : 0;
        ctx.save();
        ctx.translate(innerShift, 0);
        ctx.rotate(-tangentRad);
        ctx.fillStyle = isBurstHead ? '#ffffff' : rgba(color, 0.95);
        ctx.font = `700 ${Math.round(radius * (isBurstHead ? 0.56 : 0.48))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(target.chainIndex + 1), 0, 1);
        ctx.restore();
      }
      ctx.restore();
      return;
    }

    // 2. Aura esterna (glow stratificato senza shadowBlur per-frame)
    const glowBlur = st.glowBlurPx ?? 0;
    const glowAlpha = st.glowAlpha ?? 0;
    if (glowBlur > 0 && glowAlpha > 0.01) {
      const gAlpha = Math.min(1, glowAlpha * (isBurstHead ? 1.15 : 0.8));
      traceLocalBurstShape(ctx, radius, shape, concaveDepth, concaveSmooth);
      ctx.strokeStyle = rgba(color, gAlpha * 0.24);
      ctx.lineWidth = CONFIG.target.targetBorderWidth + Math.min(14, glowBlur * 0.65);
      ctx.stroke();

      ctx.strokeStyle = rgba(color, gAlpha * 0.42);
      ctx.lineWidth = CONFIG.target.targetBorderWidth + Math.min(7, glowBlur * 0.32);
      ctx.stroke();
    }

    // 3. Riempimento del corpo (radial-rim / radial-center / soft-glass / flat) clippato alla forma
    const fillAlphaBase = st.fillAlpha ?? 0.26;
    if (fillAlphaBase > 0.005) {
      const fillStyle = st.fillStyle || 'radial-rim';
      const aFill = Math.min(0.65, fillAlphaBase * (isBurstHead ? 1.25 : 1.0));
      ctx.save();
      traceLocalBurstShape(ctx, radius, shape, concaveDepth, concaveSmooth);

      if (fillStyle === 'flat') {
        ctx.fillStyle = rgba(color, aFill);
      } else if (fillStyle === 'radial-center') {
        const g = ctx.createRadialGradient(radius * 0.15, 0, radius * 0.1, 0, 0, radius);
        g.addColorStop(0, rgba(color, Math.min(1, aFill * 1.5)));
        g.addColorStop(1, rgba(color, aFill * 0.35));
        ctx.fillStyle = g;
      } else if (fillStyle === 'radial-rim') {
        const g = ctx.createRadialGradient(0, 0, radius * 0.12, 0, 0, radius);
        g.addColorStop(0, rgba(color, aFill * 0.1));
        g.addColorStop(0.7, rgba(color, aFill * 0.48));
        g.addColorStop(1, rgba(color, Math.min(1, aFill * 1.45)));
        ctx.fillStyle = g;
      } else {
        const g = ctx.createLinearGradient(-radius, 0, radius, 0);
        g.addColorStop(0, rgba(color, aFill * 0.55));
        g.addColorStop(1, rgba(color, Math.min(1, aFill * 1.45)));
        ctx.fillStyle = g;
      }
      ctx.fill();

      if ((st.specularAlpha ?? 0) > 0.01) {
        ctx.clip();
        ctx.beginPath();
        ctx.arc(0, 0, radius - CONFIG.target.targetBorderWidth * 0.85, -0.75, 0.75);
        ctx.strokeStyle = `rgba(255, 255, 255, ${st.specularAlpha * 0.9})`;
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      ctx.restore();
    }

    // 4. Bordo esterno nitido
    traceLocalBurstShape(ctx, radius, shape, concaveDepth, concaveSmooth);
    ctx.lineWidth = isBurstHead
      ? CONFIG.target.targetBorderWidth + 0.6
      : CONFIG.target.targetBorderWidth;
    ctx.strokeStyle = color;
    ctx.stroke();

    // Bordo interno hairline opzionale
    if (st.innerRing) {
      traceLocalBurstShape(
        ctx,
        radius * (st.innerRingRatio ?? 0.76),
        shape,
        concaveDepth * 0.85,
        concaveSmooth
      );
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = rgba(color, st.innerRingAlpha ?? 0.36);
      ctx.stroke();
    }

    // 5. Iconografia interna direzionale (freccia di lancio sul nodo Start, nucleo spostato otticamente sui nodi concavi)
    const innerShift = shape === 'concave' ? radius * concaveDepth * 0.28 : 0;

    if (isBurstHead && headStyle === 'launch-arrow') {
      const s = radius * 0.32;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(-s * 0.65, 0);
      ctx.lineTo(s * 0.75, 0);
      ctx.moveTo(s * 0.1, -s * 0.65);
      ctx.lineTo(s * 0.75, 0);
      ctx.lineTo(s * 0.1, s * 0.65);
      ctx.stroke();
    } else if (headStyle === 'numbered') {
      ctx.save();
      ctx.translate(innerShift, 0);
      ctx.rotate(-tangentRad);
      ctx.fillStyle = isBurstHead ? '#ffffff' : rgba(color, 0.95);
      ctx.font = `700 ${Math.round(radius * (isBurstHead ? 0.56 : 0.48))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(target.chainIndex + 1), 0, 1);
      ctx.restore();
    } else if (shape === 'chevron-disc') {
      const s = radius * 0.28;
      ctx.strokeStyle = isBurstHead ? '#ffffff' : color;
      ctx.lineWidth = isBurstHead ? 2.6 : 2.1;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(-s * 0.35, -s * 0.85);
      ctx.lineTo(s * 0.55, 0);
      ctx.lineTo(-s * 0.35, s * 0.85);
      ctx.stroke();
    } else {
      const coreSize = st.coreSizePx ?? 2.5;
      const dotR = isBurstHead ? Math.max(4, coreSize * 1.4) : Math.max(2.2, coreSize);
      ctx.beginPath();
      ctx.arc(innerShift, 0, dotR, 0, Math.PI * 2);
      if (st.coreStyle === 'ring' && !isBurstHead) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.8;
        ctx.stroke();
      } else {
        ctx.fillStyle = isBurstHead ? '#ffffff' : color;
        ctx.fill();
      }
    }

    ctx.restore();
  }

  function drawTarget(ctx, width, height, target, now, baseRadius, burstHeadIds, dpr = 1) {
    if (target.type === 'burst') {
      drawBurstTarget(ctx, width, height, target, now, baseRadius, burstHeadIds.has(target.id), dpr);
      return;
    }

    const { x, y } = toPixelPos(target, width, height);
    const radius = baseRadius;
    const palette = getTargetPalette(target, false);
    const st = CONFIG.target.style || {};

    // Usa approachTimeMs congelato allo spawn sul singolo target per evitare scatti tra le onde
    const approachMs = target.approachTimeMs || CONFIG.timing.approachTimeMs;
    const remainingMs = target.hitTime - now;
    const progress = clamp(remainingMs / approachMs, 0, 1);

    // Fade-in rapido nei primi 120ms per evitare comparsa brusca
    const ageMs = now - target.spawnTime;
    const alpha = clamp(ageMs / 120, 0, 1);

    // 1. Anello di approccio (o halo armato su double-tap)
    drawApproachRing(ctx, x, y, radius, progress, palette.stroke, target.status === 'armed', alpha);

    ctx.save();
    ctx.globalAlpha = alpha;

    const trackingBoost = target.type === 'swipe' && target.status === 'tracking' ? 1.45 : 1;
    const fillAlpha = Math.min(0.65, (st.fillAlpha ?? 0.26) * trackingBoost);
    const isSwipe = target.type === 'swipe';
    const bodySprite = getTargetBodySprite(radius, dpr, palette.stroke, fillAlpha, !isSwipe);

    if (bodySprite) {
      ctx.drawImage(
        bodySprite.canvas,
        x - bodySprite.halfCss,
        y - bodySprite.halfCss,
        bodySprite.sizeCss,
        bodySprite.sizeCss
      );
      if (isSwipe) {
        drawSwipeIndicator(ctx, x, y, target, radius, palette);
      }
      ctx.restore();
      return;
    }

    // Fallback diretto (es. ambiente headless senza document)
    drawCircleFill(ctx, x, y, radius, palette.stroke, fillAlpha);

    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.lineWidth = CONFIG.target.targetBorderWidth;
    ctx.strokeStyle = palette.stroke;
    ctx.stroke();

    if (isSwipe) {
      drawSwipeIndicator(ctx, x, y, target, radius, palette);
    } else {
      drawCore(ctx, x, y, palette.stroke);
    }

    ctx.restore();
  }

  function renderWorld(ctx, metrics, state, visualNow) {
    const { width, height, dpr = 1 } = metrics;
    const radius = getTargetRadius(width);

    drawComfortZoneGuide(ctx, width, height);

    if (state.phase === 'menu') {
      return;
    }

    const targets = state.targets || [];
    const burstHeadIds = getBurstHeadIds(targets);
    drawDoubleLinks(ctx, width, height, targets);
    drawBurstArcs(ctx, width, height, targets, visualNow);

    // Disegna prima i nodi non-head e poi i nodi attivi burst così il nodo da colpire resta sempre sopra
    for (const target of targets) {
      if (!burstHeadIds.has(target.id)) {
        drawTarget(ctx, width, height, target, visualNow, radius, burstHeadIds, dpr);
      }
    }
    for (const target of targets) {
      if (burstHeadIds.has(target.id)) {
        drawTarget(ctx, width, height, target, visualNow, radius, burstHeadIds, dpr);
      }
    }
  }

  return {
    getTargetRadius,
    getTargetPalette,
    getEffectRadius(metrics) {
      return getTargetRadius(metrics.width);
    },
    getEffectPalette: getTargetPalette,
    renderWorld,
  };
}
