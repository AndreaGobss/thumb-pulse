import { CONFIG, MODES } from './config.js';

function randomRange(min, max) {
  return min + Math.random() * (max - min);
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function distance(a, b) {
  const dx = a.nx - b.nx;
  const dy = a.ny - b.ny;
  return Math.hypot(dx, dy);
}

// Direzioni cardinali per gli swipe con angolo in radianti nello spazio Canvas 2D (Y verso il basso)
const SWIPE_DIRECTIONS = [
  { name: 'right', angleRad: 0 },
  { name: 'down', angleRad: Math.PI / 2 },
  { name: 'left', angleRad: Math.PI },
  { name: 'up', angleRad: -Math.PI / 2 },
];

/**
 * Generatore di pattern guidato dal preset di modalità (MODES.zen / MODES.arcade).
 * Produce tap singoli, swipe direzionali e double-tap simultanei dentro la comfort zone,
 * modulando intervalli, approach time e frequenze lungo le onde in modalità Arcade.
 */
export function createPatternGenerator(initialModeId = CONFIG.storage.defaultMode) {
  let modeId = Object.prototype.hasOwnProperty.call(MODES, initialModeId)
    ? initialModeId
    : CONFIG.storage.defaultMode;
  let nextTargetId = 1;
  let nextPairId = 1;
  let nextChainId = 1;
  let lastSingleSide = 'right'; // il primo singolo parte naturalmente a sinistra
  let sameSideStreak = 0;
  let singlesSinceDouble = MODES[modeId].patterns.minSinglesBetweenDoubles;
  // Parte da 0 così i primi 2-4 target di apertura sono sempre pattern base di riscaldamento
  let patternsSinceBurst = 0;

  const lastPosBySide = {
    left: null,
    right: null,
  };

  function getMode() {
    return MODES[modeId] || MODES.zen;
  }

  function getBurstConfig(mode = getMode()) {
    return {
      ...CONFIG.burst,
      ...(mode.burst || {}),
    };
  }

  /**
   * Durata della fase build-up per l'onda `waveIndex` (0-based).
   * Supporta incremento fisso (`waveBuildUpStepMs`), moltiplicatore (`waveBuildUpMultiplier`) o entrambi,
   * con limite superiore `maxBuildUpDurationMs`.
   */
  function getWaveBuildUpDurationMs(w, waveIndex) {
    const base = Math.max(1000, w.buildUpDurationMs);
    const mult = Math.max(0.1, w.waveBuildUpMultiplier ?? 1);
    const step = w.waveBuildUpStepMs ?? 0;
    const raw = base * mult ** waveIndex + waveIndex * step;
    const maxDur =
      typeof w.maxBuildUpDurationMs === 'number' && w.maxBuildUpDurationMs > 0
        ? Math.max(base, w.maxBuildUpDurationMs)
        : Infinity;
    return clamp(raw, 1000, maxDur);
  }

  /**
   * Calcola in forma pura lo stato dell'onda corrente a partire dal tempo di gioco
   * (gameTimeMs). Non mantiene stato interno, quindi resta immune alle pause.
   */
  function getWaveSnapshot(gameTimeMs) {
    const mode = getMode();
    const t = mode.timing;
    const p = mode.patterns;
    const w = mode.waves;
    const b = getBurstConfig(mode);

    if (!w || !w.enabled) {
      return {
        wave: 1,
        wavePhase: 'steady',
        spawnIntervalMs: t.spawnIntervalMs,
        approachTimeMs: t.approachTimeMs,
        doubleTapChance: p.doubleTapChance,
        swipeChance: p.swipeChance,
        burstChance: b.enabled ? b.chance : 0,
        burstSpacingMs: b.spacingMs,
        allowDouble: true,
        allowBurst: Boolean(b.enabled),
      };
    }

    const breatherMs = Math.max(0, w.breatherDurationMs);
    const safeTime = Math.max(0, gameTimeMs);
    const hasGrowth = (w.waveBuildUpStepMs ?? 0) !== 0 || (w.waveBuildUpMultiplier ?? 1) !== 1;

    let waveIndex = 0;
    let inCycleMs = safeTime;
    let buildUpMs = getWaveBuildUpDurationMs(w, 0);

    if (!hasGrowth) {
      const cycleMs = Math.max(1000, buildUpMs + breatherMs);
      waveIndex = Math.floor(safeTime / cycleMs);
      inCycleMs = safeTime % cycleMs;
    } else {
      const maxDur =
        typeof w.maxBuildUpDurationMs === 'number' && w.maxBuildUpDurationMs > 0
          ? Math.max(buildUpMs, w.maxBuildUpDurationMs)
          : Infinity;

      while (inCycleMs >= buildUpMs + breatherMs) {
        inCycleMs -= buildUpMs + breatherMs;
        waveIndex += 1;
        buildUpMs = getWaveBuildUpDurationMs(w, waveIndex);

        // Una volta raggiunto il tetto massimo, salta le onde rimanenti in O(1)
        if (buildUpMs >= maxDur) {
          const cappedCycleMs = Math.max(1000, buildUpMs + breatherMs);
          const extraWaves = Math.floor(inCycleMs / cappedCycleMs);
          waveIndex += extraWaves;
          inCycleMs -= extraWaves * cappedCycleMs;
          break;
        }
      }
    }

    const isBreather = inCycleMs >= buildUpMs;

    const baseInterval = t.spawnIntervalMs + waveIndex * w.waveIntervalStepMs;
    const baseApproach = t.approachTimeMs + waveIndex * w.waveApproachStepMs;
    const waveDoubleChance = Math.min(
      w.maxDoubleTapChance,
      p.doubleTapChance + waveIndex * w.waveDoubleChanceStep
    );
    const waveSwipeChance = Math.min(
      w.maxSwipeChance,
      p.swipeChance + waveIndex * w.waveSwipeChanceStep
    );
    const waveBurstChance = Math.min(
      w.maxBurstChance ?? b.chance,
      b.chance + waveIndex * (w.waveBurstChanceStep ?? 0)
    );
    const waveBurstSpacingMs = Math.max(
      w.minBurstSpacingMs ?? 65,
      b.spacingMs + waveIndex * (w.waveBurstSpacingStepMs ?? 0)
    );

    if (isBreather) {
      const allowBurstInBreather = Boolean(b.enabled && !b.disableInBreather);
      return {
        wave: waveIndex + 1,
        wavePhase: 'breather',
        buildUpDurationMs: buildUpMs,
        spawnIntervalMs: Math.min(
          t.spawnIntervalMs * 1.15,
          Math.max(w.minSpawnIntervalMs, baseInterval) * w.breatherIntervalMultiplier
        ),
        approachTimeMs: Math.max(w.minApproachTimeMs, baseApproach + w.breatherApproachBonusMs),
        doubleTapChance: w.disableDoublesInBreather ? 0 : waveDoubleChance * 0.5,
        swipeChance: waveSwipeChance * w.breatherSwipeMultiplier,
        burstChance: allowBurstInBreather ? waveBurstChance * 0.4 : 0,
        burstSpacingMs: waveBurstSpacingMs,
        allowDouble: !w.disableDoublesInBreather,
        allowBurst: allowBurstInBreather,
      };
    }

    const buildProgress = clamp(inCycleMs / buildUpMs, 0, 1);
    return {
      wave: waveIndex + 1,
      wavePhase: 'buildup',
      buildUpDurationMs: buildUpMs,
      spawnIntervalMs: Math.max(
        w.minSpawnIntervalMs,
        baseInterval + buildProgress * w.intraWaveIntervalDeltaMs
      ),
      approachTimeMs: Math.max(
        w.minApproachTimeMs,
        baseApproach + buildProgress * w.intraWaveApproachDeltaMs
      ),
      doubleTapChance: waveDoubleChance,
      swipeChance: waveSwipeChance,
      burstChance: b.enabled ? waveBurstChance : 0,
      burstSpacingMs: waveBurstSpacingMs,
      allowDouble: true,
      allowBurst: Boolean(b.enabled),
    };
  }

  /**
   * Calcola i limiti orizzontali normalizzati (0..1) per il pollice richiesto,
   * lasciando i margini laterali e la fascia centrale libera.
   */
  function getSideBoundsX(side) {
    const { marginX, centerGapX } = CONFIG.comfortZone;
    const halfGap = centerGapX / 2;

    if (side === 'left') {
      return { minX: marginX, maxX: 0.5 - halfGap };
    }
    return { minX: 0.5 + halfGap, maxX: 1 - marginX };
  }

  /**
   * Campiona una coordinata normalizzata dentro la comfort zone per un lato,
   * evitando sovrapposizioni ravvicinate con il target precedente sullo stesso lato.
   */
  function pickNormalizedPosition(side, preferredY = null) {
    const { top, bottom, minDistanceFromPrevNormalized, doubleTapMaxVerticalDelta } =
      CONFIG.comfortZone;
    const { minX, maxX } = getSideBoundsX(side);
    const prev = lastPosBySide[side];

    let candidate = { nx: (minX + maxX) / 2, ny: (top + bottom) / 2 };

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const nx = randomRange(minX, maxX);
      const ny =
        preferredY === null
          ? randomRange(top, bottom)
          : clamp(
              preferredY + randomRange(-doubleTapMaxVerticalDelta, doubleTapMaxVerticalDelta),
              top,
              bottom
            );

      candidate = { nx, ny };

      if (!prev || distance(candidate, prev) >= minDistanceFromPrevNormalized) {
        break;
      }
    }

    lastPosBySide[side] = candidate;
    return candidate;
  }

  /**
   * Sceglie il lato SX/DX rispettando alternationChance del preset attivo
   * e imponendo un tetto massimo di ripetizioni consecutive sullo stesso pollice.
   */
  function pickNextSide() {
    const mode = getMode();
    const maxSame = CONFIG.patterns.maxConsecutiveSameSide;
    const mustAlternate = sameSideStreak >= maxSame;
    const shouldAlternate = mustAlternate || Math.random() < mode.patterns.alternationChance;

    const side = shouldAlternate ? (lastSingleSide === 'left' ? 'right' : 'left') : lastSingleSide;
    if (side === lastSingleSide) {
      sameSideStreak += 1;
    } else {
      sameSideStreak = 1;
      lastSingleSide = side;
    }
    return side;
  }

  /**
   * Sceglie una direzione di swipe comoda per il pollice evitando di puntare
   * contro il bordo dello schermo quando il target nasce vicino ai margini.
   */
  function pickSwipeDirection(pos) {
    const { top, bottom, marginX } = CONFIG.comfortZone;
    const edgeBuffer = 0.08;

    const allowed = SWIPE_DIRECTIONS.filter((dir) => {
      if (dir.name === 'left' && pos.nx < marginX + edgeBuffer) {
        return false;
      }
      if (dir.name === 'right' && pos.nx > 1 - marginX - edgeBuffer) {
        return false;
      }
      if (dir.name === 'up' && pos.ny < top + edgeBuffer) {
        return false;
      }
      if (dir.name === 'down' && pos.ny > bottom - edgeBuffer) {
        return false;
      }
      return true;
    });

    const pool = allowed.length > 0 ? allowed : SWIPE_DIRECTIONS;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  /**
   * Genera `nodeCount` punti equidistanziati lungo un arco quadratico di Bézier
   * contenuto interamente nella fascia della comfort zone del pollice `side`.
   * Poiché P0, P1 e P2 stanno nel rettangolo convesso [minX, maxX] x [top, bottom],
   * la proprietà dell'inviluppo convesso garantisce 0 sconfinamenti fuori comfort zone.
   */
  function buildBurstArcPositions(side, nodeCount, burstCfg) {
    const { top, bottom } = CONFIG.comfortZone;
    const { minX, maxX } = getSideBoundsX(side);
    const zoneH = bottom - top;
    const sideW = maxX - minX;
    const padY = 0.025;
    const usableH = Math.max(0.1, zoneH - padY * 2);

    const minSpacing = burstCfg.minNodeSpacingNormalized || 0.075;
    const minRequiredSpan = (nodeCount - 1) * minSpacing;
    const targetSpanY = clamp(
      zoneH * (burstCfg.arcSpanRatio || 0.52),
      Math.min(usableH, minRequiredSpan),
      usableH
    );

    const topY = randomRange(top + padY, Math.max(top + padY, bottom - padY - targetSpanY));
    const bottomY = topY + targetSpanY;

    // Direzione naturale del pollice (dal basso verso l'alto o viceversa)
    const sweepUp = Math.random() < 0.55;
    const y0 = sweepUp ? bottomY : topY;
    const y2 = sweepUp ? topY : bottomY;

    // L'arco si incurva dolcemente verso il centro schermo seguendo la rotazione naturale del pollice
    const outerMin = side === 'left' ? minX + sideW * 0.08 : maxX - sideW * 0.36;
    const outerMax = side === 'left' ? minX + sideW * 0.36 : maxX - sideW * 0.08;
    const x0 = randomRange(outerMin, outerMax);
    const x2 = randomRange(outerMin, outerMax);

    const bendDir = side === 'left' ? 1 : -1;
    const bendStrength = sideW * (burstCfg.arcCurveBendRatio || 0.42);
    const midX = (x0 + x2) * 0.5;
    // Punto di controllo P1 leggermente spinto verso il bordo interno della fascia del pollice
    const x1 = clamp(midX + bendDir * (bendStrength + sideW * 0.35), minX, maxX);
    const y1 = (y0 + y2) * 0.5;

    function evalBezier(u) {
      const inv = 1 - u;
      return {
        nx: inv * inv * x0 + 2 * inv * u * x1 + u * u * x2,
        ny: inv * inv * y0 + 2 * inv * u * y1 + u * u * y2,
      };
    }

    // Derivata analitica B'(u) in coordinate normalizzate: il renderer scala per (width, height)
    // così l'orientamento dei nodi concavi e della freccia Start resta esatto su ogni aspect ratio.
    function evalTangent(u) {
      return {
        tangentNx: 2 * (1 - u) * (x1 - x0) + 2 * u * (x2 - x1),
        tangentNy: 2 * (1 - u) * (y1 - y0) + 2 * u * (y2 - y1),
      };
    }

    // Campionamento uniforme per lunghezza d'arco così i nodi risultano equidistanti durante lo sweep
    const samples = 24;
    const lut = [{ u: 0, len: 0, ...evalBezier(0) }];
    for (let s = 1; s <= samples; s += 1) {
      const u = s / samples;
      const pt = evalBezier(u);
      const prev = lut[s - 1];
      lut.push({
        u,
        len: prev.len + distance(prev, pt),
        ...pt,
      });
    }

    const totalLen = lut[lut.length - 1].len || 1;
    const positions = [];
    for (let i = 0; i < nodeCount; i += 1) {
      const targetLen = (i / Math.max(1, nodeCount - 1)) * totalLen;
      let seg = 1;
      while (seg < lut.length - 1 && lut[seg].len < targetLen) {
        seg += 1;
      }
      const a = lut[seg - 1];
      const b = lut[seg];
      const segSpan = Math.max(1e-6, b.len - a.len);
      const t = clamp((targetLen - a.len) / segSpan, 0, 1);
      const u = a.u + (b.u - a.u) * t;
      const pt = evalBezier(u);
      const tan = evalTangent(u);
      positions.push({
        nx: pt.nx,
        ny: pt.ny,
        tangentNx: tan.tangentNx,
        tangentNy: tan.tangentNy,
      });
    }

    return positions;
  }

  function createTarget({
    type,
    side,
    pairId,
    nx,
    ny,
    spawnTime,
    approachTimeMs,
    hitTime = spawnTime + approachTimeMs,
    direction = null,
    angleRad = 0,
    chainId = null,
    chainIndex = 0,
    chainTotal = 0,
    tangentNx = 0,
    tangentNy = -1,
  }) {
    return {
      id: nextTargetId++,
      type,
      side,
      pairId,
      chainId,
      chainIndex,
      chainTotal,
      tangentNx,
      tangentNy,
      nx,
      ny,
      spawnTime,
      approachTimeMs,
      hitTime,
      status: 'active', // 'active' | 'armed' (double) | 'tracking' (swipe)
      armedAt: null,
      armedPointerId: null,
      armedGrade: null,
      // Metadati specifici per i target swipe direzionali
      direction,
      angleRad,
      swipePointerId: null,
      swipeStartX: 0,
      swipeStartY: 0,
      swipeStartTime: null,
      swipeCurrentX: 0,
      swipeCurrentY: 0,
    };
  }

  function next(gameNow) {
    const mode = getMode();
    const burstCfg = getBurstConfig(mode);
    const snapshot = getWaveSnapshot(gameNow);

    const minBetweenBursts =
      burstCfg.minPatternsBetweenBursts ?? CONFIG.burst.minPatternsBetweenBursts;
    const maxBetweenBursts =
      burstCfg.maxPatternsBetweenBursts ?? CONFIG.burst.maxPatternsBetweenBursts;

    const canSpawnBurst = snapshot.allowBurst && patternsSinceBurst >= minBetweenBursts;
    const forceBurst =
      canSpawnBurst && maxBetweenBursts > 0 && patternsSinceBurst >= maxBetweenBursts;
    // Valutato prima del double-tap (dopo il cooldown) così i double-tap frequenti non "affamano" il burst
    const spawnBurst = forceBurst || (canSpawnBurst && Math.random() < snapshot.burstChance);

    if (spawnBurst) {
      patternsSinceBurst = 0;
      // Azzera il contatore double per evitare un double-tap a ridosso della chiusura catena
      singlesSinceDouble = 0;

      const side = pickNextSide();
      const minNodes = Math.max(2, Math.round(burstCfg.minNodes || 3));
      const maxNodes = Math.max(minNodes, Math.round(burstCfg.maxNodes || 5));
      const nodeCount = minNodes + Math.floor(Math.random() * (maxNodes - minNodes + 1));
      const positions = buildBurstArcPositions(side, nodeCount, burstCfg);
      const chainId = nextChainId++;
      const spacingMs = snapshot.burstSpacingMs;
      const approachMs = snapshot.approachTimeMs;

      lastPosBySide[side] = positions[positions.length - 1];

      const targets = positions.map((pos, index) =>
        createTarget({
          type: 'burst',
          side,
          pairId: null,
          chainId,
          chainIndex: index,
          chainTotal: nodeCount,
          nx: pos.nx,
          ny: pos.ny,
          tangentNx: pos.tangentNx,
          tangentNy: pos.tangentNy,
          spawnTime: gameNow,
          // Congelato allo spawn su ogni nodo per evitare salti tra fasi di onda
          approachTimeMs: approachMs,
          hitTime: gameNow + approachMs + index * spacingMs,
        })
      );

      const chainSpanMs = (nodeCount - 1) * spacingMs;
      const postDelayMul = burstCfg.postChainDelayMultiplier ?? CONFIG.burst.postChainDelayMultiplier;

      return {
        targets,
        // Copre l'intera durata della catena + respiro prima del pattern successivo
        nextSpawnDelayMs: chainSpanMs + snapshot.spawnIntervalMs * postDelayMul,
        wave: snapshot.wave,
        wavePhase: snapshot.wavePhase,
      };
    }

    const canSpawnDouble =
      snapshot.allowDouble && singlesSinceDouble >= mode.patterns.minSinglesBetweenDoubles;
    const spawnDouble = canSpawnDouble && Math.random() < snapshot.doubleTapChance;

    if (spawnDouble) {
      singlesSinceDouble = 0;
      patternsSinceBurst += 1;
      const pairId = nextPairId++;
      const leftPos = pickNormalizedPosition('left');
      const rightPos = pickNormalizedPosition('right', leftPos.ny);

      return {
        targets: [
          createTarget({
            type: 'double',
            side: 'left',
            pairId,
            nx: leftPos.nx,
            ny: leftPos.ny,
            spawnTime: gameNow,
            approachTimeMs: snapshot.approachTimeMs,
          }),
          createTarget({
            type: 'double',
            side: 'right',
            pairId,
            nx: rightPos.nx,
            ny: rightPos.ny,
            spawnTime: gameNow,
            approachTimeMs: snapshot.approachTimeMs,
          }),
        ],
        // Leggero respiro extra dopo una coppia simultanea
        nextSpawnDelayMs: snapshot.spawnIntervalMs * mode.patterns.doublePostDelayMultiplier,
        wave: snapshot.wave,
        wavePhase: snapshot.wavePhase,
      };
    }

    singlesSinceDouble += 1;
    patternsSinceBurst += 1;
    const side = pickNextSide();
    const pos = pickNormalizedPosition(side);
    const spawnSwipe = Math.random() < snapshot.swipeChance;

    if (spawnSwipe) {
      const dir = pickSwipeDirection(pos);
      return {
        targets: [
          createTarget({
            type: 'swipe',
            side,
            pairId: null,
            nx: pos.nx,
            ny: pos.ny,
            spawnTime: gameNow,
            approachTimeMs: snapshot.approachTimeMs,
            direction: dir.name,
            angleRad: dir.angleRad,
          }),
        ],
        nextSpawnDelayMs: snapshot.spawnIntervalMs,
        wave: snapshot.wave,
        wavePhase: snapshot.wavePhase,
      };
    }

    return {
      targets: [
        createTarget({
          type: 'tap',
          side,
          pairId: null,
          nx: pos.nx,
          ny: pos.ny,
          tangentNx: pos.tangentNx,
          tangentNy: pos.tangentNy,
          spawnTime: gameNow,
          approachTimeMs: snapshot.approachTimeMs,
        }),
      ],
      nextSpawnDelayMs: snapshot.spawnIntervalMs,
      wave: snapshot.wave,
      wavePhase: snapshot.wavePhase,
    };
  }

  function reset(nextModeId = modeId) {
    if (Object.prototype.hasOwnProperty.call(MODES, nextModeId)) {
      modeId = nextModeId;
    }
    const mode = getMode();
    nextTargetId = 1;
    nextPairId = 1;
    nextChainId = 1;
    lastSingleSide = 'right';
    sameSideStreak = 0;
    singlesSinceDouble = mode.patterns.minSinglesBetweenDoubles;
    patternsSinceBurst = 0;
    lastPosBySide.left = null;
    lastPosBySide.right = null;
  }

  return {
    next,
    reset,
    getWaveSnapshot,
  };
}
