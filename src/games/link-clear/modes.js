import { CONFIG } from '../../config.js';

/**
 * Regole e ciclo di progressione delle modalità di LinkClear (`linkFlow` e `linkClear`):
 * - soglia ricarica Flow e sblocco colori attivi;
 * - rimozione post-cascata (`removeAndRefill` vs `removeAndCompact`);
 * - valutazione di fine turno (carte, Game Over, auto-shuffle, superamento Board Clear);
 * - transizione tra Board in Clear e descrittore HUD su canvas.
 */
export function createLinkModes({
  getConfig,
  board,
  cards,
  effects,
  audio,
  getHost,
  state,
  telemetry,
  onClearInteraction,
}) {
  let queuedCardOffer = false;
  let pendingNextBoardAt = null;
  let clearPrismsEarnedThisBoard = 0;
  let queuedClearPrism = false;
  let carryOverClearPrism = false;

  function getRechargeThresholdForTier(tierIndex) {
    const cfg = getConfig();
    const raw = cfg.moves.rechargeBase + tierIndex * cfg.moves.rechargeStep;
    const capped = Math.min(cfg.moves.rechargeMaxThreshold, raw);
    const floor = Math.min(cfg.moves.minThresholdFloor ?? 12, cfg.moves.rechargeBase);
    return Math.max(floor, capped - cards.getResonanceReduction());
  }

  function syncRechargeThreshold() {
    state.rechargeThreshold = getRechargeThresholdForTier(state.recharges);
  }

  function getClearMaxRemaining(boardLevel) {
    const cfg = getConfig();
    const list = cfg.clear.maxRemainingByBoard || [8, 7, 6, 5, 4, 3, 2];
    const idx = Math.min(list.length - 1, Math.max(0, boardLevel - 1));
    return Math.max(0, list[idx]);
  }

  function canEarnClearPrism() {
    const cfg = getConfig();
    if (!cfg.noRefill) return false;
    const maxPerBoard = cfg.clear.maxEarnedPrismsPerBoard ?? 2;
    const maxOnBoard = cfg.clear.maxPrismOnBoard ?? 2;
    return clearPrismsEarnedThisBoard < maxPerBoard && board.countSpecial('prism') < maxOnBoard;
  }

  function computeActiveColorCount() {
    const cfg = getConfig();
    if (cfg.noRefill) {
      const base = cfg.clear.startColorCount ?? cfg.rules.colorCount;
      const unlockAt = cfg.clear.unlock6thAtBoard ?? 3;
      if (unlockAt > 0 && state.boardLevel >= unlockAt) {
        return Math.min(cfg.types.length, Math.max(base, cfg.rules.maxColorCount || 6));
      }
      return Math.min(cfg.types.length, base);
    }

    const base = cfg.rules.colorCount;
    const unlockAt = cfg.rules.unlockExtraColorAtTier || 0;
    if (unlockAt > 0 && state.recharges >= unlockAt) {
      return Math.min(cfg.types.length, Math.max(base, cfg.rules.maxColorCount || base + 1));
    }
    return Math.min(cfg.types.length, base);
  }

  function syncBoardCounts() {
    const dims = board.getDimensions();
    state.totalCells = dims.cols * dims.rows;
    state.remainingNodes = state.totalCells;
  }

  function resetTransient() {
    queuedCardOffer = false;
    pendingNextBoardAt = null;
    queuedClearPrism = false;
    cards.resetQueuedSpecials();
  }

  function resetForStart() {
    const cfg = getConfig();
    state.movesLeft = cfg.moves.initialMoves;
    state.movesUsed = 0;
    state.recharges = 0;
    state.rechargeProgress = 0;
    state.overclockStacks = 0;
    state.resonanceStacks = 0;
    state.rechargeThreshold = getRechargeThresholdForTier(0);
    state.boardLevel = 1;
    state.perfectClears = 0;
    state.maxRemainingToPass = getClearMaxRemaining(1);
    state.activeColorCount = computeActiveColorCount();
    clearPrismsEarnedThisBoard = 0;
    carryOverClearPrism = false;
    resetTransient();
  }

  function applyCascadeModeRewards(cascade, now) {
    const cfg = getConfig();

    // Modalità Clear: un Loop o una catena lunga (>= 6) senza Prism genera 1 Prism tattico sulla griglia
    if (cfg.noRefill) {
      const minLen = cfg.clear.prismMinChainLength ?? 6;
      const qualifiesLoop = Boolean(cfg.clear.prismOnLoop) && cascade.isLoop && !cascade.usedPrism;
      const qualifiesChain = minLen > 0 && cascade.rawChainLen >= minLen && !cascade.usedPrism;
      if ((qualifiesLoop || qualifiesChain) && canEarnClearPrism()) {
        queuedClearPrism = true;
      }
      return;
    }

    // Bonus istantaneo +1 mossa per mega-catena costruita a mano (>= 10 nodi)
    if (cascade.monsterBonusMove > 0) {
      state.movesLeft = Math.min(cfg.moves.maxMovesCap, state.movesLeft + cascade.monsterBonusMove);
      const monsterLabel = effects.createJudgmentLabel(
        0.5,
        0.26,
        'SUPER CATENA! +1 MOSSA',
        CONFIG.colors.uiSuccess,
        now,
        'perfect'
      );
      if (monsterLabel) state.effects.push(monsterLabel);
    }

    // Ricarica barra mosse in modalità Flow (max 1 scelta carta per turno; l'eccedenza resta in barra)
    if (!cfg.noRefill) {
      state.rechargeProgress += cascade.chargeGain;

      if (state.rechargeProgress >= state.rechargeThreshold) {
        state.rechargeProgress -= state.rechargeThreshold;
        state.recharges += 1;
        telemetry.rechargesCount += 1;
        syncRechargeThreshold();

        const prevColors = state.activeColorCount;
        state.activeColorCount = computeActiveColorCount();
        if (state.activeColorCount > prevColors) {
          state.statusBanner = {
            text: `${state.activeColorCount}° COLORE SBLOCCATO!`,
            color: CONFIG.colors.hudComboAccent,
            startedAt: now,
            durationMs: 1400,
          };
        }

        if (cfg.cards.enabled) {
          // Attende che i nodi cadano e si assestino prima di mostrare le 2 carte
          queuedCardOffer = true;
        } else {
          // Fallback classico senza carte (se disattivato dal Lab)
          state.movesLeft = Math.min(
            cfg.moves.maxMovesCap,
            state.movesLeft + cfg.moves.rechargeReward
          );
          const bonusLabel = effects.createJudgmentLabel(
            0.5,
            0.22,
            `+${cfg.moves.rechargeReward} MOSSE!`,
            CONFIG.colors.uiSuccess,
            now,
            'perfect'
          );
          if (bonusLabel) state.effects.push(bonusLabel);
          audio.playComboMilestone?.({
            index: Math.min(3, state.recharges - 1),
            modeId: 'arcade',
          });
        }
      }
    }
  }

  function applyPostCascadeBoardRemoval(removedIds) {
    const cfg = getConfig();
    if (cfg.noRefill) {
      board.removeAndCompact(removedIds);
      state.remainingNodes = board.countRemaining();
    } else {
      board.removeAndRefill(removedIds, state.activeColorCount);
    }
  }

  function evaluateClearSettle(gameNow) {
    const cfg = getConfig();
    const host = getHost();
    const remaining = board.countRemaining();
    state.remainingNodes = remaining;

    // Genera l'eventuale Prism guadagnato su Loop/catena 7+ PRIMA di verificare se restano mosse valide
    // (solo se restano >= 2 nodi, così non interferisce con un Perfect Clear e ha almeno un vicino utile)
    if (queuedClearPrism) {
      queuedClearPrism = false;
      if (remaining >= 2 && canEarnClearPrism()) {
        const spawned = board.spawnSpecialNode('prism', gameNow);
        if (spawned) {
          clearPrismsEarnedThisBoard += 1;
          cards.applySpecialSpawnVisual(spawned, gameNow);
          audio.playUiTick?.(true);
        }
      }
    }

    const hasMoves = remaining > 0 && board.hasAnyValidPair(cfg.rules.allowDiagonals);
    if (hasMoves) {
      return;
    }

    const maxAllowed = state.maxRemainingToPass;
    if (remaining <= maxAllowed) {
      const isPerfect = remaining === 0;
      const isNear = remaining > 0 && remaining <= 2;
      const bonus = isPerfect
        ? cfg.clear.perfectClearBonus
        : isNear
          ? cfg.clear.nearClearBonus
          : cfg.clear.boardClearBaseBonus;

      state.score += bonus;
      if (isPerfect) {
        state.perfectClears += 1;
        if (cfg.clear.carryOverPrismOnPerfect) {
          carryOverClearPrism = true;
        }
      }
      telemetry.boardsCleared += 1;

      const prismSuffix = isPerfect && carryOverClearPrism ? ' · +PRISM' : '';
      const bannerText = isPerfect
        ? `PERFECT CLEAR! +${bonus}${prismSuffix}`
        : `BOARD ${state.boardLevel} SUPERATA! +${bonus}`;
      state.statusBanner = {
        text: bannerText,
        color: isPerfect ? cfg.juice.loopGlow : CONFIG.colors.uiSuccess,
        startedAt: gameNow,
        durationMs: Math.max(900, cfg.clear.boardTransitionDelayMs + 250),
      };
      const label = effects.createJudgmentLabel(
        0.5,
        0.45,
        bannerText,
        isPerfect ? cfg.juice.loopGlow : CONFIG.colors.uiSuccess,
        gameNow,
        'perfect'
      );
      if (label) state.effects.push(label);

      audio.playComboMilestone?.({
        index: Math.min(3, state.boardLevel - 1),
        modeId: 'arcade',
      });
      host.vibrate(CONFIG.haptics.burstCompleteDurationMs);

      pendingNextBoardAt = gameNow + (cfg.clear.boardTransitionDelayMs ?? 950);
    } else {
      host.triggerGameOver(gameNow, {
        score: state.score,
        maxCombo: state.maxCombo,
        bestChain: state.bestChain,
        boardLevel: state.boardLevel,
        remainingNodes: remaining,
        movesUsed: state.movesUsed,
      });
    }
  }

  function evaluateFlowSettle(gameNow) {
    const cfg = getConfig();
    const host = getHost();

    // 1. Applica eventuali nodi speciali scelti dal dock mentre la cascata/caduta era in corso,
    //    così compaiono sulla griglia ormai ferma e sono conteggiati nel cap della prossima pesca.
    cards.flushQueuedSpecials(gameNow);

    // 2. Se in questo turno hai completato una barra ricarica, pesca le 2 nuove carte
    //    (sovrascrivendo eventuali carte precedenti non ancora usate) PRIMA del check Game Over.
    let offerNotified = false;
    if (queuedCardOffer) {
      queuedCardOffer = false;
      const hadPending = cards.hasPendingOffer();
      const offer = cards.drawCardOffer();
      if (offer.length > 0) {
        if (hadPending) {
          audio.playUiTick?.(false);
          if (!state.statusBanner) {
            state.statusBanner = {
              text: 'CARTE AGGIORNATE',
              color: CONFIG.colors.uiAccent,
              startedAt: gameNow,
              durationMs: 1150,
            };
          }
        } else {
          audio.playUiTick?.(true);
        }
        cards.notifyCardOffer(offer, {
          replaced: hadPending,
          urgent: state.movesLeft <= 0,
        });
        offerNotified = true;
      }
    }

    // 3. A 0 mosse: se ci sono carte nel dock NESSUN Game Over (griglia bloccata fino alla scelta);
    //    Game Over solo con 0 mosse E nessuna carta disponibile.
    if (state.movesLeft <= 0) {
      if (cards.hasPendingOffer()) {
        state.armedNodeId = null;
        if (!offerNotified) {
          cards.notifyCardOffer(state.pendingCardChoices, {
            replaced: false,
            urgent: true,
          });
        }
        return;
      }
      if (cfg.hasGameOver) {
        host.triggerGameOver(gameNow, {
          score: state.score,
          maxCombo: state.maxCombo,
          bestChain: state.bestChain,
          recharges: state.recharges,
          movesUsed: state.movesUsed,
        });
        return;
      }
    }

    // 4. Anti-deadlock: la griglia resta giocabile anche con carte pronte nel dock
    if (!board.hasAnyValidPair(cfg.rules.allowDiagonals)) {
      board.shufflePreservingCounts(gameNow);
      state.lastShuffleAt = gameNow;
      telemetry.shufflesCount += 1;
      audio.playUiTick?.(false);
    }
  }

  function evaluateBoardSettle(gameNow) {
    const cfg = getConfig();
    if (cfg.noRefill) {
      evaluateClearSettle(gameNow);
    } else {
      evaluateFlowSettle(gameNow);
    }
  }

  function advanceToNextClearBoard(gameNow = 0) {
    const cfg = getConfig();
    pendingNextBoardAt = null;
    queuedClearPrism = false;
    clearPrismsEarnedThisBoard = 0;
    state.boardLevel += 1;
    state.activeColorCount = computeActiveColorCount();
    state.maxRemainingToPass = getClearMaxRemaining(state.boardLevel);
    state.armedNodeId = null;
    onClearInteraction?.();
    board.reset(cfg, state.activeColorCount);
    syncBoardCounts();

    if (carryOverClearPrism) {
      carryOverClearPrism = false;
      const spawned = board.spawnSpecialNode('prism', gameNow);
      if (spawned) {
        state.statusBanner = {
          text: 'PRISM BONUS SULLA GRIGLIA!',
          color: cfg.juice.prismColor,
          startedAt: gameNow,
          durationMs: 1400,
        };
      }
    }
  }

  function isTransitionPending() {
    return pendingNextBoardAt !== null;
  }

  function stepTransition(gameNow) {
    if (pendingNextBoardAt !== null && gameNow >= pendingNextBoardAt) {
      advanceToNextClearBoard(gameNow);
    }
  }

  function buildHudDescriptor() {
    const cfg = getConfig();
    if (cfg.noRefill) {
      const cleared = Math.max(0, state.totalCells - state.remainingNodes);
      const isPassing = state.remainingNodes <= state.maxRemainingToPass;
      return {
        leftLabel: 'SCORE',
        rightLabel: 'RIMASTI',
        rightValue: String(state.remainingNodes),
        rightColor: isPassing ? CONFIG.colors.uiSuccess : CONFIG.colors.hudPrimary,
        meter: {
          value: cleared,
          max: Math.max(1, state.totalCells),
          color: isPassing ? CONFIG.colors.uiSuccess : CONFIG.colors.uiAccent,
          lowRatio: 0,
          pulseWhenLow: false,
        },
        badgeText: `CLEAR · BOARD ${state.boardLevel} · TARGET ≤ ${state.maxRemainingToPass}`,
        badgeColor: isPassing ? CONFIG.colors.breatherAccent : CONFIG.colors.waveAccent,
      };
    }

    const isLowMoves = state.movesLeft <= cfg.moves.lowMovesThreshold;
    const progressDisplay = Math.floor(state.rechargeProgress);
    const perks = cards.getHudPerkTokens();
    const perkSuffix = perks.length > 0 ? ` · ${perks.join(' ')}` : '';
    const barLabel = cfg.cards.enabled ? 'CARTA' : `+${cfg.moves.rechargeReward} MOSSE`;

    return {
      leftLabel: 'SCORE',
      rightLabel: 'MOSSE',
      rightValue: String(state.movesLeft),
      rightColor: isLowMoves ? CONFIG.colors.healthLow : CONFIG.colors.hudPrimary,
      meter: {
        value: state.rechargeProgress,
        max: state.rechargeThreshold,
        color: CONFIG.colors.uiAccent,
        lowRatio: 0,
        pulseWhenLow: false,
      },
      badgeText: `${barLabel} · ${progressDisplay}/${state.rechargeThreshold}${perkSuffix}`,
      badgeColor:
        state.activeColorCount > cfg.rules.colorCount
          ? CONFIG.colors.hudComboAccent
          : CONFIG.colors.waveAccent,
    };
  }

  return {
    getRechargeThresholdForTier,
    syncRechargeThreshold,
    getClearMaxRemaining,
    canEarnClearPrism,
    computeActiveColorCount,
    syncBoardCounts,
    resetTransient,
    resetForStart,
    applyCascadeModeRewards,
    applyPostCascadeBoardRemoval,
    evaluateBoardSettle,
    isTransitionPending,
    stepTransition,
    buildHudDescriptor,
  };
}
