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
  let lastSingleSide = 'right'; // il primo singolo parte naturalmente a sinistra
  let sameSideStreak = 0;
  let singlesSinceDouble = MODES[modeId].patterns.minSinglesBetweenDoubles;

  const lastPosBySide = {
    left: null,
    right: null,
  };

  function getMode() {
    return MODES[modeId] || MODES.zen;
  }

  /**
   * Calcola in forma chiusa lo stato dell'onda corrente a partire dal tempo di gioco
   * (gameTimeMs). Essendo funzione pura di gameTimeMs, resta immune alle pause.
   */
  function getWaveSnapshot(gameTimeMs) {
    const mode = getMode();
    const t = mode.timing;
    const p = mode.patterns;
    const w = mode.waves;

    if (!w || !w.enabled) {
      return {
        wave: 1,
        wavePhase: 'steady',
        spawnIntervalMs: t.spawnIntervalMs,
        approachTimeMs: t.approachTimeMs,
        doubleTapChance: p.doubleTapChance,
        swipeChance: p.swipeChance,
        allowDouble: true,
      };
    }

    const cycleMs = w.buildUpDurationMs + w.breatherDurationMs;
    const safeTime = Math.max(0, gameTimeMs);
    const waveIndex = Math.floor(safeTime / cycleMs);
    const inCycleMs = safeTime % cycleMs;
    const isBreather = inCycleMs >= w.buildUpDurationMs;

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

    if (isBreather) {
      return {
        wave: waveIndex + 1,
        wavePhase: 'breather',
        spawnIntervalMs: Math.min(
          t.spawnIntervalMs * 1.15,
          Math.max(w.minSpawnIntervalMs, baseInterval) * w.breatherIntervalMultiplier
        ),
        approachTimeMs: Math.max(w.minApproachTimeMs, baseApproach + w.breatherApproachBonusMs),
        doubleTapChance: w.disableDoublesInBreather ? 0 : waveDoubleChance * 0.5,
        swipeChance: waveSwipeChance * w.breatherSwipeMultiplier,
        allowDouble: !w.disableDoublesInBreather,
      };
    }

    const buildProgress = clamp(inCycleMs / w.buildUpDurationMs, 0, 1);
    return {
      wave: waveIndex + 1,
      wavePhase: 'buildup',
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
      allowDouble: true,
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

  function createTarget({
    type,
    side,
    pairId,
    nx,
    ny,
    spawnTime,
    approachTimeMs,
    direction = null,
    angleRad = 0,
  }) {
    return {
      id: nextTargetId++,
      type,
      side,
      pairId,
      nx,
      ny,
      spawnTime,
      approachTimeMs,
      hitTime: spawnTime + approachTimeMs,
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
    const snapshot = getWaveSnapshot(gameNow);

    const canSpawnDouble =
      snapshot.allowDouble && singlesSinceDouble >= mode.patterns.minSinglesBetweenDoubles;
    const spawnDouble = canSpawnDouble && Math.random() < snapshot.doubleTapChance;

    if (spawnDouble) {
      singlesSinceDouble = 0;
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
    lastSingleSide = 'right';
    sameSideStreak = 0;
    singlesSinceDouble = mode.patterns.minSinglesBetweenDoubles;
    lastPosBySide.left = null;
    lastPosBySide.right = null;
  }

  return {
    next,
    reset,
    getWaveSnapshot,
  };
}
