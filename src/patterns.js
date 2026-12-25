import { CONFIG } from './config.js';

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
 * Generatore di pattern: produce tap singoli alternati SX/DX,
 * target swipe direzionali e double-tap simultanei collegati dentro la comfort zone.
 */
export function createPatternGenerator() {
  let nextTargetId = 1;
  let nextPairId = 1;
  let nextSide = 'left';
  let singlesSinceDouble = CONFIG.patterns.minSinglesBetweenDoubles;

  const lastPosBySide = {
    left: null,
    right: null,
  };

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

  function createTarget({ type, side, pairId, nx, ny, spawnTime, direction = null, angleRad = 0 }) {
    return {
      id: nextTargetId++,
      type,
      side,
      pairId,
      nx,
      ny,
      spawnTime,
      hitTime: spawnTime + CONFIG.timing.approachTimeMs,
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

  function next(now) {
    const canSpawnDouble = singlesSinceDouble >= CONFIG.patterns.minSinglesBetweenDoubles;
    const spawnDouble = canSpawnDouble && Math.random() < CONFIG.patterns.doubleTapChance;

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
            spawnTime: now,
          }),
          createTarget({
            type: 'double',
            side: 'right',
            pairId,
            nx: rightPos.nx,
            ny: rightPos.ny,
            spawnTime: now,
          }),
        ],
        // Leggero respiro extra dopo una coppia simultanea
        nextSpawnDelayMs: CONFIG.timing.spawnIntervalMs * 1.15,
      };
    }

    singlesSinceDouble += 1;
    const side = nextSide;
    nextSide = side === 'left' ? 'right' : 'left';

    const pos = pickNormalizedPosition(side);
    const spawnSwipe = Math.random() < CONFIG.patterns.swipeChance;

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
            spawnTime: now,
            direction: dir.name,
            angleRad: dir.angleRad,
          }),
        ],
        nextSpawnDelayMs: CONFIG.timing.spawnIntervalMs,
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
          spawnTime: now,
        }),
      ],
      nextSpawnDelayMs: CONFIG.timing.spawnIntervalMs,
    };
  }

  function reset() {
    nextTargetId = 1;
    nextPairId = 1;
    nextSide = 'left';
    singlesSinceDouble = CONFIG.patterns.minSinglesBetweenDoubles;
    lastPosBySide.left = null;
    lastPosBySide.right = null;
  }

  return {
    next,
    reset,
  };
}
