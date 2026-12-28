import { CONFIG, MODES } from './config.js';

/**
 * Game loop principale con macchina a stati (menu | playing | paused | gameover),
 * clock virtuale basato su offset per congelare il tempo in pausa senza sfasamenti al Resume
 * e clamping di dt per proteggere da lag spike.
 */
export function createGameLoop({
  renderer,
  patternGenerator,
  audio,
  effects,
  initialModeId = CONFIG.storage.defaultMode,
  initialHapticsEnabled = CONFIG.haptics.enabled,
  onPhaseChange,
  onGameOver,
  onZenSessionEnd,
}) {
  const initialMode = Object.prototype.hasOwnProperty.call(MODES, initialModeId)
    ? initialModeId
    : CONFIG.storage.defaultMode;

  const state = {
    phase: 'menu', // 'menu' | 'playing' | 'paused' | 'gameover'
    modeId: initialMode,
    score: 0,
    combo: 0,
    maxCombo: 0,
    health: null,
    maxHealth: null,
    wave: 1,
    wavePhase: 'steady',
    rampProgress: 0,
    isAtCap: false,
    targets: [],
    effects: [],
    // Screen shake in corso ({ startedAt, durationMs, intensityPx }) o null
    shake: null,
    // Micro-hitstop esclusivamente visivo ({ startedAt, durationMs, recoverMs }) o null
    hitstop: null,
    // Effetto visivo milestone di combo ({ threshold, index, startedAt, borderDurationMs, bumpDurationMs, modeId }) o null
    milestone: null,
    // Timestamp (in gameTimeMs) dell'ultimo colpo riuscito / danno subito
    lastComboAt: null,
    lastDamageAt: null,
    // Stato del micro-countdown al Resume (mentre il tempo di gioco resta congelato)
    resuming: false,
    resumeStep: 0,
  };

  let hapticsEnabled = Boolean(initialHapticsEnabled);
  let rafId = null;

  // Stato runtime per catena burst (conteggi, cap danno Arcade, ultimo nodo colpito) senza mutare i target
  const chainTracker = new Map();
  // Associa un pointerId in trascinamento alla sua catena burst attiva (isolamento da swipe/double)
  const burstPointerLocks = new Map();

  /**
   * Clock di gioco virtuale (gameTimeMs = performance.now() - clockOffsetMs):
   * - parte da 0 all'inizio di ogni partita;
   * - i lag spike clampati sommano lo scarto a clockOffsetMs;
   * - in pausa il tempo è congelato a frozenGameTime e al Resume sommiamo l'intera durata
   *   della pausa (incluso l'eventuale countdown) a clockOffsetMs.
   * In questo modo input.js resta invariato (timbra con performance.now()) e ogni evento
   * viene convertito con toGameTime(pointer.time) senza mai mutare i timestamp dei target attivi.
   */
  let clockOffsetMs = 0;
  let lastFrameWallMs = 0;
  let pauseStartedWallMs = null;
  let frozenGameTime = 0;
  let countdownStartedWallMs = 0;
  let nextSpawnTime = 0;

  function getMode() {
    return MODES[state.modeId] || MODES.zen;
  }

  function getBurstConfig() {
    const mode = getMode();
    return {
      ...CONFIG.burst,
      ...(mode.burst || {}),
    };
  }

  function toGameTime(wallMs) {
    return Math.max(0, wallMs - clockOffsetMs);
  }

  function cancelRaf() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function getSnapshot() {
    return {
      phase: state.phase,
      modeId: state.modeId,
      score: state.score,
      combo: state.combo,
      maxCombo: state.maxCombo,
      health: state.health,
      maxHealth: state.maxHealth,
      wave: state.wave,
      wavePhase: state.wavePhase,
      rampProgress: state.rampProgress,
      isAtCap: state.isAtCap,
      resuming: state.resuming,
      resumeStep: state.resumeStep,
    };
  }

  function emitPhaseChange() {
    onPhaseChange?.(getSnapshot());
  }

  function vibrate(durationMs) {
    // Feature-check: iOS Safari non espone navigator.vibrate
    if (!hapticsEnabled || !navigator.vibrate) {
      return;
    }
    navigator.vibrate(durationMs);
  }

  function triggerVisualHitstop(now, { isDouble = false, grade = 'good' } = {}) {
    const hitstop = effects.createVisualHitstop(now, {
      modeId: state.modeId,
      isDouble,
      grade,
    });
    if (hitstop) {
      state.hitstop = hitstop;
    }
  }

  function triggerShake(now) {
    const shake = effects.createShake(now, { modeId: state.modeId });
    if (shake) {
      state.shake = shake;
    }
  }

  function removeTargetsByIds(idsToRemove) {
    state.targets = state.targets.filter((target) => !idsToRemove.has(target.id));
  }

  function releaseTrackingSwipes() {
    for (const target of state.targets) {
      if (target.type === 'swipe' && target.status === 'tracking') {
        target.status = 'active';
        target.swipePointerId = null;
        target.swipeStartTime = null;
      }
    }
    burstPointerLocks.clear();
  }

  function releaseBurstLocksByChain(chainId) {
    for (const [pid, lockedChainId] of burstPointerLocks.entries()) {
      if (lockedChainId === chainId) {
        burstPointerLocks.delete(pid);
      }
    }
  }

  function getOrCreateChainState(target) {
    let chain = chainTracker.get(target.chainId);
    if (!chain) {
      const chainNodes = state.targets
        .filter((t) => t.type === 'burst' && t.chainId === target.chainId)
        .sort((a, b) => a.chainIndex - b.chainIndex);
      const arcPoints =
        chainNodes.length > 0
          ? chainNodes.map((t) => ({ nx: t.nx, ny: t.ny }))
          : [{ nx: target.nx, ny: target.ny }];
      chain = {
        chainId: target.chainId,
        total: target.chainTotal || arcPoints.length,
        hitCount: 0,
        missCount: 0,
        perfectCount: 0,
        damageApplied: 0,
        zenSoftDecayApplied: false,
        lastHitNode: null,
        arcPoints,
      };
      chainTracker.set(target.chainId, chain);
    }
    return chain;
  }

  function isChainHead(target) {
    if (target.type !== 'burst' || target.chainId === null) {
      return false;
    }
    for (const other of state.targets) {
      if (
        other.type === 'burst' &&
        other.chainId === target.chainId &&
        other.status === 'active' &&
        other.chainIndex < target.chainIndex
      ) {
        return false;
      }
    }
    return true;
  }

  function isPointerArmingDouble(pointerId) {
    return state.targets.some(
      (target) => target.status === 'armed' && target.armedPointerId === pointerId
    );
  }

  /**
   * Distanza quadratica tra un punto (px, py) e il segmento [(ax, ay), (bx, by)].
   * Permette di non "saltare" nodi intermedi durante uno sweep rapido del pollice tra due sample pointermove.
   */
  function pointToSegmentDistSq(px, py, ax, ay, bx, by) {
    const vx = bx - ax;
    const vy = by - ay;
    const lenSq = vx * vx + vy * vy;
    if (lenSq <= 1e-6) {
      const dx = px - ax;
      const dy = py - ay;
      return dx * dx + dy * dy;
    }
    const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / lenSq));
    const cx = ax + vx * t;
    const cy = ay + vy * t;
    const dx = px - cx;
    const dy = py - cy;
    return dx * dx + dy * dy;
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
    const timing = getMode().timing;
    const absDelta = Math.abs(deltaMs);
    if (absDelta <= timing.perfectWindowMs) {
      return 'perfect';
    }
    if (absDelta <= timing.goodWindowMs) {
      return 'good';
    }
    return null;
  }

  function computeMissDamage(targetsToFail, healthCfg) {
    const countedPairs = new Set();
    const burstCfg = getBurstConfig();
    const maxChainDamage =
      burstCfg.maxDamagePerChainArcade ?? CONFIG.burst.maxDamagePerChainArcade;
    const nodeMissDamage =
      healthCfg.burstNodeMissDamage ?? Math.round(healthCfg.missDamage * 0.45);
    let totalDamage = 0;

    for (const target of targetsToFail) {
      if (target.pairId !== null) {
        if (countedPairs.has(target.pairId)) {
          continue;
        }
        countedPairs.add(target.pairId);
        totalDamage += healthCfg.doubleMissDamage;
      } else if (target.type === 'burst' && target.chainId !== null) {
        const chain = getOrCreateChainState(target);
        const remainingCap = Math.max(0, maxChainDamage - chain.damageApplied);
        const applied = Math.min(nodeMissDamage, remainingCap);
        chain.damageApplied += applied;
        totalDamage += applied;
      } else {
        totalDamage += healthCfg.missDamage;
      }
    }

    return totalDamage;
  }

  function triggerGameOver(gameNow) {
    cancelRaf();
    releaseTrackingSwipes();
    frozenGameTime = gameNow;
    pauseStartedWallMs = null;
    state.phase = 'gameover';
    state.resuming = false;
    state.resumeStep = 0;

    audio.playGameOver();
    vibrate(CONFIG.haptics.gameOverDurationMs);

    renderer.render(state, frozenGameTime, 0);
    onGameOver?.({
      modeId: state.modeId,
      score: state.score,
      maxCombo: state.maxCombo,
      wave: state.wave,
      rampProgress: state.rampProgress,
      isAtCap: state.isAtCap,
      elapsedMs: gameNow,
    });
    emitPhaseChange();
  }

  function registerMiss(targetsToFail, now) {
    const mode = getMode();
    const ids = new Set(targetsToFail.map((target) => target.id));
    removeTargetsByIds(ids);

    // Aggiorna lo stato delle catene burst coinvolte senza alterare i nodi ancora in volo
    const touchedBurstChains = new Set();
    let shouldApplyZenSoftDecay = false;

    for (const target of targetsToFail) {
      if (target.type === 'burst' && target.chainId !== null) {
        const chain = getOrCreateChainState(target);
        chain.missCount += 1;
        // Spezza la scia consecutiva su un nodo mancato per non collegare oltre un buco
        chain.lastHitNode = null;
        touchedBurstChains.add(chain);
        if (!chain.zenSoftDecayApplied) {
          shouldApplyZenSoftDecay = true;
        }
      } else {
        shouldApplyZenSoftDecay = true;
      }
    }

    // Gestione combo differenziata: riduzione dolce in Zen (max 1 volta per catena), azzeramento in Arcade
    if (mode.combo.missMode === 'soft') {
      if (shouldApplyZenSoftDecay && state.combo > 0) {
        const kept = Math.floor(state.combo * mode.combo.keepRatio);
        state.combo = Math.max(0, Math.min(kept, state.combo - mode.combo.minLoss));
      }
      for (const chain of touchedBurstChains) {
        chain.zenSoftDecayApplied = true;
      }
    } else {
      state.combo = 0;
    }

    state.effects.push(...effects.createMissEffects(targetsToFail, now));

    // Gestione energia/HP in Arcade (con cap cumulativo per catena burst)
    let appliedDamage = 0;
    if (mode.hasGameOver && mode.health && state.health !== null) {
      appliedDamage = computeMissDamage(targetsToFail, mode.health);
      if (appliedDamage > 0) {
        state.health = Math.max(0, state.health - appliedDamage);
        state.lastDamageAt = now;
      }
    }

    // Chiude e ripulisce eventuali catene burst giunte a fine corsa
    for (const chain of touchedBurstChains) {
      if (chain.hitCount + chain.missCount >= chain.total) {
        chainTracker.delete(chain.chainId);
        releaseBurstLocksByChain(chain.chainId);
      }
    }

    if (mode.hasGameOver && state.health !== null && state.health <= 0) {
      triggerGameOver(now);
      return;
    }

    audio.playMiss(state.combo);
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

  function checkComboMilestone(prevCombo, eventTime) {
    const mCfg = CONFIG.juice.milestones;
    if (!mCfg || !mCfg.enabled || !Array.isArray(mCfg.thresholds)) {
      return;
    }
    const milestoneIndex = mCfg.thresholds.findIndex(
      (threshold) => prevCombo < threshold && state.combo >= threshold
    );
    if (milestoneIndex !== -1) {
      state.milestone = {
        threshold: mCfg.thresholds[milestoneIndex],
        index: milestoneIndex,
        startedAt: eventTime,
        borderDurationMs: mCfg.borderPulseDurationMs,
        bumpDurationMs: mCfg.comboBumpDurationMs,
        modeId: state.modeId,
      };
      audio.playComboMilestone?.({
        index: milestoneIndex,
        modeId: state.modeId,
      });
    }
  }

  function awardPoints(grade, isDouble, isSwipe, eventTime) {
    const basePoints =
      grade === 'perfect' ? CONFIG.scoring.perfectPoints : CONFIG.scoring.goodPoints;
    let points = basePoints;
    if (isDouble) {
      points = Math.round(basePoints * 2 * CONFIG.scoring.doubleTapBonusMultiplier);
    } else if (isSwipe) {
      points = Math.round(basePoints * CONFIG.scoring.swipeBonusMultiplier);
    }

    const prevCombo = state.combo;
    state.score += points;
    state.combo += 1;
    state.lastComboAt = eventTime;
    if (state.combo > state.maxCombo) {
      state.maxCombo = state.combo;
    }

    checkComboMilestone(prevCombo, eventTime);

    // Recupero graduale energia in Arcade sui colpi puliti
    const healthCfg = getMode().health;
    if (healthCfg && state.health !== null) {
      let heal = grade === 'perfect' ? healthCfg.perfectHeal : healthCfg.goodHeal;
      if (isDouble) {
        heal *= healthCfg.doubleHealBonus;
      } else if (isSwipe) {
        heal *= healthCfg.swipeHealBonus;
      }
      state.health = Math.min(healthCfg.max, state.health + heal);
    }
  }

  function awardBurstNodePoints(grade, eventTime, { isComplete, chainTotal }) {
    const basePoints =
      grade === 'perfect' ? CONFIG.scoring.perfectPoints : CONFIG.scoring.goodPoints;
    const nodeRatio = CONFIG.scoring.burstNodePointsRatio ?? 0.55;
    let points = Math.round(basePoints * nodeRatio);
    if (isComplete) {
      points += Math.round(chainTotal * (CONFIG.scoring.burstChainCompleteBonusPerNode ?? 45));
    }

    const prevCombo = state.combo;
    state.score += points;
    state.combo += 1;
    state.lastComboAt = eventTime;
    if (state.combo > state.maxCombo) {
      state.maxCombo = state.combo;
    }

    checkComboMilestone(prevCombo, eventTime);

    const healthCfg = getMode().health;
    if (healthCfg && state.health !== null) {
      const baseHeal = grade === 'perfect' ? healthCfg.perfectHeal : healthCfg.goodHeal;
      let heal = baseHeal * (healthCfg.burstNodeHealRatio ?? 0.45);
      if (isComplete) {
        heal += healthCfg.burstCompleteHealBonus ?? 4.5;
      }
      state.health = Math.min(healthCfg.max, state.health + heal);
    }
  }

  function hitBurstNode(target, grade, eventTime, pointerId) {
    const chain = getOrCreateChainState(target);
    const prevHitNode = chain.lastHitNode;

    removeTargetsByIds(new Set([target.id]));
    burstPointerLocks.set(pointerId, target.chainId);

    chain.hitCount += 1;
    if (grade === 'perfect') {
      chain.perfectCount += 1;
    }
    chain.lastHitNode = {
      nx: target.nx,
      ny: target.ny,
      chainIndex: target.chainIndex,
    };

    const isClosed = chain.hitCount + chain.missCount >= chain.total;
    const isComplete = isClosed && chain.missCount === 0;

    awardBurstNodePoints(grade, eventTime, {
      isComplete,
      chainTotal: chain.total,
    });

    state.effects.push(
      ...effects.createBurstHitEffects(target, prevHitNode, grade, eventTime, {
        isChainComplete: isComplete,
        arcPoints: chain.arcPoints,
      })
    );

    audio.playBurstHit({
      chainIndex: target.chainIndex,
      chainTotal: chain.total,
      grade,
      combo: state.combo,
      isComplete,
      modeId: state.modeId,
    });

    if (isComplete) {
      triggerVisualHitstop(eventTime, { isDouble: false, grade });
      if (CONFIG.juice.shake.onBurstComplete) {
        triggerShake(eventTime);
      }
      vibrate(CONFIG.haptics.burstCompleteDurationMs);
    } else {
      vibrate(CONFIG.haptics.burstNodeDurationMs);
    }

    if (isClosed) {
      chainTracker.delete(target.chainId);
      releaseBurstLocksByChain(target.chainId);
    }
  }

  /**
   * Gestisce un singolo evento pointerdown (già marcato con pointerId e performance.now()).
   * Ogni pointerdown può colpire al massimo un target.
   */
  function handlePointerDown(pointer) {
    audio.unlock();

    if (state.phase !== 'playing') {
      return;
    }

    const eventTime = toGameTime(pointer.time);
    const timing = getMode().timing;
    const burstCfg = getBurstConfig();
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

      // Per le catene burst si può colpire solo il prossimo nodo attivo (head) in sequenza
      if (target.type === 'burst' && !isChainHead(target)) {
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
        const deltaMs = eventTime - target.hitTime;
        const earliestTouchMs = -(timing.goodWindowMs + CONFIG.swipe.earlyTouchGraceMs);
        if (deltaMs < earliestTouchMs || deltaMs > timing.goodWindowMs) {
          continue;
        }
        grade = evaluateTimingGrade(deltaMs) || 'good';
      } else if (target.type === 'burst') {
        const deltaMs = eventTime - target.hitTime;
        const earliestBurstMs = -Math.max(timing.goodWindowMs, burstCfg.dragEarlyWindowMs);
        if (deltaMs < earliestBurstMs || deltaMs > timing.goodWindowMs) {
          continue;
        }
        grade = evaluateTimingGrade(deltaMs) || 'good';
      } else {
        grade = evaluateTimingGrade(eventTime - target.hitTime);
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
      bestCandidate.swipeStartTime = eventTime;
      bestCandidate.swipeCurrentX = pointer.x;
      bestCandidate.swipeCurrentY = pointer.y;
      return;
    }

    // Caso 0b: nodo di catena burst-arc (colpibile sia via tap che continuando in drag)
    if (bestCandidate.type === 'burst') {
      hitBurstNode(bestCandidate, bestGrade, eventTime, pointer.pointerId);
      return;
    }

    // Caso 1: tap singolo
    if (bestCandidate.type === 'tap') {
      removeTargetsByIds(new Set([bestCandidate.id]));
      awardPoints(bestGrade, false, false, eventTime);
      state.effects.push(...effects.createHitEffects(bestCandidate, bestGrade, eventTime));
      triggerVisualHitstop(eventTime, { isDouble: false, grade: bestGrade });
      audio.playHit({ kind: 'tap', grade: bestGrade, combo: state.combo });
      vibrate(CONFIG.haptics.hitDurationMs);
      return;
    }

    // Caso 2: double-tap simultaneo collegato
    const partner = findPartner(bestCandidate);

    if (!partner || partner.status !== 'armed') {
      // Primo pollice della coppia: arma il nodo e apre la finestra di tolleranza
      bestCandidate.status = 'armed';
      bestCandidate.armedAt = eventTime;
      bestCandidate.armedPointerId = pointer.pointerId;
      bestCandidate.armedGrade = bestGrade;
      state.effects.push(effects.createArmEffect(bestCandidate, eventTime));
      audio.playArm();
      return;
    }

    // Secondo pollice della coppia: verifica sincronia entro doubleTapToleranceMs
    const syncDeltaMs = Math.abs(eventTime - partner.armedAt);
    if (syncDeltaMs > timing.doubleTapToleranceMs) {
      registerMiss([partner, bestCandidate], eventTime);
      return;
    }

    // Coppia confermata con due pointerId distinti dentro la finestra di tolleranza
    const combinedGrade =
      partner.armedGrade === 'perfect' && bestGrade === 'perfect' ? 'perfect' : 'good';

    removeTargetsByIds(new Set([partner.id, bestCandidate.id]));
    awardPoints(combinedGrade, true, false, eventTime);

    // Un solo testo, centrato tra i due nodi; ring/pop/particelle su entrambi + flash collegamento
    state.effects.push(
      ...effects.createDoubleHitEffects(partner, bestCandidate, combinedGrade, eventTime)
    );
    triggerVisualHitstop(eventTime, { isDouble: true, grade: combinedGrade });
    if (CONFIG.juice.shake.onDouble) {
      triggerShake(eventTime);
    }

    audio.playHit({ kind: 'double', grade: combinedGrade, combo: state.combo });
    vibrate(CONFIG.haptics.doubleHitDurationMs);
  }

  /**
   * Valuta lo swipe associato a uno specifico pointerId (sia su pointermove che su pointerup,
   * così anche gli flick ultra-rapidi con pochi campioni vengono sempre riconosciuti).
   */
  function evaluateSwipeGesture(target, pointer, isRelease) {
    const eventTime = toGameTime(pointer.time);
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

    const elapsedMs = Math.max(1, eventTime - target.swipeStartTime);
    const speedPxPerSec = (distancePx / elapsedMs) * 1000;
    const gestureAngle = Math.atan2(dy, dx);
    const angleDiff = angularDifferenceRad(gestureAngle, target.angleRad);
    const maxAngleRad = (CONFIG.swipe.angleToleranceDeg * Math.PI) / 180;

    if (angleDiff > maxAngleRad) {
      registerMiss([target], eventTime);
      return;
    }

    if (speedPxPerSec < CONFIG.swipe.minSpeedPxPerSec) {
      if (isRelease) {
        registerMiss([target], eventTime);
      }
      return;
    }

    // Usa il timing migliore tra inizio e chiusura dello flick per premiare gesti rapidi sul beat
    const deltaStart = target.swipeStartTime - target.hitTime;
    const deltaNow = eventTime - target.hitTime;
    const bestDelta = Math.abs(deltaNow) <= Math.abs(deltaStart) ? deltaNow : deltaStart;
    const grade = evaluateTimingGrade(bestDelta) || 'good';

    removeTargetsByIds(new Set([target.id]));
    awardPoints(grade, false, true, eventTime);
    state.effects.push(
      ...effects.createSwipeHitEffects(target, grade, eventTime, gestureAngle, distancePx)
    );
    triggerVisualHitstop(eventTime, { isDouble: false, grade });
    if (CONFIG.juice.shake.onSwipe) {
      triggerShake(eventTime);
    }
    audio.playHit({ kind: 'swipe', grade, combo: state.combo });
    vibrate(CONFIG.haptics.swipeHitDurationMs);
  }

  /**
   * Gestisce lo sweep continuo sui nodi di una catena burst durante pointermove.
   * Usa test segmento-cerchio [(prevX, prevY) -> (x, y)] e consente il passaggio fluido
   * su più nodi consecutivi nello stesso sample se il movimento è molto rapido.
   */
  function tryBurstDragHit(pointer) {
    const eventTime = toGameTime(pointer.time);
    const timing = getMode().timing;
    const burstCfg = getBurstConfig();
    const { width, height, targetRadius } = renderer.getMetrics();
    const dragRadius = targetRadius * burstCfg.dragRadiusMultiplier + CONFIG.target.hitSlopPx;
    const dragRadiusSq = dragRadius * dragRadius;
    const prevX = pointer.prevX ?? pointer.x;
    const prevY = pointer.prevY ?? pointer.y;

    for (let step = 0; step < 8; step += 1) {
      const lockedChainId = burstPointerLocks.has(pointer.pointerId)
        ? burstPointerLocks.get(pointer.pointerId)
        : null;

      let candidate = null;
      let candidateGrade = null;

      for (const target of state.targets) {
        if (target.type !== 'burst' || target.status !== 'active') {
          continue;
        }
        if (lockedChainId !== null && target.chainId !== lockedChainId) {
          continue;
        }
        if (!isChainHead(target)) {
          continue;
        }

        const deltaMs = eventTime - target.hitTime;
        if (deltaMs < -burstCfg.dragEarlyWindowMs || deltaMs > timing.goodWindowMs) {
          continue;
        }

        const tx = target.nx * width;
        const ty = target.ny * height;
        if (pointToSegmentDistSq(tx, ty, prevX, prevY, pointer.x, pointer.y) > dragRadiusSq) {
          continue;
        }

        if (!candidate || target.hitTime < candidate.hitTime) {
          candidate = target;
          candidateGrade = Math.abs(deltaMs) <= timing.perfectWindowMs ? 'perfect' : 'good';
        }
      }

      if (!candidate) {
        break;
      }

      const chainId = candidate.chainId;
      hitBurstNode(candidate, candidateGrade, eventTime, pointer.pointerId);

      // Se la catena appena colpita si è chiusa, non sconfinare su altre catene nello stesso drag
      if (!chainTracker.has(chainId)) {
        break;
      }
    }
  }

  function handlePointerMove(pointer) {
    if (state.phase !== 'playing') {
      return;
    }

    // 1. Priorità esclusiva: se il pointerId sta tracciando uno swipe, non può mai toccare burst
    const target = findTrackingSwipeByPointer(pointer.pointerId);
    if (target) {
      evaluateSwipeGesture(target, pointer, false);
      return;
    }

    // 2. Protezione double-tap: un pointerId che sta armando un double-tap non attiva burst
    if (isPointerArmingDouble(pointer.pointerId)) {
      return;
    }

    // 3. Sweep fluido sui nodi attivi della catena burst-arc
    tryBurstDragHit(pointer);
  }

  function handlePointerUp(pointer) {
    burstPointerLocks.delete(pointer.pointerId);

    if (state.phase !== 'playing') {
      return;
    }

    const target = findTrackingSwipeByPointer(pointer.pointerId);
    if (!target) {
      return;
    }

    evaluateSwipeGesture(target, pointer, true);
  }

  function update(gameNow) {
    const timing = getMode().timing;

    // Aggiorna sempre onda / rampa corrente (anche tra uno spawn e il successivo)
    const waveSnap = patternGenerator.getWaveSnapshot(gameNow);
    state.wave = waveSnap.wave;
    state.wavePhase = waveSnap.wavePhase;
    state.rampProgress = waveSnap.rampProgress ?? 0;
    state.isAtCap = Boolean(waveSnap.isAtCap);

    // 1. Spawn nuovi pattern
    if (gameNow >= nextSpawnTime) {
      const generated = patternGenerator.next(gameNow);
      state.targets.push(...generated.targets);
      const firstGenerated = generated.targets[0];
      if (firstGenerated && firstGenerated.type === 'burst' && firstGenerated.chainId !== null) {
        chainTracker.set(firstGenerated.chainId, {
          chainId: firstGenerated.chainId,
          total: firstGenerated.chainTotal,
          hitCount: 0,
          missCount: 0,
          perfectCount: 0,
          damageApplied: 0,
          zenSoftDecayApplied: false,
          lastHitNode: null,
          arcPoints: generated.targets.map((t) => ({ nx: t.nx, ny: t.ny })),
        });
      }
      state.wave = generated.wave;
      state.wavePhase = generated.wavePhase;
      state.rampProgress = generated.rampProgress ?? state.rampProgress;
      state.isAtCap = Boolean(generated.isAtCap);
      nextSpawnTime = gameNow + generated.nextSpawnDelayMs;
    }

    // 2. Controlla scadenza finestre double-tap (armed) e miss temporali
    const failedPairs = new Set();
    const targetsToMiss = [];

    for (const target of state.targets) {
      if (target.pairId !== null && failedPairs.has(target.pairId)) {
        continue;
      }

      const armExpired =
        target.status === 'armed' && gameNow - target.armedAt > timing.doubleTapToleranceMs;

      const timingExpired =
        (target.status === 'active' || target.status === 'tracking') &&
        gameNow > target.hitTime + timing.missWindowMs;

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
      registerMiss(targetsToMiss, gameNow);
      if (state.phase !== 'playing') {
        return;
      }
    }

    // 3. Rimozione effetti visivi terminati
    state.effects = state.effects.filter((fx) => gameNow - fx.createdAt < fx.durationMs);

    if (state.shake && gameNow - state.shake.startedAt >= state.shake.durationMs) {
      state.shake = null;
    }

    if (
      state.hitstop &&
      gameNow - state.hitstop.startedAt >= state.hitstop.durationMs + state.hitstop.recoverMs
    ) {
      state.hitstop = null;
    }

    if (
      state.milestone &&
      gameNow - state.milestone.startedAt >=
        Math.max(state.milestone.borderDurationMs, state.milestone.bumpDurationMs)
    ) {
      state.milestone = null;
    }
  }

  function tick() {
    if (state.phase !== 'playing') {
      return;
    }

    const wallNow = performance.now();
    const rawDtSeconds = (wallNow - lastFrameWallMs) / 1000;
    const clampedDtSeconds = Math.min(Math.max(rawDtSeconds, 0), CONFIG.loop.maxDtSeconds);
    lastFrameWallMs = wallNow;

    // Se il frame ha subito una pausa lunga, sposta l'offset del clock dello scarto soppresso
    if (rawDtSeconds > CONFIG.loop.maxDtSeconds) {
      const skippedMs = (rawDtSeconds - clampedDtSeconds) * 1000;
      clockOffsetMs += skippedMs;
    }

    const gameNow = toGameTime(wallNow);
    update(gameNow);

    if (state.phase !== 'playing') {
      return;
    }

    renderer.render(state, gameNow, clampedDtSeconds);
    rafId = requestAnimationFrame(tick);
  }

  function completeResume(wallNow) {
    cancelRaf();

    // Compensa l'intero intervallo trascorso tra pausa e fine countdown: gameNow riparte esatto
    if (pauseStartedWallMs !== null) {
      clockOffsetMs += wallNow - pauseStartedWallMs;
      pauseStartedWallMs = null;
    }

    lastFrameWallMs = wallNow;
    state.resuming = false;
    state.resumeStep = 0;
    state.phase = 'playing';
    audio.resume();
    emitPhaseChange();

    rafId = requestAnimationFrame(tick);
  }

  function tickCountdown() {
    if (state.phase !== 'paused' || !state.resuming) {
      return;
    }

    const wallNow = performance.now();
    const elapsed = wallNow - countdownStartedWallMs;
    const totalMs = CONFIG.loop.resumeCountdownMs;
    const steps = Math.max(1, CONFIG.loop.resumeCountdownSteps || 3);

    if (elapsed >= totalMs) {
      completeResume(wallNow);
      return;
    }

    const remainingRatio = (totalMs - elapsed) / totalMs;
    const nextStep = Math.min(steps, Math.max(1, Math.ceil(remainingRatio * steps)));

    if (nextStep !== state.resumeStep) {
      state.resumeStep = nextStep;
      audio.playUiTick(nextStep === 1);
      emitPhaseChange();
    }

    rafId = requestAnimationFrame(tickCountdown);
  }

  // ---------- transizioni della macchina a stati ----------

  function startGame(nextModeId = state.modeId) {
    if (state.modeId === 'zen' && state.phase !== 'menu' && state.maxCombo > 0) {
      onZenSessionEnd?.({ maxCombo: state.maxCombo });
    }

    cancelRaf();

    const resolvedModeId = Object.prototype.hasOwnProperty.call(MODES, nextModeId)
      ? nextModeId
      : CONFIG.storage.defaultMode;
    const mode = MODES[resolvedModeId];

    state.phase = 'playing';
    state.modeId = resolvedModeId;
    state.score = 0;
    state.combo = 0;
    state.maxCombo = 0;
    state.health = mode.health ? mode.health.start : null;
    state.maxHealth = mode.health ? mode.health.max : null;
    state.wave = 1;
    state.wavePhase = mode.waves?.enabled ? 'buildup' : mode.scaling?.enabled ? 'ramp' : 'steady';
    state.rampProgress = 0;
    state.isAtCap = false;
    state.targets = [];
    state.effects = [];
    state.shake = null;
    state.hitstop = null;
    state.milestone = null;
    state.lastComboAt = null;
    state.lastDamageAt = null;
    state.resuming = false;
    state.resumeStep = 0;

    chainTracker.clear();
    burstPointerLocks.clear();

    patternGenerator.reset(resolvedModeId);
    renderer.resetVisuals();
    audio.resetTier();
    audio.resume();

    const wallNow = performance.now();
    clockOffsetMs = wallNow;
    lastFrameWallMs = wallNow;
    pauseStartedWallMs = null;
    frozenGameTime = 0;
    nextSpawnTime = mode.timing.initialDelayMs;

    renderer.render(state, 0, 0);
    emitPhaseChange();
    rafId = requestAnimationFrame(tick);
  }

  function pause() {
    // Se il giocatore era nel micro-countdown al Resume, lo interrompiamo restando congelati in pausa
    if (state.phase === 'paused' && state.resuming) {
      cancelRaf();
      state.resuming = false;
      state.resumeStep = 0;
      audio.suspend();
      renderer.render(state, frozenGameTime, 0);
      emitPhaseChange();
      return;
    }

    if (state.phase !== 'playing') {
      return;
    }

    cancelRaf();
    const wallNow = performance.now();
    pauseStartedWallMs = wallNow;
    frozenGameTime = toGameTime(wallNow);

    releaseTrackingSwipes();
    state.phase = 'paused';
    state.resuming = false;
    state.resumeStep = 0;

    audio.suspend();
    renderer.render(state, frozenGameTime, 0);
    emitPhaseChange();
  }

  function resume() {
    if (state.phase !== 'paused' || state.resuming) {
      return;
    }

    const countdownMs = Math.max(0, Number(CONFIG.loop.resumeCountdownMs) || 0);
    const steps = Math.max(1, Number(CONFIG.loop.resumeCountdownSteps) || 3);

    if (countdownMs <= 0) {
      completeResume(performance.now());
      return;
    }

    audio.resume();
    state.resuming = true;
    state.resumeStep = steps;
    countdownStartedWallMs = performance.now();
    emitPhaseChange();
    audio.playUiTick(false);

    rafId = requestAnimationFrame(tickCountdown);
  }

  function restart() {
    startGame(state.modeId);
  }

  function returnToMenu() {
    if (state.modeId === 'zen' && state.phase !== 'menu' && state.maxCombo > 0) {
      onZenSessionEnd?.({ maxCombo: state.maxCombo });
    }

    cancelRaf();
    releaseTrackingSwipes();
    chainTracker.clear();

    state.phase = 'menu';
    state.score = 0;
    state.combo = 0;
    state.maxCombo = 0;
    state.health = null;
    state.maxHealth = null;
    state.wave = 1;
    state.wavePhase = 'steady';
    state.rampProgress = 0;
    state.isAtCap = false;
    state.targets = [];
    state.effects = [];
    state.shake = null;
    state.hitstop = null;
    state.milestone = null;
    state.lastComboAt = null;
    state.lastDamageAt = null;
    state.resuming = false;
    state.resumeStep = 0;
    pauseStartedWallMs = null;
    frozenGameTime = 0;

    audio.resetTier();
    audio.resume();
    renderer.resetVisuals();
    renderer.render(state, 0, 0);
    emitPhaseChange();
  }

  function setMode(nextModeId) {
    if (!Object.prototype.hasOwnProperty.call(MODES, nextModeId)) {
      return;
    }
    state.modeId = nextModeId;
  }

  function setHapticsEnabled(value) {
    hapticsEnabled = Boolean(value);
  }

  /** Ridisegna il frame corrente (utile su resize in menu, pausa o game over). */
  function renderCurrentFrame() {
    const now = state.phase === 'playing' ? toGameTime(performance.now()) : frozenGameTime;
    renderer.render(state, now, 0);
  }

  return {
    startGame,
    pause,
    resume,
    restart,
    returnToMenu,
    setMode,
    setHapticsEnabled,
    renderCurrentFrame,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    getState() {
      return state;
    },
    getSnapshot,
  };
}
