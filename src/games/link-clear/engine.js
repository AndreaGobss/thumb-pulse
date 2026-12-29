import { CONFIG } from '../../config.js';
import { createLinkBoard } from './board.js';
import { resolveLinkConfig } from './config.js';
import { createLinkRenderer } from './renderer.js';

/**
 * Engine di gameplay di LinkClear (non time-based, 8 direzioni di default):
 * - input ibrido: tap-tap su due nodi adiacenti + drag continuo con backtracking
 *   + chiusura simultanea multi-touch con due pollici su nodi adiacenti;
 * - esplosione a cascata rapida lungo la catena con audio pentatonico cremoso;
 * - caduta gravitazionale con micro-squash (e compattazione colonne in Clear);
 * - due modalità distinte:
 *   - `linkFlow`: mosse con barra ricarica non lineare a soglia crescente + ingresso 6° colore;
 *   - `linkClear`: svuota la griglia senza refill, avanzando di board in board se lasci pochi nodi.
 */
export function createLinkClearEngine({
  audio,
  effects,
  initialModeId = 'linkFlow',
  initialOverrides = null,
}) {
  let modeId = initialModeId;
  let labOverrides = initialOverrides;
  let cfg = resolveLinkConfig(modeId, labOverrides);

  const board = createLinkBoard(cfg);
  const renderer = createLinkRenderer(() => cfg);

  let host = {
    vibrate() {},
    getMetrics() {
      return { width: 390, height: 844, dpr: 2, safeAreaTop: 0 };
    },
    triggerGameOver() {},
  };

  const state = {
    modeId,
    score: 0,
    combo: 0, // streak di catene >= comboMinChainLength (alimenta Tier audio e comboGlow)
    maxCombo: 0,
    bestChain: 0,
    movesLeft: cfg.moves.initialMoves,
    movesUsed: 0,
    recharges: 0,
    rechargeProgress: 0,
    rechargeThreshold: cfg.moves.rechargeBase,
    activeColorCount: cfg.rules.colorCount,
    // Stato specifico modalità Clear (svuota griglia)
    boardLevel: 1,
    totalCells: cfg.grid.cols * cfg.grid.rows,
    remainingNodes: cfg.grid.cols * cfg.grid.rows,
    maxRemainingToPass: cfg.clear.maxRemainingByBoard[0] ?? 6,
    perfectClears: 0,
    // Stato interazione corrente
    armedNodeId: null,
    activeChain: [],
    isLoopClosed: false,
    loopPreviewCount: 0,
    dragPointerPx: null,
    lastShuffleAt: null,
    statusBanner: null,
    // Effetti condivisi con core/stage.js
    effects: [],
    shake: null,
    hitstop: null,
    milestone: null,
    lastComboAt: null,
    lastDamageAt: null,
  };

  // Stato interno di trascinamento, cascata e transizione board
  let dragPointerId = null;
  let dragStartedFromArmed = false;
  let dragMovedOutOfStart = false;
  let pendingCascade = null;
  let awaitingSettleCheck = false;
  let pendingNextBoardAt = null;
  let lastGameNow = 0;

  // Telemetria utile per il Link Lab
  const telemetry = {
    movesMade: 0,
    totalNodesBroken: 0,
    chainsCount: 0,
    loopsCount: 0,
    shufflesCount: 0,
    rechargesCount: 0,
    boardsCleared: 0,
    bestChain: 0,
  };

  function resetTelemetry() {
    telemetry.movesMade = 0;
    telemetry.totalNodesBroken = 0;
    telemetry.chainsCount = 0;
    telemetry.loopsCount = 0;
    telemetry.shufflesCount = 0;
    telemetry.rechargesCount = 0;
    telemetry.boardsCleared = 0;
    telemetry.bestChain = 0;
  }

  function getRechargeThresholdForTier(tierIndex) {
    const raw = cfg.moves.rechargeBase + tierIndex * cfg.moves.rechargeStep;
    return Math.min(cfg.moves.rechargeMaxThreshold, Math.max(4, raw));
  }

  function getMinLoopNodes() {
    return cfg.rules.allowDiagonals
      ? Math.max(4, Math.round(cfg.rules.minLoopNodesDiag ?? 6))
      : Math.max(4, Math.round(cfg.rules.minLoopNodesOrtho ?? 4));
  }

  function getClearMaxRemaining(boardLevel) {
    const list = cfg.clear.maxRemainingByBoard || [6, 5, 6, 5, 4];
    const idx = Math.min(list.length - 1, Math.max(0, boardLevel - 1));
    return Math.max(0, list[idx]);
  }

  function computeActiveColorCount() {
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

  function clearInteraction() {
    dragPointerId = null;
    dragStartedFromArmed = false;
    dragMovedOutOfStart = false;
    state.activeChain = [];
    state.isLoopClosed = false;
    state.loopPreviewCount = 0;
    state.dragPointerPx = null;
  }

  function findNodeAtPoint(px, py, metrics, radiusRatio) {
    const layout = renderer.getLayout(metrics);
    const { cols, rows } = board.getDimensions();

    const relX = px - layout.gridX;
    const relY = py - layout.gridY;
    const col = Math.floor(relX / layout.cellSize);
    const row = Math.floor(relY / layout.cellSize);

    if (col < 0 || col >= cols || row < 0 || row >= rows) {
      return null;
    }

    const node = board.getNode(col, row);
    if (!node || node.popped || node.falling || node.sliding) {
      return null;
    }

    const center = renderer.cellCenterPx(node.visualX ?? node.col, node.visualY, layout);
    const maxDist = layout.cellSize * radiusRatio;
    const dx = px - center.x;
    const dy = py - center.y;
    if (dx * dx + dy * dy > maxDist * maxDist) {
      return null;
    }

    return node;
  }

  function refreshLoopPreview() {
    if (state.isLoopClosed && cfg.rules.loopMode === 'clear-color' && state.activeChain.length > 0) {
      state.loopPreviewCount = board.findAllOfType(state.activeChain[0].type).length;
    } else {
      state.loopPreviewCount = 0;
    }
  }

  /**
   * Calcola punteggio e carica barra mosse della catena.
   * La curva di carica è non lineare per 8 direzioni:
   * - coppia da 2 -> `pairCharge` (0.5: sblocca la griglia ma non farma mosse)
   * - catena da 3 -> `tripleCharge` (2.0)
   * - catene da 4+ -> `len + (len - 4) * chainChargeBonusPerExtra`
   * - Loop chiuso -> premiante ma limitato a `loopChargeCap` per evitare partite infinite.
   */
  function computeChainReward(nodesCount, rawChainLen, isLoop) {
    const s = cfg.scoring;
    const m = cfg.moves;
    const lenMul = 1 + Math.max(0, rawChainLen - 2) * s.chainMultiplierStep;
    const loopMul = isLoop ? s.loopScoreMultiplier : 1;
    const streakBonus = Math.min(s.maxStreakBonus, state.combo * s.streakBonusStep);
    const scoreGain = Math.round(nodesCount * s.basePerNode * lenMul * loopMul * (1 + streakBonus));

    let baseCharge;
    if (rawChainLen <= 2) {
      baseCharge = m.pairCharge ?? 0.5;
    } else if (rawChainLen === 3) {
      baseCharge = m.tripleCharge ?? 2.0;
    } else {
      baseCharge = rawChainLen + Math.max(0, rawChainLen - 4) * (m.chainChargeBonusPerExtra ?? 0.35);
    }

    const chargeGain = isLoop
      ? Math.min(m.loopChargeCap, Math.max(baseCharge, nodesCount * 0.7))
      : baseCharge;

    return { scoreGain, chargeGain };
  }

  function commitChain(chainNodes, isLoop, eventTime) {
    if (!chainNodes || chainNodes.length < cfg.rules.minChainLength) {
      clearInteraction();
      return;
    }

    const chainType = chainNodes[0].type;
    const orderedNodes = [...chainNodes];
    const uniqueIds = new Set(orderedNodes.map((n) => n.id));

    if (isLoop && cfg.rules.loopMode === 'clear-color') {
      const anchor = orderedNodes[orderedNodes.length - 1];
      const extras = board
        .findAllOfType(chainType)
        .filter((n) => !uniqueIds.has(n.id))
        .sort((a, b) => {
          const da = Math.hypot(a.col - anchor.col, a.row - anchor.row);
          const db = Math.hypot(b.col - anchor.col, b.row - anchor.row);
          return da - db;
        });
      for (const extra of extras) {
        orderedNodes.push(extra);
        uniqueIds.add(extra.id);
      }
    }

    for (const node of orderedNodes) {
      node.popped = true;
    }

    const rawChainLen = chainNodes.length;
    const totalCount = orderedNodes.length;
    const { scoreGain, chargeGain } = computeChainReward(totalCount, rawChainLen, isLoop);

    // Aggiorna streak (combo)
    const minStreakLen = cfg.rules.comboMinChainLength ?? 4;
    const prevCombo = state.combo;
    if (rawChainLen >= minStreakLen || isLoop) {
      state.combo += 1;
      state.lastComboAt = eventTime;
      if (state.combo > state.maxCombo) {
        state.maxCombo = state.combo;
      }
    } else if (state.combo > 0) {
      state.combo = Math.max(0, state.combo - 1);
    }

    const mCfg = CONFIG.juice.milestones;
    if (mCfg?.enabled && Array.isArray(mCfg.thresholds)) {
      const milestoneIndex = mCfg.thresholds.findIndex(
        (th) => prevCombo < th && state.combo >= th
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
        audio.playComboMilestone?.({ index: milestoneIndex, modeId: state.modeId });
      }
    }

    state.movesUsed += 1;
    if (!cfg.noRefill) {
      state.movesLeft = Math.max(0, state.movesLeft - 1);
    }

    if (totalCount > state.bestChain) {
      state.bestChain = totalCount;
    }

    telemetry.movesMade += 1;
    telemetry.chainsCount += 1;
    telemetry.totalNodesBroken += totalCount;
    if (isLoop) telemetry.loopsCount += 1;
    if (totalCount > telemetry.bestChain) telemetry.bestChain = totalCount;

    const spec = renderer.getTypeSpec(chainType);
    const staggerMs =
      isLoop && totalCount > rawChainLen
        ? Math.max(12, cfg.animation.loopExtraStaggerMs ?? 16)
        : Math.max(14, cfg.animation.cascadeStaggerMs ?? 30);

    pendingCascade = {
      queue: orderedNodes,
      rawChainLen,
      index: 0,
      nextPopAt: eventTime,
      staggerMs,
      endHoldMs: Math.max(0, cfg.animation.cascadeEndHoldMs ?? 50),
      finishedAt: null,
      removedIds: uniqueIds,
      prevNormPos: null,
      arcPoints: chainNodes.map((n) =>
        renderer.cellToNormalized(n.visualX ?? n.col, n.visualY, host.getMetrics())
      ),
      isLoop,
      scoreGain,
      chargeGain,
      spec,
    };

    state.armedNodeId = null;
    clearInteraction();

    stepCascade(eventTime);
  }

  function applyEndOfCascadeRewards(cascade, now, lastPos) {
    state.score += cascade.scoreGain;

    const labelText = cascade.isLoop
      ? `LOOP! +${cascade.scoreGain}`
      : `+${cascade.scoreGain}`;
    const labelColor = cascade.isLoop ? cfg.juice.loopGlow : cascade.spec.stroke;
    const scoreLabel = effects.createJudgmentLabel(
      lastPos.nx,
      lastPos.ny,
      labelText,
      labelColor,
      now,
      cascade.isLoop || cascade.queue.length >= 5 ? 'perfect' : 'good'
    );
    if (scoreLabel) {
      state.effects.push(scoreLabel);
    }

    // Ricarica barra mosse solo in modalità Flow
    if (!cfg.noRefill) {
      state.rechargeProgress += cascade.chargeGain;
      let earnedMoves = 0;

      while (state.rechargeProgress >= state.rechargeThreshold) {
        state.rechargeProgress -= state.rechargeThreshold;
        state.recharges += 1;
        telemetry.rechargesCount += 1;
        earnedMoves += cfg.moves.rechargeReward;
        state.rechargeThreshold = getRechargeThresholdForTier(state.recharges);
      }

      if (earnedMoves > 0) {
        const prevColors = state.activeColorCount;
        state.movesLeft = Math.min(cfg.moves.maxMovesCap, state.movesLeft + earnedMoves);
        state.activeColorCount = computeActiveColorCount();

        const bonusText =
          state.activeColorCount > prevColors
            ? `+${earnedMoves} MOSSE · ${state.activeColorCount}° COLORE!`
            : `+${earnedMoves} MOSSE!`;
        const bonusLabel = effects.createJudgmentLabel(
          0.5,
          0.22,
          bonusText,
          CONFIG.colors.uiSuccess,
          now,
          'perfect'
        );
        if (bonusLabel) {
          state.effects.push(bonusLabel);
        }
        audio.playComboMilestone?.({
          index: Math.min(3, state.recharges - 1),
          modeId: 'arcade',
        });
      }
    }
  }

  function stepCascade(now) {
    if (!pendingCascade) return;

    const c = pendingCascade;
    const metrics = host.getMetrics();
    const layout = renderer.getLayout(metrics);

    while (c.index < c.queue.length && now >= c.nextPopAt) {
      const node = c.queue[c.index];
      const pos = renderer.cellToNormalized(node.visualX ?? node.col, node.visualY, metrics);
      const isLast = c.index === c.queue.length - 1;
      const isBig = c.isLoop || c.queue.length >= 5;
      const grade = isLast && isBig ? 'perfect' : c.index % 2 === 0 ? 'perfect' : 'good';

      const popTarget = {
        nx: pos.nx,
        ny: pos.ny,
        type: 'link',
        side: 'left',
      };
      const hitFx = effects.createHitEffects(popTarget, grade, now, { withLabel: false });
      for (const fx of hitFx) {
        if (fx.kind === 'pop') {
          fx.snapshot = {
            fill: c.spec.fill,
            stroke: c.spec.stroke,
            radius: layout.nodeRadius,
          };
        } else if (fx.kind === 'ring' || fx.kind === 'particles' || fx.kind === 'flash') {
          fx.color = c.isLoop && isLast ? cfg.juice.loopGlow : c.spec.stroke;
        }
      }
      state.effects.push(...hitFx);

      if (c.prevNormPos && c.index < c.rawChainLen) {
        state.effects.push({
          kind: 'burstLink',
          nx1: c.prevNormPos.nx,
          ny1: c.prevNormPos.ny,
          nx2: pos.nx,
          ny2: pos.ny,
          color: c.isLoop ? cfg.juice.loopGlow : c.spec.stroke,
          coreColor: '#ffffff',
          createdAt: now,
          durationMs: 220,
        });
      }

      if (isLast && c.arcPoints.length >= 2) {
        state.effects.push({
          kind: 'burstComplete',
          points: c.arcPoints,
          color: c.isLoop ? cfg.juice.loopGlow : '#ffffff',
          accentColor: c.spec.stroke,
          createdAt: now,
          durationMs: 320,
        });
      }

      audio.playBurstHit({
        chainIndex: c.index,
        chainTotal: c.queue.length,
        grade,
        combo: Math.max(1, state.combo),
        isComplete: isLast,
        modeId: 'arcade',
      });

      if (isLast) {
        if (c.isLoop || c.queue.length >= cfg.juice.shakeMinChain) {
          const shake = effects.createShake(now, { modeId: 'arcade' });
          if (shake) {
            shake.intensityPx *= c.isLoop ? 1.0 : 0.65;
            state.shake = shake;
          }
        }
        if (c.isLoop || c.queue.length >= cfg.juice.hitstopMinChain) {
          const hitstop = effects.createVisualHitstop(now, {
            modeId: 'arcade',
            isDouble: true,
            grade: 'perfect',
          });
          if (hitstop) {
            state.hitstop = hitstop;
          }
        }
        host.vibrate(
          isBig ? CONFIG.haptics.burstCompleteDurationMs : CONFIG.haptics.hitDurationMs
        );
        applyEndOfCascadeRewards(c, now, pos);
        c.finishedAt = now;
      } else {
        host.vibrate(CONFIG.haptics.burstNodeDurationMs);
      }

      c.prevNormPos = pos;
      c.index += 1;
      c.nextPopAt += c.staggerMs;
    }

    if (c.finishedAt !== null && now - c.finishedAt >= c.endHoldMs) {
      if (cfg.noRefill) {
        board.removeAndCompact(c.removedIds);
        state.remainingNodes = board.countRemaining();
      } else {
        board.removeAndRefill(c.removedIds, state.activeColorCount);
      }
      pendingCascade = null;
      awaitingSettleCheck = true;
    }
  }

  // ---------- Gestione Input Ibrido (Tap-Tap + Drag + Multi-Touch) ----------

  function handlePointerDown(pointer, eventTime, metrics) {
    if (pendingCascade || pendingNextBoardAt !== null) {
      return;
    }

    const node = findNodeAtPoint(pointer.x, pointer.y, metrics, cfg.grid.tapHitRadiusRatio);
    if (!node) {
      state.armedNodeId = null;
      return;
    }

    // Chiusura simultanea multi-touch con due pollici su nodi adiacenti compatibili
    if (
      dragPointerId !== null &&
      dragPointerId !== pointer.pointerId &&
      state.activeChain.length === 1
    ) {
      const held = state.activeChain[0];
      if (held.type === node.type && board.areAdjacent(held, node, cfg.rules.allowDiagonals)) {
        node.selectedAt = eventTime;
        commitChain([held, node], false, eventTime);
        return;
      }
      return;
    }

    if (dragPointerId !== null) {
      return;
    }

    const armedNode = state.armedNodeId !== null ? board.getNodeById(state.armedNodeId) : null;

    if (
      armedNode &&
      !armedNode.popped &&
      !armedNode.falling &&
      !armedNode.sliding &&
      armedNode.id !== node.id &&
      armedNode.type === node.type &&
      board.areAdjacent(armedNode, node, cfg.rules.allowDiagonals)
    ) {
      dragPointerId = pointer.pointerId;
      dragStartedFromArmed = true;
      dragMovedOutOfStart = false;
      node.selectedAt = eventTime;
      state.activeChain = [armedNode, node];
      state.isLoopClosed = false;
      state.loopPreviewCount = 0;
      state.dragPointerPx = { x: pointer.x, y: pointer.y };
      audio.playLinkStep?.(1, false);
      host.vibrate(CONFIG.haptics.burstNodeDurationMs);
      return;
    }

    dragPointerId = pointer.pointerId;
    dragStartedFromArmed = armedNode !== null && armedNode.id === node.id;
    dragMovedOutOfStart = false;
    node.selectedAt = eventTime;
    state.activeChain = [node];
    state.isLoopClosed = false;
    state.loopPreviewCount = 0;
    state.dragPointerPx = { x: pointer.x, y: pointer.y };
    audio.playLinkStep?.(0, false);
  }

  function handlePointerMove(pointer, eventTime, metrics) {
    if (dragPointerId !== pointer.pointerId || state.activeChain.length === 0) {
      return;
    }

    state.dragPointerPx = { x: pointer.x, y: pointer.y };

    const hovered = findNodeAtPoint(pointer.x, pointer.y, metrics, cfg.grid.dragHitRadiusRatio);
    if (!hovered) {
      return;
    }

    const chain = state.activeChain;
    const tail = chain[chain.length - 1];
    if (hovered.id === tail.id) {
      return;
    }

    // 1. Backtracking
    if (chain.length >= 2 && hovered.id === chain[chain.length - 2].id) {
      chain.pop();
      state.isLoopClosed = false;
      state.loopPreviewCount = 0;
      audio.playLinkStep?.(chain.length - 1, true);
      return;
    }

    if (state.isLoopClosed) {
      return;
    }

    if (hovered.type !== chain[0].type) {
      return;
    }
    if (!board.areAdjacent(tail, hovered, cfg.rules.allowDiagonals)) {
      return;
    }

    // 2. Controllo chiusura Loop (4 nodi in ortogonale, 6 nodi in 8 direzioni)
    const alreadyIndex = chain.findIndex((n) => n.id === hovered.id);
    if (alreadyIndex !== -1) {
      const minCycle = getMinLoopNodes();
      if (cfg.rules.loopMode !== 'off' && chain.length - alreadyIndex >= minCycle) {
        state.isLoopClosed = true;
        chain.push(hovered);
        refreshLoopPreview();
        audio.playUiTick?.(true);
        host.vibrate(CONFIG.haptics.doubleHitDurationMs);
      }
      return;
    }

    // 3. Estensione normale
    dragMovedOutOfStart = true;
    hovered.selectedAt = eventTime;
    chain.push(hovered);
    audio.playLinkStep?.(chain.length - 1, false);
    host.vibrate(CONFIG.haptics.burstNodeDurationMs);
  }

  function handlePointerUp(pointer, eventTime, _metrics, { isPlaying = true } = {}) {
    if (dragPointerId !== pointer.pointerId) {
      return;
    }

    const chain = [...state.activeChain];
    const isLoop = state.isLoopClosed;
    const startedFromSameArmed = dragStartedFromArmed && !dragMovedOutOfStart;

    clearInteraction();

    if (!isPlaying || chain.length === 0) {
      return;
    }

    const uniqueChain = [];
    const seen = new Set();
    for (const node of chain) {
      if (!seen.has(node.id)) {
        seen.add(node.id);
        uniqueChain.push(node);
      }
    }

    if (uniqueChain.length >= cfg.rules.minChainLength) {
      commitChain(uniqueChain, isLoop, eventTime);
      return;
    }

    const tapped = uniqueChain[0];
    if (startedFromSameArmed && state.armedNodeId === tapped.id) {
      state.armedNodeId = null;
    } else {
      state.armedNodeId = tapped.id;
      tapped.selectedAt = eventTime;
    }
  }

  // ---------- Logica fine turno & avanzamento Board (Clear) ----------

  function evaluateBoardSettle(gameNow) {
    if (cfg.noRefill) {
      const remaining = board.countRemaining();
      state.remainingNodes = remaining;
      const hasMoves = remaining > 0 && board.hasAnyValidPair(cfg.rules.allowDiagonals);
      if (hasMoves) {
        return;
      }

      // Nessuna coppia rimasta (o griglia svuotata): valuta superamento Board!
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
        if (isPerfect) state.perfectClears += 1;
        telemetry.boardsCleared += 1;

        const bannerText = isPerfect
          ? `PERFECT CLEAR! +${bonus}`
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
      return;
    }

    // Modalità Flow
    if (cfg.hasGameOver && state.movesLeft <= 0) {
      host.triggerGameOver(gameNow, {
        score: state.score,
        maxCombo: state.maxCombo,
        bestChain: state.bestChain,
        recharges: state.recharges,
        movesUsed: state.movesUsed,
      });
      return;
    }

    if (!board.hasAnyValidPair(cfg.rules.allowDiagonals)) {
      board.shufflePreservingCounts(gameNow);
      state.lastShuffleAt = gameNow;
      telemetry.shufflesCount += 1;
      audio.playUiTick?.(false);
    }
  }

  function advanceToNextClearBoard() {
    pendingNextBoardAt = null;
    state.boardLevel += 1;
    state.activeColorCount = computeActiveColorCount();
    state.maxRemainingToPass = getClearMaxRemaining(state.boardLevel);
    state.armedNodeId = null;
    clearInteraction();
    board.reset(cfg, state.activeColorCount);
    const dims = board.getDimensions();
    state.totalCells = dims.cols * dims.rows;
    state.remainingNodes = state.totalCells;
  }

  // ---------- Loop di aggiornamento ----------

  function update(gameNow, dtSeconds = 0.016) {
    lastGameNow = gameNow;

    if (pendingNextBoardAt !== null && gameNow >= pendingNextBoardAt) {
      advanceToNextClearBoard();
    }

    if (pendingCascade) {
      stepCascade(gameNow);
    }

    const { anyMoving, landedCount } = board.updatePhysics(dtSeconds, gameNow);
    if (landedCount > 0 && cfg.animation.landingTickEnabled) {
      audio.playLandTick?.(landedCount);
    }

    if (awaitingSettleCheck && !pendingCascade && !anyMoving && pendingNextBoardAt === null) {
      awaitingSettleCheck = false;
      evaluateBoardSettle(gameNow);
    }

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
    if (
      state.statusBanner &&
      gameNow - state.statusBanner.startedAt >= state.statusBanner.durationMs
    ) {
      state.statusBanner = null;
    }
  }

  function start(nextModeId = modeId, gameNow = 0) {
    modeId = nextModeId;
    cfg = resolveLinkConfig(modeId, labOverrides);

    state.modeId = modeId;
    state.score = 0;
    state.combo = 0;
    state.maxCombo = 0;
    state.bestChain = 0;
    state.movesLeft = cfg.moves.initialMoves;
    state.movesUsed = 0;
    state.recharges = 0;
    state.rechargeProgress = 0;
    state.rechargeThreshold = cfg.moves.rechargeBase;
    state.boardLevel = 1;
    state.perfectClears = 0;
    state.maxRemainingToPass = getClearMaxRemaining(1);
    state.activeColorCount = computeActiveColorCount();
    state.armedNodeId = null;
    state.lastShuffleAt = null;
    state.statusBanner = null;
    state.effects = [];
    state.shake = null;
    state.hitstop = null;
    state.milestone = null;
    state.lastComboAt = null;
    state.lastDamageAt = null;

    pendingCascade = null;
    awaitingSettleCheck = false;
    pendingNextBoardAt = null;
    lastGameNow = gameNow;
    clearInteraction();
    resetTelemetry();

    board.reset(cfg, state.activeColorCount);
    const dims = board.getDimensions();
    state.totalCells = dims.cols * dims.rows;
    state.remainingNodes = state.totalCells;
  }

  function resetToMenu() {
    clearInteraction();
    pendingCascade = null;
    awaitingSettleCheck = false;
    pendingNextBoardAt = null;
    state.armedNodeId = null;
    state.statusBanner = null;
    state.effects = [];
    state.shake = null;
    state.hitstop = null;
    state.milestone = null;
  }

  function buildHudDescriptor() {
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
      badgeText: `CARICA +${cfg.moves.rechargeReward} MOSSE · ${progressDisplay}/${state.rechargeThreshold}`,
      badgeColor:
        state.activeColorCount > cfg.rules.colorCount
          ? CONFIG.colors.hudComboAccent
          : CONFIG.colors.waveAccent,
    };
  }

  // ---------- Helpers per Link Lab ----------

  function applyLabOverrides(nextOverrides, { resetBoard = false } = {}) {
    labOverrides = nextOverrides;
    cfg = resolveLinkConfig(modeId, labOverrides);
    board.setConfig(cfg);
    if (resetBoard) {
      start(modeId, 0);
    }
  }

  function forceShuffle(now = lastGameNow) {
    if (pendingCascade || pendingNextBoardAt !== null) return;
    clearInteraction();
    state.armedNodeId = null;
    board.shufflePreservingCounts(now);
    state.lastShuffleAt = now;
    telemetry.shufflesCount += 1;
    audio.playUiTick?.(false);
  }

  return {
    id: 'link-clear',
    renderer,
    bindHost(nextHost) {
      host = nextHost;
    },
    start,
    update,
    onPause: clearInteraction,
    resetToMenu,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    applyLabOverrides,
    forceShuffle,
    getConfig() {
      return cfg;
    },
    getTelemetry() {
      return {
        ...telemetry,
        avgChain:
          telemetry.chainsCount > 0
            ? Number((telemetry.totalNodesBroken / telemetry.chainsCount).toFixed(2))
            : 0,
        activeColorCount: state.activeColorCount,
        movesLeft: state.movesLeft,
        boardLevel: state.boardLevel,
        remainingNodes: state.remainingNodes,
        rechargeThreshold: state.rechargeThreshold,
      };
    },
    getSessionEndPayload() {
      return null;
    },
    getRenderState() {
      return {
        ...state,
        grid: board.getGrid(),
        hud: buildHudDescriptor(),
      };
    },
    getSummaryState() {
      return {
        score: state.score,
        combo: state.combo,
        maxCombo: state.maxCombo,
        bestChain: state.bestChain,
        movesLeft: state.movesLeft,
        recharges: state.recharges,
        boardLevel: state.boardLevel,
        remainingNodes: state.remainingNodes,
      };
    },
  };
}
