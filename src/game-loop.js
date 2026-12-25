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
    // Screen shake in corso ({ startedAt, durationMs, intensityPx }) o null
    shake: null,
    // Timestamp (performance.now) dell'ultimo colpo riuscito, usato dal pulse del glow di combo
    lastComboAt: null,
  };

  let rafId = null;
  let running = false;
  let lastFrameTime = 0;
  let nextSpawnTime = 0;

  function vibrate(durationMs) {
    // Feature-check: iOS Safari non espone navigator.vibrate
    if (!CONFIG.haptics.enabled || !navigator.vibrate) {
      return;
    }
    navigator.vibrate(durationMs);
  }

  function randomRange(min, max) {
    return min + Math.random() * (max - min);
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

  /** Testo floating PERFECT / GOOD / MISS (disattivabile da CONFIG.juice.floatingText). */
  function pushJudgmentLabel(nx, ny, text, color, now) {
    if (!CONFIG.juice.floatingText.enabled) {
      return;
    }
    state.effects.push({
      kind: 'label',
      nx,
      ny,
      text,
      color,
      createdAt: now,
      durationMs: CONFIG.effects.judgmentDurationMs,
    });
  }

  /**
   * Particelle leggere. Le direzioni sono pre-calcolate qui; il renderer le anima in forma chiusa
   * (posizione = f(t)), senza integrare fisica frame per frame.
   * directionRad === null -> burst radiale (angoli equidistribuiti + jitter);
   * altrimenti cono di apertura swipeConeDeg centrato sulla direzione reale del flick.
   */
  function pushParticles(nx, ny, color, now, directionRad = null) {
    const cfg = CONFIG.juice.particles;
    if (!cfg.enabled || cfg.count <= 0) {
      return;
    }

    const coneRad = (cfg.swipeConeDeg * Math.PI) / 180;
    const particles = [];
    for (let i = 0; i < cfg.count; i += 1) {
      const angle =
        directionRad === null
          ? (i / cfg.count) * Math.PI * 2 + randomRange(-0.25, 0.25)
          : directionRad + randomRange(-0.5, 0.5) * coneRad;

      particles.push({
        cos: Math.cos(angle),
        sin: Math.sin(angle),
        distancePx: randomRange(cfg.distanceMinPx, cfg.distanceMaxPx),
        sizePx: randomRange(cfg.sizeMinPx, cfg.sizeMaxPx),
      });
    }

    state.effects.push({
      kind: 'particles',
      nx,
      ny,
      color,
      particles,
      createdAt: now,
      durationMs: cfg.durationMs,
    });
  }

  function triggerShake(now) {
    const cfg = CONFIG.juice.shake;
    if (!cfg.enabled) {
      return;
    }
    state.shake = { startedAt: now, durationMs: cfg.durationMs, intensityPx: cfg.intensityPx };
  }

  function pushHitEffects(target, grade, now, { withLabel = true, directionRad = null } = {}) {
    const color = getGradeColor(grade);
    const juice = CONFIG.juice;

    // Anello d'onda che si espande e sfuma
    state.effects.push({
      kind: 'ring',
      nx: target.nx,
      ny: target.ny,
      color,
      expandScale: juice.wave.expandScale,
      createdAt: now,
      durationMs: juice.wave.durationMs,
    });

    if (juice.colorFlash.enabled) {
      state.effects.push({
        kind: 'flash',
        nx: target.nx,
        ny: target.ny,
        color,
        createdAt: now,
        durationMs: CONFIG.effects.hitPulseDurationMs * 0.75,
      });
    }

    // Pop elastico: il target è già stato rimosso, quindi il renderer ridisegna uno snapshot
    if (juice.pop.enabled) {
      state.effects.push({
        kind: 'pop',
        nx: target.nx,
        ny: target.ny,
        snapshot: { type: target.type, side: target.side, status: 'active' },
        createdAt: now,
        durationMs: juice.pop.durationMs,
      });
    }

    if (withLabel) {
      pushJudgmentLabel(
        target.nx,
        target.ny,
        grade === 'perfect' ? 'PERFECT' : 'GOOD',
        color,
        now
      );
    }

    pushParticles(target.nx, target.ny, color, now, directionRad);
  }

  /** flickAngleRad è la direzione reale del gesto (non quella richiesta dal target). */
  function pushSwipeHitEffects(target, grade, now, flickAngleRad) {
    pushHitEffects(target, grade, now, { directionRad: flickAngleRad });
    state.effects.push({
      kind: 'swipeStreak',
      nx: target.nx,
      ny: target.ny,
      angleRad: target.angleRad,
      color: getGradeColor(grade),
      createdAt: now,
      durationMs: CONFIG.effects.hitPulseDurationMs,
    });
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
      );

      if (CONFIG.juice.floatingText.showMiss) {
        pushJudgmentLabel(target.nx, target.ny, 'MISS', CONFIG.colors.missFeedback, now);
      }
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

  /**
   * Calcola la minima differenza angolare non orientata tra due angoli in radianti,
   * normalizzata nell'intervallo [0, PI] per evitare salti al passaggio ±PI.
   */
  function angularDifferenceRad(a, b) {
    let diff = Math.abs(a - b) % (Math.PI * 2);
    if (diff > Math.PI) {
      diff = Math.PI * 2 - diff;
    }
    return diff;
  }

  function findTrackingSwipeByPointer(pointerId) {
    return (
      state.targets.find(
        (target) =>
          target.type === 'swipe' &&
          target.status === 'tracking' &&
          target.swipePointerId === pointerId
      ) || null
    );
  }

  function awardPoints(grade, isDouble, isSwipe = false) {
    const basePoints =
      grade === 'perfect' ? CONFIG.scoring.perfectPoints : CONFIG.scoring.goodPoints;
    let points = basePoints;
    if (isDouble) {
      points = Math.round(basePoints * 2 * CONFIG.scoring.doubleTapBonusMultiplier);
    } else if (isSwipe) {
      points = Math.round(basePoints * CONFIG.scoring.swipeBonusMultiplier);
    }

    state.score += points;
    state.combo += 1;
    state.lastComboAt = performance.now();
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

      let grade = null;
      if (target.type === 'swipe') {
        // Consente di agganciare il pollice leggermente prima per chiudere uno flick rapido a tempo
        const deltaMs = pointer.time - target.hitTime;
        const earliestTouchMs = -(CONFIG.timing.goodWindowMs + CONFIG.swipe.earlyTouchGraceMs);
        if (deltaMs < earliestTouchMs || deltaMs > CONFIG.timing.goodWindowMs) {
          continue;
        }
        grade = evaluateTimingGrade(deltaMs) || 'good';
      } else {
        grade = evaluateTimingGrade(pointer.time - target.hitTime);
        if (!grade) {
          continue;
        }
      }

      if (!bestCandidate || target.hitTime < bestCandidate.hitTime) {
        bestCandidate = target;
        bestGrade = grade;
      }
    }

    if (!bestCandidate) {
      return;
    }

    // Caso 0: swipe direzionale — aggancia questo pointerId in modo indipendente dall'altro pollice
    if (bestCandidate.type === 'swipe') {
      bestCandidate.status = 'tracking';
      bestCandidate.swipePointerId = pointer.pointerId;
      bestCandidate.swipeStartX = pointer.x;
      bestCandidate.swipeStartY = pointer.y;
      bestCandidate.swipeStartTime = pointer.time;
      bestCandidate.swipeCurrentX = pointer.x;
      bestCandidate.swipeCurrentY = pointer.y;
      return;
    }

    // Caso 1: tap singolo
    if (bestCandidate.type === 'tap') {
      removeTargetsByIds(new Set([bestCandidate.id]));
      awardPoints(bestGrade, false);
      pushHitEffects(bestCandidate, bestGrade, pointer.time);
      audio.playHit({ kind: 'tap', grade: bestGrade, combo: state.combo });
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
      audio.playArm(state.combo);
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

    // Un solo testo, centrato tra i due nodi; ring/pop/particelle su entrambi
    pushHitEffects(partner, combinedGrade, pointer.time, { withLabel: false });
    pushHitEffects(bestCandidate, combinedGrade, pointer.time, { withLabel: false });
    pushJudgmentLabel(
      (partner.nx + bestCandidate.nx) / 2,
      (partner.ny + bestCandidate.ny) / 2,
      combinedGrade === 'perfect' ? 'PERFECT' : 'GOOD',
      getGradeColor(combinedGrade),
      pointer.time
    );
    if (CONFIG.juice.shake.onDouble) {
      triggerShake(pointer.time);
    }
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

    audio.playHit({ kind: 'double', grade: combinedGrade, combo: state.combo });
    vibrate(CONFIG.haptics.doubleHitDurationMs);
  }

  /**
   * Valuta lo swipe associato a uno specifico pointerId (sia su pointermove che su pointerup,
   * così anche gli flick ultra-rapidi con pochi campioni vengono sempre riconosciuti).
   */
  function evaluateSwipeGesture(target, pointer, isRelease) {
    target.swipeCurrentX = pointer.x;
    target.swipeCurrentY = pointer.y;

    const dx = pointer.x - target.swipeStartX;
    const dy = pointer.y - target.swipeStartY;
    const distancePx = Math.hypot(dx, dy);

    if (distancePx < CONFIG.swipe.minDistancePx) {
      if (isRelease) {
        // Rilascio troppo corto: libera il target se c'è ancora finestra utile
        target.status = 'active';
        target.swipePointerId = null;
        target.swipeStartTime = null;
      }
      return;
    }

    const elapsedMs = Math.max(1, pointer.time - target.swipeStartTime);
    const speedPxPerSec = (distancePx / elapsedMs) * 1000;
    const gestureAngle = Math.atan2(dy, dx);
    const angleDiff = angularDifferenceRad(gestureAngle, target.angleRad);
    const maxAngleRad = (CONFIG.swipe.angleToleranceDeg * Math.PI) / 180;

    if (angleDiff > maxAngleRad) {
      registerMiss([target], pointer.time);
      return;
    }

    if (speedPxPerSec < CONFIG.swipe.minSpeedPxPerSec) {
      if (isRelease) {
        registerMiss([target], pointer.time);
      }
      return;
    }

    // Usa il timing migliore tra inizio e chiusura dello flick per premiare gesti rapidi sul beat
    const deltaStart = target.swipeStartTime - target.hitTime;
    const deltaNow = pointer.time - target.hitTime;
    const bestDelta = Math.abs(deltaNow) <= Math.abs(deltaStart) ? deltaNow : deltaStart;
    const grade = evaluateTimingGrade(bestDelta) || 'good';

    removeTargetsByIds(new Set([target.id]));
    awardPoints(grade, false, true);
    pushSwipeHitEffects(target, grade, pointer.time, gestureAngle);
    if (CONFIG.juice.shake.onSwipe) {
      triggerShake(pointer.time);
    }
    audio.playHit({ kind: 'swipe', grade, combo: state.combo });
    vibrate(CONFIG.haptics.swipeHitDurationMs);
  }

  function handlePointerMove(pointer) {
    if (!running) {
      return;
    }

    const target = findTrackingSwipeByPointer(pointer.pointerId);
    if (!target) {
      return;
    }

    evaluateSwipeGesture(target, pointer, false);
  }

  function handlePointerUp(pointer) {
    if (!running) {
      return;
    }

    const target = findTrackingSwipeByPointer(pointer.pointerId);
    if (!target) {
      return;
    }

    evaluateSwipeGesture(target, pointer, true);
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
      if (target.swipeStartTime !== null) {
        target.swipeStartTime += skippedMs;
      }
    }

    for (const fx of state.effects) {
      fx.createdAt += skippedMs;
    }

    if (state.shake) {
      state.shake.startedAt += skippedMs;
    }
    if (state.lastComboAt !== null) {
      state.lastComboAt += skippedMs;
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
        (target.status === 'active' || target.status === 'tracking') &&
        now > target.hitTime + CONFIG.timing.missWindowMs;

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

    if (state.shake && now - state.shake.startedAt >= state.shake.durationMs) {
      state.shake = null;
    }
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
    handlePointerMove,
    handlePointerUp,
    getState() {
      return state;
    },
  };
}
