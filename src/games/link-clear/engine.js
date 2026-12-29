import { CONFIG } from '../../config.js';
import { createLinkBoard } from './board.js';
import { resolveLinkConfig } from './config.js';
import { createLinkRenderer } from './renderer.js';

/**
 * Engine di gameplay di LinkClear (non time-based, 8 direzioni di default):
 * - input ibrido: tap-tap + drag continuo con backtracking + multi-touch due pollici;
 * - nodi speciali ottenibili tramite carte in Flow:
 *   - `nova`: esplosione 3×3 (con reazioni a catena su altri speciali!);
 *   - `prism`: jolly ponte che consente di cambiare colore a metà catena;
 *   - `beam`: raggio laser lungo la direzione di ingresso (riga, colonna o diagonale);
 * - sistema di 2 carte tattiche su ogni ricarica in Flow + tetto morbido anti-muro;
 * - modalità `linkClear` (svuota griglia senza refill con compattazione colonne).
 */
export function createLinkClearEngine({
  audio,
  effects,
  initialModeId = 'linkFlow',
  initialOverrides = null,
  onCardOffer = null,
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
    combo: 0,
    maxCombo: 0,
    bestChain: 0,
    movesLeft: cfg.moves.initialMoves,
    movesUsed: 0,
    recharges: 0,
    rechargeProgress: 0,
    rechargeThreshold: cfg.moves.rechargeBase,
    activeColorCount: cfg.rules.colorCount,
    // Perk attivi della run ottenuti dalle carte in Flow
    overclockStacks: 0,
    resonanceStacks: 0,
    pendingCardChoices: null, // array di 2 carte in attesa di scelta o null
    // Stato specifico modalità Clear
    boardLevel: 1,
    totalCells: cfg.grid.cols * cfg.grid.rows,
    remainingNodes: cfg.grid.cols * cfg.grid.rows,
    maxRemainingToPass: cfg.clear.maxRemainingByBoard[0] ?? 6,
    perfectClears: 0,
    // Stato interazione corrente
    armedNodeId: null,
    activeChain: [],
    isLoopClosed: false,
    loopTargetType: -1,
    loopPreviewCount: 0,
    specialPreview: null,
    dragPointerPx: null,
    lastShuffleAt: null,
    statusBanner: null,
    beamFlashes: [],
    // Effetti condivisi con core/stage.js
    effects: [],
    shake: null,
    hitstop: null,
    milestone: null,
    lastComboAt: null,
    lastDamageAt: null,
  };

  let dragPointerId = null;
  let dragStartedFromArmed = false;
  let dragMovedOutOfStart = false;
  let pendingCascade = null;
  let awaitingSettleCheck = false;
  let queuedCardOffer = false;
  let pendingNextBoardAt = null;
  let lastGameNow = 0;

  const telemetry = {
    movesMade: 0,
    totalNodesBroken: 0,
    chainsCount: 0,
    loopsCount: 0,
    specialsTriggered: 0,
    cardsPicked: 0,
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
    telemetry.specialsTriggered = 0;
    telemetry.cardsPicked = 0;
    telemetry.shufflesCount = 0;
    telemetry.rechargesCount = 0;
    telemetry.boardsCleared = 0;
    telemetry.bestChain = 0;
  }

  function getResonanceReduction() {
    const card = cfg.cards.deck.find((c) => c.perk === 'resonance');
    return state.resonanceStacks * (card?.thresholdReduction ?? 3);
  }

  function getOverclockBonus() {
    const card = cfg.cards.deck.find((c) => c.perk === 'overclock');
    return {
      multiplier: 1 + state.overclockStacks * (card?.scoreBonusPerStack ?? 0.25),
      minChain: card?.minChainForBonus ?? 5,
    };
  }

  function getRechargeThresholdForTier(tierIndex) {
    const raw = cfg.moves.rechargeBase + tierIndex * cfg.moves.rechargeStep;
    const capped = Math.min(cfg.moves.rechargeMaxThreshold, raw);
    const floor = Math.min(cfg.moves.minThresholdFloor ?? 12, cfg.moves.rechargeBase);
    return Math.max(floor, capped - getResonanceReduction());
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
    state.loopTargetType = -1;
    state.loopPreviewCount = 0;
    state.specialPreview = null;
    state.dragPointerPx = null;
  }

  function notifyCardOffer(cards) {
    state.pendingCardChoices = cards;
    onCardOffer?.(cards ? cards.map((c) => ({ ...c })) : null);
  }

  /**
   * Colore atteso per il prossimo nodo della catena:
   * - `null` se la catena è vuota, se l'ultimo nodo è un `prism` (ponte libero verso qualsiasi colore!)
   *   o se finora contiene solo nodi speciali;
   * - altrimenti il `type` dell'ultimo nodo normale nella catena (così backtracking è 100% esatto).
   */
  function getExpectedChainColor(chain) {
    if (!chain || chain.length === 0) return null;
    const tail = chain[chain.length - 1];
    if (tail.special === 'prism') {
      return null;
    }
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      if (!chain[i].special) {
        return chain[i].type;
      }
    }
    return null;
  }

  function canLinkNode(chain, candidate) {
    if (!candidate || candidate.popped || candidate.falling || candidate.sliding) {
      return false;
    }
    // Nova, Prism e Beam si agganciano sempre a qualsiasi catena adiacente
    if (candidate.special) {
      return true;
    }
    const expected = getExpectedChainColor(chain);
    return expected === null || candidate.type === expected;
  }

  /**
   * Calcola direzione del raggio Beam in base al nodo da cui la catena vi è entrata
   * (o verso cui prosegue se Beam è il 1° nodo della catena):
   * - ingresso orizzontale -> tutta la riga;
   * - ingresso verticale -> tutta la colonna;
   * - ingresso diagonale -> tutta la diagonale corrispondente.
   */
  function getBeamAxisForChain(chain, beamIndex) {
    const beam = chain[beamIndex];
    if (beamIndex > 0) {
      const prev = chain[beamIndex - 1];
      return {
        dc: Math.sign(beam.col - prev.col),
        dr: Math.sign(beam.row - prev.row),
      };
    }
    if (chain.length >= 2) {
      const next = chain[1];
      return {
        dc: Math.sign(next.col - beam.col),
        dr: Math.sign(next.row - beam.row),
      };
    }
    return { dc: 1, dr: 0 };
  }

  /**
   * Calcola l'effetto combinato di tutti i nodi speciali (`nova` e `beam`) toccati dalla catena,
   * incluse eventuali reazioni a catena se un'esplosione colpisce un altro `nova`/`beam` sulla griglia!
   */
  function resolveChainSpecialEffects(chain) {
    const blastNodeIds = new Set();
    const extraNodes = [];
    const beamRays = [];
    const beamAnglesById = new Map();

    if (!chain || chain.length < 2) {
      return { blastNodeIds, extraNodes, beamRays, beamAnglesById, triggeredSpecials: 0 };
    }

    const chainIds = new Set(chain.map((n) => n.id));
    for (const id of chainIds) {
      blastNodeIds.add(id);
    }

    // BFS reazioni a catena: ogni entry è { node, dc, dr }
    const triggerQueue = [];
    const triggeredIds = new Set();

    for (let i = 0; i < chain.length; i += 1) {
      const node = chain[i];
      if (node.special === 'nova') {
        triggeredIds.add(node.id);
        triggerQueue.push({ node, dc: 0, dr: 0 });
      } else if (node.special === 'beam') {
        const axis = getBeamAxisForChain(chain, i);
        triggeredIds.add(node.id);
        triggerQueue.push({ node, dc: axis.dc, dr: axis.dr });
      }
    }

    let qIdx = 0;
    while (qIdx < triggerQueue.length) {
      const { node, dc, dr } = triggerQueue[qIdx++];
      let hitNodes = [];

      if (node.special === 'nova') {
        hitNodes = board.getNovaBlastNodes(node);
      } else if (node.special === 'beam') {
        const line = board.getBeamLine(node, dc, dr);
        hitNodes = line.nodes;
        beamAnglesById.set(node.id, Math.atan2(line.dr, line.dc));
        beamRays.push({
          beamId: node.id,
          startCol: line.startCol,
          startRow: line.startRow,
          endCol: line.endCol,
          endRow: line.endRow,
          color: cfg.juice.beamColor,
        });
      }

      for (const hit of hitNodes) {
        if (!blastNodeIds.has(hit.id)) {
          blastNodeIds.add(hit.id);
          extraNodes.push(hit);
        }
        // Reazione a catena se il blast colpisce un altro Nova o Beam!
        if ((hit.special === 'nova' || hit.special === 'beam') && !triggeredIds.has(hit.id)) {
          triggeredIds.add(hit.id);
          const nextDc = Math.sign(hit.col - node.col) || 1;
          const nextDr = Math.sign(hit.row - node.row);
          triggerQueue.push({ node: hit, dc: nextDc, dr: nextDr });
        }
      }
    }

    return {
      blastNodeIds,
      extraNodes,
      beamRays,
      beamAnglesById,
      triggeredSpecials: triggeredIds.size,
    };
  }

  function refreshLivePreview() {
    const chain = state.activeChain;
    if (!chain || chain.length < 2) {
      state.specialPreview = null;
      state.loopTargetType = -1;
      state.loopPreviewCount = 0;
      return;
    }

    state.specialPreview = resolveChainSpecialEffects(chain);

    if (state.isLoopClosed && cfg.rules.loopMode === 'clear-color') {
      const lastNormal = [...chain].reverse().find((n) => !n.special);
      state.loopTargetType = lastNormal ? lastNormal.type : -1;
      state.loopPreviewCount =
        state.loopTargetType >= 0 ? board.findAllOfType(state.loopTargetType).length : chain.length;
    } else {
      state.loopTargetType = -1;
      state.loopPreviewCount = 0;
    }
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

  /**
   * Calcola punteggio e carica barra mosse:
   * - i nodi della catena seguono la curva non lineare (2->0.5, 3->2, 4+->len + 0.4*(len-4));
   * - i nodi indiretti distrutti da Nova/Beam danno punteggio pieno ma contribuiscono
   *   con `blastChargeFactor` (0.45) alla barra mosse per evitare loop infiniti di carte;
   * - Overclock potenzia lo score delle catene 5+.
   */
  function computeChainReward(totalNodes, rawChainLen, indirectBlastCount, isLoop) {
    const s = cfg.scoring;
    const m = cfg.moves;
    const lenMul = 1 + Math.max(0, rawChainLen - 2) * s.chainMultiplierStep;
    const loopMul = isLoop ? s.loopScoreMultiplier : 1;
    const streakBonus = Math.min(s.maxStreakBonus, state.combo * s.streakBonusStep);
    const oc = getOverclockBonus();
    const overclockMul = rawChainLen >= oc.minChain || isLoop ? oc.multiplier : 1;

    const scoreGain = Math.round(
      totalNodes * s.basePerNode * lenMul * loopMul * (1 + streakBonus) * overclockMul
    );

    let baseCharge;
    if (rawChainLen <= 2) {
      baseCharge = m.pairCharge ?? 0.5;
    } else if (rawChainLen === 3) {
      baseCharge = m.tripleCharge ?? 2.0;
    } else {
      baseCharge =
        rawChainLen + Math.max(0, rawChainLen - 4) * (m.chainChargeBonusPerExtra ?? 0.4);
    }

    const blastCharge = indirectBlastCount * (m.blastChargeFactor ?? 0.45);
    const chargeGain = isLoop
      ? Math.min(m.loopChargeCap, Math.max(baseCharge, totalNodes * 0.7))
      : baseCharge + blastCharge;

    const monsterBonusMove =
      !cfg.noRefill && !isLoop && rawChainLen >= (m.monsterChainBonusMovesAt ?? 10) ? 1 : 0;

    return { scoreGain, chargeGain, monsterBonusMove };
  }

  function commitChain(chainNodes, isLoop, eventTime) {
    if (!chainNodes || chainNodes.length < cfg.rules.minChainLength) {
      clearInteraction();
      return;
    }

    const orderedNodes = [...chainNodes];
    const uniqueIds = new Set(orderedNodes.map((n) => n.id));
    const specialResult = resolveChainSpecialEffects(chainNodes);

    // 1. Aggiunge i nodi indiretti distrutti da Nova / Beam (e relative reazioni a catena)
    let indirectBlastCount = 0;
    for (const extra of specialResult.extraNodes) {
      if (!uniqueIds.has(extra.id)) {
        orderedNodes.push(extra);
        uniqueIds.add(extra.id);
        indirectBlastCount += 1;
      }
    }

    // 2. Se è un Loop in modalità clear-color, pulisce tutti gli altri nodi del colore attivo
    const lastNormal = [...chainNodes].reverse().find((n) => !n.special);
    const primaryType = lastNormal ? lastNormal.type : -1;
    if (isLoop && cfg.rules.loopMode === 'clear-color' && primaryType >= 0) {
      const anchor = orderedNodes[orderedNodes.length - 1];
      const extras = board
        .findAllOfType(primaryType)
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

    // Lancia i flash laser dei Beam attivati
    if (specialResult.beamRays.length > 0) {
      const rayDur = cfg.animation.beamRayDurationMs ?? 280;
      for (const ray of specialResult.beamRays) {
        state.beamFlashes.push({
          ...ray,
          createdAt: eventTime,
          durationMs: rayDur,
        });
      }
    }

    const rawChainLen = chainNodes.length;
    const totalCount = orderedNodes.length;
    const usedPrism = chainNodes.some((n) => n.special === 'prism');
    const triggeredSpecials = specialResult.triggeredSpecials + (usedPrism ? 1 : 0);

    const { scoreGain, chargeGain, monsterBonusMove } = computeChainReward(
      totalCount,
      rawChainLen,
      indirectBlastCount,
      isLoop
    );

    const minStreakLen = cfg.rules.comboMinChainLength ?? 4;
    const prevCombo = state.combo;
    if (rawChainLen >= minStreakLen || isLoop || triggeredSpecials > 0) {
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
    telemetry.specialsTriggered += triggeredSpecials;
    if (totalCount > telemetry.bestChain) telemetry.bestChain = totalCount;

    const spec =
      primaryType >= 0
        ? renderer.getTypeSpec(primaryType)
        : renderer.getTypeSpec(0, chainNodes[0].special);
    const hasExtraBurst = totalCount > rawChainLen;
    const staggerMs = hasExtraBurst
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
      triggeredSpecials,
      scoreGain,
      chargeGain,
      monsterBonusMove,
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
      : cascade.triggeredSpecials > 0
        ? `PULSE! +${cascade.scoreGain}`
        : `+${cascade.scoreGain}`;
    const labelColor =
      cascade.isLoop || cascade.triggeredSpecials > 0 ? cfg.juice.loopGlow : cascade.spec.stroke;
    const scoreLabel = effects.createJudgmentLabel(
      lastPos.nx,
      lastPos.ny,
      labelText,
      labelColor,
      now,
      cascade.isLoop || cascade.triggeredSpecials > 0 || cascade.queue.length >= 5
        ? 'perfect'
        : 'good'
    );
    if (scoreLabel) {
      state.effects.push(scoreLabel);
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
        state.rechargeThreshold = getRechargeThresholdForTier(state.recharges);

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
          state.movesLeft = Math.min(cfg.moves.maxMovesCap, state.movesLeft + cfg.moves.rechargeReward);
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

  function stepCascade(now) {
    if (!pendingCascade) return;

    const c = pendingCascade;
    const metrics = host.getMetrics();
    const layout = renderer.getLayout(metrics);

    while (c.index < c.queue.length && now >= c.nextPopAt) {
      const node = c.queue[c.index];
      const pos = renderer.cellToNormalized(node.visualX ?? node.col, node.visualY, metrics);
      const isLast = c.index === c.queue.length - 1;
      const isBig = c.isLoop || c.triggeredSpecials > 0 || c.queue.length >= 5;
      const grade = isLast && isBig ? 'perfect' : c.index % 2 === 0 ? 'perfect' : 'good';
      const nodeSpec = renderer.getTypeSpec(node.type, node.special);

      const popTarget = { nx: pos.nx, ny: pos.ny, type: 'link', side: 'left' };
      const hitFx = effects.createHitEffects(popTarget, grade, now, { withLabel: false });
      for (const fx of hitFx) {
        if (fx.kind === 'pop') {
          fx.snapshot = {
            fill: nodeSpec.fill,
            stroke: nodeSpec.stroke,
            radius: layout.nodeRadius,
          };
        } else if (fx.kind === 'ring' || fx.kind === 'particles' || fx.kind === 'flash') {
          fx.color = c.isLoop && isLast ? cfg.juice.loopGlow : nodeSpec.stroke;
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
          color: c.isLoop ? cfg.juice.loopGlow : nodeSpec.stroke,
          coreColor: '#ffffff',
          createdAt: now,
          durationMs: 220,
        });
      }

      if (isLast && c.arcPoints.length >= 2) {
        state.effects.push({
          kind: 'burstComplete',
          points: c.arcPoints,
          color: c.isLoop || c.triggeredSpecials > 0 ? cfg.juice.loopGlow : '#ffffff',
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
        if (c.isLoop || c.triggeredSpecials > 0 || c.queue.length >= cfg.juice.shakeMinChain) {
          const shake = effects.createShake(now, { modeId: 'arcade' });
          if (shake) {
            shake.intensityPx *= c.isLoop || c.triggeredSpecials > 0 ? 1.0 : 0.65;
            state.shake = shake;
          }
        }
        if (c.isLoop || c.triggeredSpecials > 0 || c.queue.length >= cfg.juice.hitstopMinChain) {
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

  // ---------- Pesca e applicazione Carte Tattiche ----------

  function drawCardOffer() {
    const deck = cfg.cards.deck || [];
    const maxSame = cfg.cards.maxSameSpecialOnBoard ?? 2;

    const specialPool = deck.filter(
      (c) => c.kind === 'special' && board.countSpecial(c.special) < maxSame
    );
    const reserveCard = deck.find((c) => c.id === 'reserve');
    const perkPool = deck.filter((c) => {
      if (c.kind !== 'perk') return false;
      const stacks = c.perk === 'overclock' ? state.overclockStacks : state.resonanceStacks;
      return stacks < (c.maxStacks ?? 2);
    });

    const pickRandom = (arr) => arr[Math.floor(Math.random() * arr.length)];
    const chosen = [];

    // Slot 1: privilegia un nodo speciale (Nova / Prism / Beam) così le carte restano il cuore tattico
    if (specialPool.length > 0) {
      chosen.push(pickRandom(specialPool));
    } else if (perkPool.length > 0) {
      chosen.push(pickRandom(perkPool));
    } else if (reserveCard) {
      chosen.push(reserveCard);
    }

    // Slot 2: bivio reale tra sopravvivenza (+4 mosse), un secondo speciale diverso o un perk permanente
    const slot2Candidates = [];
    const lowMoves = state.movesLeft <= (cfg.cards.lowMovesReserveBias ?? 5);

    if (reserveCard && !chosen.some((c) => c.id === reserveCard.id)) {
      slot2Candidates.push(reserveCard);
      if (lowMoves) {
        // Quando sei basso di mosse, quasi sempre hai la scelta "salvati con +4" vs "rischia speciale"
        slot2Candidates.push(reserveCard, reserveCard);
      }
    }
    for (const perk of perkPool) {
      if (!chosen.some((c) => c.id === perk.id)) {
        slot2Candidates.push(perk);
      }
    }
    for (const sp of specialPool) {
      if (!chosen.some((c) => c.id === sp.id)) {
        slot2Candidates.push(sp);
      }
    }

    if (slot2Candidates.length > 0) {
      chosen.push(pickRandom(slot2Candidates));
    }

    return chosen.slice(0, cfg.cards.choicesPerRecharge || 2);
  }

  function applySpecialSpawnVisual(node, now) {
    if (!node) return;
    const pos = renderer.cellToNormalized(node.visualX ?? node.col, node.visualY, host.getMetrics());
    const spec = renderer.getTypeSpec(node.type, node.special);
    state.effects.push({
      kind: 'ring',
      nx: pos.nx,
      ny: pos.ny,
      color: spec.stroke,
      grade: 'perfect',
      expandScale: 1.5,
      lineWidth: 4.5,
      delayMs: 0,
      createdAt: now,
      durationMs: 380,
    });
    const lbl = effects.createJudgmentLabel(
      pos.nx,
      pos.ny,
      spec.name.toUpperCase(),
      spec.stroke,
      now,
      'perfect'
    );
    if (lbl) state.effects.push(lbl);
  }

  function chooseCard(cardId) {
    if (!state.pendingCardChoices) return false;
    const card = state.pendingCardChoices.find((c) => c.id === cardId);
    if (!card) return false;

    const now = lastGameNow;
    telemetry.cardsPicked += 1;

    if (card.moves > 0) {
      state.movesLeft = Math.min(cfg.moves.maxMovesCap, state.movesLeft + card.moves);
    }

    if (card.kind === 'special' && card.special) {
      const spawned = board.spawnSpecialNode(card.special, now);
      applySpecialSpawnVisual(spawned, now);
    } else if (card.kind === 'perk') {
      if (card.perk === 'overclock') {
        state.overclockStacks += 1;
      } else if (card.perk === 'resonance') {
        state.resonanceStacks += 1;
        state.rechargeThreshold = getRechargeThresholdForTier(state.recharges);
      }
      state.statusBanner = {
        text: `${card.title.toUpperCase()} ATTIVO!`,
        color: card.accent,
        startedAt: now,
        durationMs: 1300,
      };
    } else if (card.kind === 'moves') {
      const bonusLabel = effects.createJudgmentLabel(
        0.5,
        0.24,
        `+${card.moves} MOSSE!`,
        card.accent,
        now,
        'perfect'
      );
      if (bonusLabel) state.effects.push(bonusLabel);
    }

    audio.playComboMilestone?.({
      index: Math.min(3, state.recharges - 1),
      modeId: 'arcade',
    });
    host.vibrate(CONFIG.haptics.doubleHitDurationMs);

    notifyCardOffer(null);

    if (!board.hasAnyValidPair(cfg.rules.allowDiagonals)) {
      board.shufflePreservingCounts(now);
      state.lastShuffleAt = now;
      telemetry.shufflesCount += 1;
    }

    return true;
  }

  // ---------- Gestione Input Ibrido (Tap-Tap + Drag + Multi-Touch) ----------

  function handlePointerDown(pointer, eventTime, metrics) {
    if (pendingCascade || pendingNextBoardAt !== null || state.pendingCardChoices !== null) {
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
      if (canLinkNode([held], node) && board.areAdjacent(held, node, cfg.rules.allowDiagonals)) {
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
      canLinkNode([armedNode], node) &&
      board.areAdjacent(armedNode, node, cfg.rules.allowDiagonals)
    ) {
      dragPointerId = pointer.pointerId;
      dragStartedFromArmed = true;
      dragMovedOutOfStart = false;
      node.selectedAt = eventTime;
      state.activeChain = [armedNode, node];
      state.isLoopClosed = false;
      state.dragPointerPx = { x: pointer.x, y: pointer.y };
      refreshLivePreview();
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
    state.specialPreview = null;
    state.dragPointerPx = { x: pointer.x, y: pointer.y };
    audio.playLinkStep?.(0, false);
  }

  function handlePointerMove(pointer, eventTime, metrics) {
    if (
      dragPointerId !== pointer.pointerId ||
      state.activeChain.length === 0 ||
      state.pendingCardChoices !== null
    ) {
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

    // 1. Backtracking (riapre anche un Loop o fa ruotare il Beam se rientri da un'altra direzione!)
    if (chain.length >= 2 && hovered.id === chain[chain.length - 2].id) {
      chain.pop();
      state.isLoopClosed = false;
      refreshLivePreview();
      audio.playLinkStep?.(chain.length - 1, true);
      return;
    }

    if (state.isLoopClosed) {
      return;
    }

    if (!board.areAdjacent(tail, hovered, cfg.rules.allowDiagonals)) {
      return;
    }

    // 2. Controllo chiusura Loop (6 nodi in 8 direzioni, 4 in ortogonale)
    const alreadyIndex = chain.findIndex((n) => n.id === hovered.id);
    if (alreadyIndex !== -1) {
      const minCycle = getMinLoopNodes();
      if (
        cfg.rules.loopMode !== 'off' &&
        chain.length - alreadyIndex >= minCycle &&
        canLinkNode(chain, hovered)
      ) {
        state.isLoopClosed = true;
        chain.push(hovered);
        refreshLivePreview();
        audio.playUiTick?.(true);
        host.vibrate(CONFIG.haptics.doubleHitDurationMs);
      }
      return;
    }

    // 3. Controllo compatibilità colore / Prism / Nova / Beam
    if (!canLinkNode(chain, hovered)) {
      return;
    }

    dragMovedOutOfStart = true;
    hovered.selectedAt = eventTime;
    chain.push(hovered);
    refreshLivePreview();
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

    if (!isPlaying || chain.length === 0 || state.pendingCardChoices !== null) {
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

  // ---------- Fine turno, Carte e Avanzamento Board ----------

  function evaluateBoardSettle(gameNow) {
    if (cfg.noRefill) {
      const remaining = board.countRemaining();
      state.remainingNodes = remaining;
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

    // Modalità Flow: se in questo turno hai completato una barra ricarica, mostra le 2 carte
    // PRIMA di controllare eventuale Game Over a 0 mosse (la carta scelta ti salva con +2/+4 mosse!)
    if (queuedCardOffer) {
      queuedCardOffer = false;
      const offer = drawCardOffer();
      if (offer.length > 0) {
        audio.playUiTick?.(true);
        notifyCardOffer(offer);
        return;
      }
    }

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

    if (
      awaitingSettleCheck &&
      !pendingCascade &&
      !anyMoving &&
      pendingNextBoardAt === null &&
      state.pendingCardChoices === null
    ) {
      awaitingSettleCheck = false;
      evaluateBoardSettle(gameNow);
    }

    state.effects = state.effects.filter((fx) => gameNow - fx.createdAt < fx.durationMs);
    state.beamFlashes = state.beamFlashes.filter((ray) => gameNow - ray.createdAt < ray.durationMs);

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
    state.overclockStacks = 0;
    state.resonanceStacks = 0;
    state.rechargeThreshold = getRechargeThresholdForTier(0);
    state.boardLevel = 1;
    state.perfectClears = 0;
    state.maxRemainingToPass = getClearMaxRemaining(1);
    state.activeColorCount = computeActiveColorCount();
    state.armedNodeId = null;
    state.lastShuffleAt = null;
    state.statusBanner = null;
    state.beamFlashes = [];
    state.effects = [];
    state.shake = null;
    state.hitstop = null;
    state.milestone = null;
    state.lastComboAt = null;
    state.lastDamageAt = null;

    pendingCascade = null;
    awaitingSettleCheck = false;
    queuedCardOffer = false;
    pendingNextBoardAt = null;
    lastGameNow = gameNow;
    clearInteraction();
    notifyCardOffer(null);
    resetTelemetry();

    board.reset(cfg, state.activeColorCount);
    const dims = board.getDimensions();
    state.totalCells = dims.cols * dims.rows;
    state.remainingNodes = state.totalCells;
  }

  function resetToMenu() {
    clearInteraction();
    notifyCardOffer(null);
    pendingCascade = null;
    awaitingSettleCheck = false;
    queuedCardOffer = false;
    pendingNextBoardAt = null;
    state.armedNodeId = null;
    state.statusBanner = null;
    state.beamFlashes = [];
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
    const perks = [];
    if (state.overclockStacks > 0) perks.push(`OC ×${state.overclockStacks}`);
    if (state.resonanceStacks > 0) perks.push(`-${getResonanceReduction()}`);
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

  // ---------- Helpers per Link Lab ----------

  function applyLabOverrides(nextOverrides, { resetBoard = false } = {}) {
    labOverrides = nextOverrides;
    cfg = resolveLinkConfig(modeId, labOverrides);
    board.setConfig(cfg);
    state.rechargeThreshold = getRechargeThresholdForTier(state.recharges);
    if (resetBoard) {
      start(modeId, 0);
    }
  }

  function forceShuffle(now = lastGameNow) {
    if (pendingCascade || pendingNextBoardAt !== null || state.pendingCardChoices !== null) return;
    clearInteraction();
    state.armedNodeId = null;
    board.shufflePreservingCounts(now);
    state.lastShuffleAt = now;
    telemetry.shufflesCount += 1;
    audio.playUiTick?.(false);
  }

  function debugSpawnSpecial(kind) {
    if (pendingCascade || pendingNextBoardAt !== null) return null;
    const spawned = board.spawnSpecialNode(kind, lastGameNow);
    if (spawned) {
      applySpecialSpawnVisual(spawned, lastGameNow);
      audio.playUiTick?.(true);
    }
    return spawned;
  }

  function debugTriggerCardOffer() {
    if (cfg.noRefill || pendingCascade || state.pendingCardChoices !== null) return;
    const offer = drawCardOffer();
    if (offer.length > 0) {
      notifyCardOffer(offer);
    }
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
    chooseCard,
    applyLabOverrides,
    forceShuffle,
    debugSpawnSpecial,
    debugTriggerCardOffer,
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
        hasPendingCardChoices: state.pendingCardChoices !== null,
      };
    },
  };
}
