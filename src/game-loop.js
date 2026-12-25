import { CONFIG } from './config.js';

/**
 * Game loop principale con requestAnimationFrame, clamping di dt
 * e clock unico basato su performance.now() per timing e armedAt.
 */
export function createGameLoop({ renderer, patternGenerator, audio }) {
  const state = {
    score: 0,
    combo: 0,
    maxCombo: 0,
    targets: [],
    effects: [],
  };

  let rafId = null;
  let running = false;
  let lastFrameTime = 0;
  let nextSpawnTime = 0;

  function vibrate(durationMs) {
    if (!CONFIG.haptics.enabled || typeof navigator.vibrate !== 'function') {
      return;
    }
    navigator.vibrate(durationMs);
  }

  function getGradeColor(grade) {
    if (grade === 'perfect') {
      return CONFIG.colors.perfectFeedback;
    }
    if (grade === 'good') {
      return CONFIG.colors.goodFeedback;
    }
    return CONFIG.colors.missFeedback;
  }

  function pushHitEffects(target, grade, now) {
    const color = getGradeColor(grade);
    state.effects.push(
      {
        kind: 'ring',
        nx: target.nx,
        ny: target.ny,
        color,
        expandScale: 0.9,
        createdAt: now,
        durationMs: CONFIG.effects.hitPulseDurationMs,
      },
      {
        kind: 'flash',
        nx: target.nx,
        ny: target.ny,
        color,
        createdAt: now,
        durationMs: CONFIG.effects.hitPulseDurationMs * 0.75,
      },
      {
        kind: 'label',
        nx: target.nx,
        ny: target.ny,
        text: grade === 'perfect' ? 'PERFECT' : 'GOOD',
        color,
        createdAt: now,
        durationMs: CONFIG.effects.judgmentDurationMs,
      }
    );
  }

  function pushArmEffect(target, now) {
    state.effects.push({
      kind: 'ring',
      nx: target.nx,
      ny: target.ny,
      color: CONFIG.colors.armedStroke,
      expandScale: 0.45,
      createdAt: now,
      durationMs: CONFIG.effects.hitPulseDurationMs * 0.7,
    });
  }

  function pushMissEffects(targetsToMiss, now) {
    for (const target of targetsToMiss) {
      state.effects.push(
        {
          kind: 'ring',
          nx: target.nx,
          ny: target.ny,
          color: CONFIG.colors.missFeedback,
          expandScale: 0.4,
          createdAt: now,
          durationMs: CONFIG.effects.missFadeDurationMs,
        },
        {
          kind: 'label',
          nx: target.nx,
          ny: target.ny,
          text: 'MISS',
          color: CONFIG.colors.missFeedback,
          createdAt: now,
          durationMs: CONFIG.effects.judgmentDurationMs,
        }
      );
    }
  }

  function removeTargetsByIds(idsToRemove) {
    state.targets = state.targets.filter((target) => !idsToRemove.has(target.id));
  }

  function findPartner(target) {
    if (target.pairId === null) {
      return null;
    }
    return (
      state.targets.find((other) => other.pairId === target.pairId && other.id !== target.id) ||
      null
    );
  }

  function evaluateTimingGrade(deltaMs) {
    const absDelta = Math.abs(deltaMs);
    if (absDelta <= CONFIG.timing.perfectWindowMs) {
      return 'perfect';
    }
    if (absDelta <= CONFIG.timing.goodWindowMs) {
      return 'good';
    }
    return null;
  }

  function registerMiss(targetsToFail, now) {
    const ids = new Set(targetsToFail.map((target) => target.id));
    removeTargetsByIds(ids);
    state.combo = 0;
    pushMissEffects(targetsToFail, now);
    audio.playMiss();
    vibrate(CONFIG.haptics.missDurationMs);
  }

  function awardPoints(grade, isDouble) {
    const basePoints =
      grade === 'perfect' ? CONFIG.scoring.perfectPoints : CONFIG.scoring.goodPoints;
    const points = isDouble
      ? Math.round(basePoints * 2 * CONFIG.scoring.doubleTapBonusMultiplier)
      : basePoints;

    state.score += points;
    state.combo += 1;
    if (state.combo > state.maxCombo) {
      state.maxCombo = state.combo;
    }
  }

  /**
   * Gestisce un singolo evento pointerdown (già marcato con pointerId e performance.now()).
   * Ogni pointerdown può colpire al massimo un target.
   */
  function handlePointerDown(pointer) {
    audio.unlock();

    if (!running) {
      return;
    }

    const { width, height, targetRadius } = renderer.getMetrics();
    const hitRadius = targetRadius + CONFIG.target.hitSlopPx;
    const hitRadiusSq = hitRadius * hitRadius;

    // Cerca il target valido più vicino nel tempo tra quelli sotto il pollice
    let bestCandidate = null;
    let bestGrade = null;

    for (const target of state.targets) {
      if (target.status !== 'active') {
        continue;
      }

      // Nei double-tap lo stesso pointerId non può armare e chiudere entrambi i nodi
      const partner = findPartner(target);
      if (partner && partner.status === 'armed' && partner.armedPointerId === pointer.pointerId) {
        continue;
      }

      const tx = target.nx * width;
      const ty = target.ny * height;
      const dx = pointer.x - tx;
      const dy = pointer.y - ty;

      if (dx * dx + dy * dy > hitRadiusSq) {
        continue;
      }

      const grade = evaluateTimingGrade(pointer.time - target.hitTime);
      if (!grade) {
        continue;
      }

      if (!bestCandidate || target.hitTime < bestCandidate.hitTime) {
        bestCandidate = target;
        bestGrade = grade;
      }
    }

    if (!bestCandidate) {
      return;
    }

    // Caso 1: tap singolo
    if (bestCandidate.type === 'tap') {
      removeTargetsByIds(new Set([bestCandidate.id]));
      awardPoints(bestGrade, false);
      pushHitEffects(bestCandidate, bestGrade, pointer.time);
      audio.playHit(bestGrade, false);
      vibrate(CONFIG.haptics.hitDurationMs);
      return;
    }

    // Caso 2: double-tap simultaneo collegato
    const partner = findPartner(bestCandidate);

    if (!partner || partner.status !== 'armed') {
      // Primo pollice della coppia: arma il nodo e apre la finestra di tolleranza
      bestCandidate.status = 'armed';
      bestCandidate.armedAt = pointer.time;
      bestCandidate.armedPointerId = pointer.pointerId;
      bestCandidate.armedGrade = bestGrade;
      pushArmEffect(bestCandidate, pointer.time);
      audio.playArm();
      return;
    }

    // Secondo pollice della coppia: verifica sincronia entro doubleTapToleranceMs
    const syncDeltaMs = Math.abs(pointer.time - partner.armedAt);
    if (syncDeltaMs > CONFIG.timing.doubleTapToleranceMs) {
      registerMiss([partner, bestCandidate], pointer.time);
      return;
    }

    // Coppia confermata con due pointerId distinti dentro la finestra di tolleranza
    const combinedGrade =
      partner.armedGrade === 'perfect' && bestGrade === 'perfect' ? 'perfect' : 'good';

    removeTargetsByIds(new Set([partner.id, bestCandidate.id]));
    awardPoints(combinedGrade, true);

    pushHitEffects(partner, combinedGrade, pointer.time);
    pushHitEffects(bestCandidate, combinedGrade, pointer.time);
    state.effects.push({
      kind: 'linkFlash',
      nx1: partner.nx,
      ny1: partner.ny,
      nx2: bestCandidate.nx,
      ny2: bestCandidate.ny,
      color: getGradeColor(combinedGrade),
      createdAt: pointer.time,
      durationMs: CONFIG.effects.hitPulseDurationMs,
    });

    audio.playHit(combinedGrade, true);
    vibrate(CONFIG.haptics.doubleHitDurationMs);
  }

  /**
   * Se il frame subisce una pausa lunga (cambio tab, notifica), clampa dt e
   * sposta in avanti i timestamp attivi dello scarto soppresso: in questo modo
   * performance.now() resta l'unico clock coerente con input.js senza causare miss ingiusti.
   */
  function compensateClampedPause(skippedMs) {
    nextSpawnTime += skippedMs;

    for (const target of state.targets) {
      target.spawnTime += skippedMs;
      target.hitTime += skippedMs;
      if (target.armedAt !== null) {
        target.armedAt += skippedMs;
      }
    }

    for (const fx of state.effects) {
      fx.createdAt += skippedMs;
    }
  }

  function update(now) {
    // 1. Spawn nuovi pattern
    if (now >= nextSpawnTime) {
      const generated = patternGenerator.next(now);
      state.targets.push(...generated.targets);
      nextSpawnTime = now + generated.nextSpawnDelayMs;
    }

    // 2. Controlla scadenza finestre double-tap (armed) e miss temporali
    const failedPairs = new Set();
    const targetsToMiss = [];

    for (const target of state.targets) {
      if (target.pairId !== null && failedPairs.has(target.pairId)) {
        continue;
      }

      const armExpired =
        target.status === 'armed' &&
        now - target.armedAt > CONFIG.timing.doubleTapToleranceMs;

      const timingExpired =
        target.status === 'active' && now > target.hitTime + CONFIG.timing.missWindowMs;

      if (!armExpired && !timingExpired) {
        continue;
      }

      if (target.pairId !== null) {
        failedPairs.add(target.pairId);
        const partner = findPartner(target);
        targetsToMiss.push(target);
        if (partner) {
          targetsToMiss.push(partner);
        }
      } else {
        targetsToMiss.push(target);
      }
    }

    if (targetsToMiss.length > 0) {
      registerMiss(targetsToMiss, now);
    }

    // 3. Rimozione effetti visivi terminati
    state.effects = state.effects.filter((fx) => now - fx.createdAt < fx.durationMs);
  }

  function tick() {
    if (!running) {
      return;
    }

    const now = performance.now();
    const rawDtSeconds = (now - lastFrameTime) / 1000;
    const clampedDtSeconds = Math.min(Math.max(rawDtSeconds, 0), CONFIG.loop.maxDtSeconds);
    lastFrameTime = now;

    if (rawDtSeconds > CONFIG.loop.maxDtSeconds) {
      const skippedMs = (rawDtSeconds - clampedDtSeconds) * 1000;
      compensateClampedPause(skippedMs);
    }

    update(now);
    renderer.render(state, now);

    rafId = requestAnimationFrame(tick);
  }

  function start() {
    if (running) {
      return;
    }

    running = true;
    const now = performance.now();
    lastFrameTime = now;
    nextSpawnTime = now + CONFIG.timing.initialDelayMs;
    rafId = requestAnimationFrame(tick);
  }

  function stop() {
    running = false;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  return {
    start,
    stop,
    handlePointerDown,
    getState() {
      return state;
    },
  };
}
