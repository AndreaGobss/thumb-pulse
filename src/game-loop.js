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

  function getFlashColor(grade) {
    if (grade === 'perfect') {
      return CONFIG.colors.perfectFlash || CONFIG.colors.perfectFeedback;
    }
    if (grade === 'good') {
      return CONFIG.colors.goodFlash || CONFIG.colors.goodFeedback;
    }
    return CONFIG.colors.missFeedback;
  }

  /**
   * Micro-hitstop puramente visivo (non modifica mai clockOffsetMs né congela input.js).
   * In Zen resta a 0 ms di default; in Arcade si attiva sui double-tap (e opzionalmente sui Perfect).
   */
  function triggerVisualHitstop(now, { isDouble = false, grade = 'good' } = {}) {
    const cfg = CONFIG.juice.hitstop;
    if (!cfg || !cfg.enabled) {
      return;
    }

    const modeScale = cfg.modeScale?.[state.modeId] ?? 1;
    if (modeScale <= 0) {
      return;
    }

    const baseMs = isDouble ? cfg.doubleMs : grade === 'perfect' ? cfg.perfectMs : 0;
    const durationMs = baseMs * modeScale;
    if (durationMs <= 0) {
      return;
    }

    state.hitstop = {
      startedAt: now,
      durationMs,
      recoverMs: Math.max(0, cfg.recoverMs || 0),
    };
  }

  /** Testo floating minimale PERFECT / GOOD (~250 ms) / MISS (disattivabile da CONFIG.juice.floatingText). */
  function pushJudgmentLabel(nx, ny, text, color, now, grade = 'good') {
    const cfg = CONFIG.juice.floatingText;
    if (!cfg.enabled) {
      return;
    }
    const isHit = grade === 'perfect' || grade === 'good';
    state.effects.push({
      kind: 'label',
      nx,
      ny,
      text,
      color,
      grade,
      createdAt: now,
      durationMs: isHit ? cfg.durationMs || 250 : CONFIG.effects.judgmentDurationMs,
    });
  }

  /**
   * Particelle leggere. Le direzioni sono pre-calcolate qui; il renderer le anima in forma chiusa
   * (posizione = f(t)), senza integrare fisica frame per frame.
   * directionRad === null -> burst radiale (angoli equidistribuiti + jitter);
   * altrimenti cono di apertura swipeConeDeg centrato sulla direzione reale del flick.
   */
  function pushParticles(nx, ny, color, now, { directionRad = null, grade = 'good' } = {}) {
    const cfg = CONFIG.juice.particles;
    if (!cfg.enabled) {
      return;
    }

    const fb = CONFIG.juice.feedback?.[grade];
    const count = fb?.particleCount ?? cfg.count;
    if (count <= 0) {
      return;
    }

    const distMul = fb?.particleDistanceMul ?? 1;
    const sizeMul = fb?.particleSizeMul ?? 1;
    const coneRad = (cfg.swipeConeDeg * Math.PI) / 180;
    const particles = [];
    for (let i = 0; i < count; i += 1) {
      const angle =
        directionRad === null
          ? (i / count) * Math.PI * 2 + randomRange(-0.25, 0.25)
          : directionRad + randomRange(-0.5, 0.5) * coneRad;

      particles.push({
        cos: Math.cos(angle),
        sin: Math.sin(angle),
        distancePx: randomRange(cfg.distanceMinPx, cfg.distanceMaxPx) * distMul,
        sizePx: randomRange(cfg.sizeMinPx, cfg.sizeMaxPx) * sizeMul,
      });
    }

    state.effects.push({
      kind: 'particles',
      nx,
      ny,
      color,
      glintColor: grade === 'perfect' ? CONFIG.colors.perfectFlash : null,
      grade,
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
    const flashColor = getFlashColor(grade);
    const juice = CONFIG.juice;
    const fb = juice.feedback?.[grade];

    const ringExpandScale = fb?.ringExpandScale ?? juice.wave.expandScale;
    const ringDurationMs = fb?.ringDurationMs ?? juice.wave.durationMs;
    const ringLineWidth = fb?.ringLineWidth ?? 4.5;

    // Anello d'onda primario differenziato tra Perfect (nitido) e Good (più morbido)
    state.effects.push({
      kind: 'ring',
      nx: target.nx,
      ny: target.ny,
      color,
      grade,
      expandScale: ringExpandScale,
      lineWidth: ringLineWidth,
      delayMs: 0,
      createdAt: now,
      durationMs: ringDurationMs,
    });

    // Secondo anello luminoso leggermente ritardato sui Perfect
    if (fb?.doubleRing) {
      const delayMs = fb.secondaryRingDelayMs || 42;
      state.effects.push({
        kind: 'ring',
        nx: target.nx,
        ny: target.ny,
        color: CONFIG.colors.perfectRingSecondary || flashColor,
        grade,
        expandScale: fb.secondaryRingExpandScale ?? ringExpandScale * 0.72,
        lineWidth: Math.max(2, ringLineWidth * 0.58),
        delayMs,
        createdAt: now,
        durationMs: ringDurationMs + delayMs,
      });
    }

    if (juice.colorFlash.enabled) {
      state.effects.push({
        kind: 'flash',
        nx: target.nx,
        ny: target.ny,
        color: flashColor,
        grade,
        alpha: fb?.flashAlpha ?? juice.colorFlash.alpha,
        createdAt: now,
        durationMs: fb?.flashDurationMs ?? CONFIG.effects.hitPulseDurationMs * 0.75,
      });
    }

    // Piccolo burst cromatico a micro-raggi sul punto colpito (solo Perfect)
    if (fb?.burstEnabled) {
      state.effects.push({
        kind: 'burst',
        nx: target.nx,
        ny: target.ny,
        color: flashColor,
        accentColor: color,
        spokes: fb.burstSpokes || 6,
        lengthRatio: fb.burstLengthRatio || 0.72,
        angleOffset: Math.random() * Math.PI,
        createdAt: now,
        durationMs: fb.burstDurationMs || 205,
      });
    }

    // Pop elastico: il target è già stato rimosso, quindi il renderer ridisegna uno snapshot
    if (juice.pop.enabled) {
      state.effects.push({
        kind: 'pop',
        nx: target.nx,
        ny: target.ny,
        grade,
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
        now,
        grade
      );
    }

    pushParticles(target.nx, target.ny, color, now, { directionRad, grade });
  }

  /**
   * flickAngleRad e flickDistancePx provengono direttamente dal gesto già valutato
   * (senza modificare input.js) e guidano la scia direzionale fluida dal centro del target.
   */
  function pushSwipeHitEffects(target, grade, now, flickAngleRad, flickDistancePx = 0) {
    pushHitEffects(target, grade, now, { directionRad: flickAngleRad });

    const trailCfg = CONFIG.juice.swipeTrail;
    if (trailCfg && trailCfg.enabled) {
      state.effects.push({
        kind: 'swipeTrail',
        nx: target.nx,
        ny: target.ny,
        angleRad: flickAngleRad,
        flickDistancePx,
        grade,
        color: getGradeColor(grade),
        createdAt: now,
        durationMs: trailCfg.durationMs,
      });
    }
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
      state.effects.push({
        kind: 'ring',
        nx: target.nx,
        ny: target.ny,
        color: CONFIG.colors.missFeedback,
        expandScale: 0.4,
        createdAt: now,
        durationMs: CONFIG.effects.missFadeDurationMs,
      });

      if (CONFIG.juice.floatingText.showMiss) {
        pushJudgmentLabel(target.nx, target.ny, 'MISS', CONFIG.colors.missFeedback, now, 'miss');
      }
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
    let totalDamage = 0;

    for (const target of targetsToFail) {
      if (target.pairId !== null) {
        if (countedPairs.has(target.pairId)) {
          continue;
        }
        countedPairs.add(target.pairId);
        totalDamage += healthCfg.doubleMissDamage;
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
    });
    emitPhaseChange();
  }

  function registerMiss(targetsToFail, now) {
    const mode = getMode();
    const ids = new Set(targetsToFail.map((target) => target.id));
    removeTargetsByIds(ids);

    // Gestione combo differenziata: riduzione dolce in Zen, azzeramento in Arcade
    if (mode.combo.missMode === 'soft') {
      if (state.combo > 0) {
        const kept = Math.floor(state.combo * mode.combo.keepRatio);
        state.combo = Math.max(0, Math.min(kept, state.combo - mode.combo.minLoss));
      }
    } else {
      state.combo = 0;
    }

    pushMissEffects(targetsToFail, now);

    // Gestione energia/HP in Arcade
    if (mode.hasGameOver && mode.health && state.health !== null) {
      const damage = computeMissDamage(targetsToFail, mode.health);
      state.health = Math.max(0, state.health - damage);
      state.lastDamageAt = now;

      if (state.health <= 0) {
        triggerGameOver(now);
        return;
      }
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

    // Controlla superamento di una milestone discreta di combo
    const mCfg = CONFIG.juice.milestones;
    if (mCfg && mCfg.enabled && Array.isArray(mCfg.thresholds)) {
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
        const deltaMs = eventTime - target.hitTime;
        const earliestTouchMs = -(timing.goodWindowMs + CONFIG.swipe.earlyTouchGraceMs);
        if (deltaMs < earliestTouchMs || deltaMs > timing.goodWindowMs) {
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

    // Caso 1: tap singolo
    if (bestCandidate.type === 'tap') {
      removeTargetsByIds(new Set([bestCandidate.id]));
      awardPoints(bestGrade, false, false, eventTime);
      pushHitEffects(bestCandidate, bestGrade, eventTime);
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
      pushArmEffect(bestCandidate, eventTime);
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

    // Un solo testo, centrato tra i due nodi; ring/pop/particelle su entrambi
    pushHitEffects(partner, combinedGrade, eventTime, { withLabel: false });
    pushHitEffects(bestCandidate, combinedGrade, eventTime, { withLabel: false });
    pushJudgmentLabel(
      (partner.nx + bestCandidate.nx) / 2,
      (partner.ny + bestCandidate.ny) / 2,
      combinedGrade === 'perfect' ? 'PERFECT' : 'GOOD',
      getGradeColor(combinedGrade),
      eventTime,
      combinedGrade
    );
    triggerVisualHitstop(eventTime, { isDouble: true, grade: combinedGrade });
    if (CONFIG.juice.shake.onDouble) {
      triggerShake(eventTime);
    }
    state.effects.push({
      kind: 'linkFlash',
      nx1: partner.nx,
      ny1: partner.ny,
      nx2: bestCandidate.nx,
      ny2: bestCandidate.ny,
      color: getGradeColor(combinedGrade),
      createdAt: eventTime,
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
    pushSwipeHitEffects(target, grade, eventTime, gestureAngle, distancePx);
    triggerVisualHitstop(eventTime, { isDouble: false, grade });
    if (CONFIG.juice.shake.onSwipe) {
      triggerShake(eventTime);
    }
    audio.playHit({ kind: 'swipe', grade, combo: state.combo });
    vibrate(CONFIG.haptics.swipeHitDurationMs);
  }

  function handlePointerMove(pointer) {
    if (state.phase !== 'playing') {
      return;
    }

    const target = findTrackingSwipeByPointer(pointer.pointerId);
    if (!target) {
      return;
    }

    evaluateSwipeGesture(target, pointer, false);
  }

  function handlePointerUp(pointer) {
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

    // Aggiorna sempre onda corrente (anche tra uno spawn e il successivo)
    const waveSnap = patternGenerator.getWaveSnapshot(gameNow);
    state.wave = waveSnap.wave;
    state.wavePhase = waveSnap.wavePhase;

    // 1. Spawn nuovi pattern
    if (gameNow >= nextSpawnTime) {
      const generated = patternGenerator.next(gameNow);
      state.targets.push(...generated.targets);
      state.wave = generated.wave;
      state.wavePhase = generated.wavePhase;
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
    state.wavePhase = mode.waves?.enabled ? 'buildup' : 'steady';
    state.targets = [];
    state.effects = [];
    state.shake = null;
    state.hitstop = null;
    state.milestone = null;
    state.lastComboAt = null;
    state.lastDamageAt = null;
    state.resuming = false;
    state.resumeStep = 0;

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

    state.phase = 'menu';
    state.score = 0;
    state.combo = 0;
    state.maxCombo = 0;
    state.health = null;
    state.maxHealth = null;
    state.wave = 1;
    state.wavePhase = 'steady';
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
