/**
 * Regole pure di collegamento, chiusura Loop, risoluzione nodi speciali
 * (`nova`, `prism`, `beam`, `spark` + reazioni a catena BFS + buff `impact`/`surge`)
 * e calcolo ricompense di LinkClear.
 *
 * Nessuno stato mutabile: ogni funzione riceve configurazione, board e catena in ingresso.
 */

export function getMinLoopNodes(cfg) {
  return cfg.rules.allowDiagonals
    ? Math.max(4, Math.round(cfg.rules.minLoopNodesDiag ?? 9))
    : Math.max(4, Math.round(cfg.rules.minLoopNodesOrtho ?? 4));
}

/**
 * Colore atteso per il prossimo nodo della catena:
 * - `null` se la catena è vuota, se l'ultimo nodo è un `prism` (ponte libero verso qualsiasi colore!)
 *   o se finora contiene solo nodi speciali;
 * - altrimenti il `type` dell'ultimo nodo normale nella catena (così backtracking è 100% esatto).
 */
export function getExpectedChainColor(chain) {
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

export function canLinkNode(chain, candidate) {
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

export function canCloseLoop(chain, candidate, cfg) {
  if (!chain || !candidate || cfg.rules.loopMode === 'off') {
    return false;
  }
  const alreadyIndex = chain.findIndex((n) => n.id === candidate.id);
  if (alreadyIndex === -1) {
    return false;
  }
  const minCycle = getMinLoopNodes(cfg);
  return chain.length - alreadyIndex >= minCycle && canLinkNode(chain, candidate);
}

/**
 * Calcola direzione del raggio Beam in base al nodo da cui la catena vi è entrata
 * (o verso cui prosegue se Beam è il 1° nodo della catena):
 * - ingresso orizzontale -> tutta la riga;
 * - ingresso verticale -> tutta la colonna;
 * - ingresso diagonale -> tutta la diagonale corrispondente.
 */
export function getBeamAxisForChain(chain, beamIndex) {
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

function getSparkTargetTypeForChain(chain, sparkIndex) {
  for (let i = sparkIndex - 1; i >= 0; i -= 1) {
    if (!chain[i].special) return chain[i].type;
  }
  for (let i = sparkIndex + 1; i < chain.length; i += 1) {
    if (!chain[i].special) return chain[i].type;
  }
  return -1;
}

/**
 * Calcola l'effetto combinato di tutti i nodi speciali (`nova`, `beam`, `spark`) toccati dalla catena,
 * dell'eventuale buff `impact` (detonazione 3×3 sull'ultimo nodo se catena >= 4)
 * e delle relative reazioni a catena BFS se un'esplosione colpisce altri speciali sulla griglia.
 */
export function resolveChainSpecialEffects(chain, board, cfg, options = {}) {
  const blastNodeIds = new Set();
  const extraNodes = [];
  const beamRays = [];
  const beamAnglesById = new Map();
  const sparkArcs = [];
  const beamHitIds = new Set();

  if (!chain || chain.length < 2) {
    return {
      blastNodeIds,
      extraNodes,
      beamRays,
      beamAnglesById,
      sparkArcs,
      beamIndirectCount: 0,
      impactTriggered: false,
      impactCenter: null,
      novaOvercharged: false,
      beamOvercharged: false,
      triggeredSpecials: 0,
    };
  }

  const chainIds = new Set(chain.map((n) => n.id));
  for (const id of chainIds) {
    blastNodeIds.add(id);
  }
  const uniqueChainLen = chainIds.size;

  const deck = cfg.cards?.deck || [];
  const novaCard = deck.find((c) => c.special === 'nova');
  const novaOverchargeMin = novaCard?.overchargeMinChain ?? 6;
  const beamCard = deck.find((c) => c.special === 'beam');
  const beamOverchargeMin = beamCard?.overchargeMinChain ?? 6;
  const sparkCard = deck.find((c) => c.special === 'spark');
  const sparkTargetCount = sparkCard?.sparkTargets ?? 5;
  const impactCard = deck.find((c) => c.buff === 'impact');
  const impactMinLen = impactCard?.minChainLength ?? 4;

  const novaOvercharged = novaOverchargeMin > 0 && uniqueChainLen >= novaOverchargeMin;
  const beamOvercharged = beamOverchargeMin > 0 && uniqueChainLen >= beamOverchargeMin;

  const lastNormalInChain = [...chain].reverse().find((n) => !n.special);
  const fallbackChainType = lastNormalInChain ? lastNormalInChain.type : -1;

  // BFS reazioni a catena: ogni entry è { kind, node, dc, dr, targetType }
  const triggerQueue = [];
  const triggeredIds = new Set();

  for (let i = 0; i < chain.length; i += 1) {
    const node = chain[i];
    if (node.special === 'nova') {
      triggeredIds.add(node.id);
      triggerQueue.push({ kind: 'nova', node, dc: 0, dr: 0, targetType: -1 });
    } else if (node.special === 'beam') {
      const axis = getBeamAxisForChain(chain, i);
      triggeredIds.add(node.id);
      triggerQueue.push({ kind: 'beam', node, dc: axis.dc, dr: axis.dr, targetType: -1 });
    } else if (node.special === 'spark') {
      triggeredIds.add(node.id);
      triggerQueue.push({
        kind: 'spark',
        node,
        dc: 0,
        dr: 0,
        targetType: getSparkTargetTypeForChain(chain, i),
      });
    }
  }

  // Buff Impatto: se attivo e la catena raggiunge almeno 4 nodi, l'ultimo nodo detona un 3×3
  let impactTriggered = false;
  let impactCenter = null;
  if (options.impactActive && chain.length >= impactMinLen) {
    const tail = chain[chain.length - 1];
    impactTriggered = true;
    impactCenter = tail;
    if (tail.special !== 'nova') {
      triggerQueue.push({ kind: 'impact-nova', node: tail, dc: 0, dr: 0, targetType: -1 });
    }
  }

  let qIdx = 0;
  while (qIdx < triggerQueue.length) {
    const { kind, node, dc, dr, targetType } = triggerQueue[qIdx++];
    let hitNodes = [];

    if (kind === 'nova') {
      hitNodes = board.getNovaBlastNodes(node, { expanded: novaOvercharged });
    } else if (kind === 'impact-nova') {
      hitNodes = board.getNovaBlastNodes(node);
    } else if (kind === 'beam') {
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

      // Overcharge 6+: aggiunge anche il raggio perpendicolare (-dr, dc) formando una croce + o ×
      if (beamOvercharged) {
        const perpLine = board.getBeamLine(node, -line.dr, line.dc);
        hitNodes = [...hitNodes, ...perpLine.nodes];
        beamRays.push({
          beamId: node.id,
          startCol: perpLine.startCol,
          startRow: perpLine.startRow,
          endCol: perpLine.endCol,
          endRow: perpLine.endRow,
          color: cfg.juice.beamColor,
        });
      }
    } else if (kind === 'spark') {
      hitNodes = board.getSparkTargets(node, targetType, sparkTargetCount, blastNodeIds);
      for (const hit of hitNodes) {
        sparkArcs.push({
          sparkId: node.id,
          fromCol: node.col,
          fromRow: node.row,
          toCol: hit.col,
          toRow: hit.row,
          color: cfg.juice.sparkColor || '#a3e635',
        });
      }
    }

    for (const hit of hitNodes) {
      if (!blastNodeIds.has(hit.id)) {
        blastNodeIds.add(hit.id);
        extraNodes.push(hit);
        if (kind === 'beam') {
          beamHitIds.add(hit.id);
        }
      }
      // Reazione a catena se il blast colpisce un altro Nova, Beam o Arco
      if (
        (hit.special === 'nova' || hit.special === 'beam' || hit.special === 'spark') &&
        !triggeredIds.has(hit.id)
      ) {
        triggeredIds.add(hit.id);
        const nextDc = Math.sign(hit.col - node.col) || 1;
        const nextDr = Math.sign(hit.row - node.row);
        triggerQueue.push({
          kind: hit.special,
          node: hit,
          dc: nextDc,
          dr: nextDr,
          targetType: fallbackChainType,
        });
      }
    }
  }

  return {
    blastNodeIds,
    extraNodes,
    beamRays,
    beamAnglesById,
    sparkArcs,
    beamIndirectCount: beamHitIds.size,
    impactTriggered,
    impactCenter,
    novaOvercharged,
    beamOvercharged,
    triggeredSpecials: triggeredIds.size + (impactTriggered ? 1 : 0),
  };
}

/**
 * Valuta la soglia di escalation (0 = base, 1 = Catena Forte, 2 = Super Catena / Climax)
 * usando il criterio ibrido: massimo tra lunghezza catena manuale e nodi totali previsti/esplosi.
 */
export function computeChainEscalationTier({ manualLen = 0, totalNodes = 0, cfg } = {}) {
  const esc = cfg?.chainEscalation;
  if (!esc || !esc.enabled) {
    return 0;
  }

  const t2 = esc.tier2;
  if (
    t2 &&
    ((t2.minManualChain > 0 && manualLen >= t2.minManualChain) ||
      (t2.minTotalNodes > 0 && totalNodes >= t2.minTotalNodes))
  ) {
    return 2;
  }

  const t1 = esc.tier1;
  if (
    t1 &&
    ((t1.minManualChain > 0 && manualLen >= t1.minManualChain) ||
      (t1.minTotalNodes > 0 && totalNodes >= t1.minTotalNodes))
  ) {
    return 1;
  }

  return 0;
}

/**
 * Costruisce lo stato di anteprima live durante il drag (raggi Beam, archi Spark, blast Nova/Impatto,
 * Loop target e stima esatta dei nodi totali che esploderanno per la valutazione delle soglie live).
 */
export function buildLivePreview(chain, isLoopClosed, board, cfg, options = {}) {
  if (!chain || chain.length < 2) {
    return {
      specialPreview: null,
      loopTargetType: -1,
      loopPreviewCount: 0,
      totalPreviewCount: chain ? chain.length : 0,
    };
  }

  const specialPreview = resolveChainSpecialEffects(chain, board, cfg, options);
  let totalPreviewCount = specialPreview.blastNodeIds.size;

  if (isLoopClosed && cfg.rules.loopMode === 'clear-color') {
    const lastNormal = [...chain].reverse().find((n) => !n.special);
    const loopTargetType = lastNormal ? lastNormal.type : -1;
    let loopPreviewCount = chain.length;
    if (loopTargetType >= 0) {
      const sameColor = board.findAllOfType(loopTargetType);
      loopPreviewCount = sameColor.length;
      for (const n of sameColor) {
        if (!specialPreview.blastNodeIds.has(n.id)) {
          totalPreviewCount += 1;
        }
      }
    }
    return { specialPreview, loopTargetType, loopPreviewCount, totalPreviewCount };
  }

  return {
    specialPreview,
    loopTargetType: -1,
    loopPreviewCount: 0,
    totalPreviewCount,
  };
}

/**
 * Espande una catena confermata con:
 * 1. nodi indiretti colpiti da Nova / Beam / Arco / Impatto (e relative reazioni a catena);
 * 2. tutti gli altri nodi dello stesso colore se è un Loop in modalità `clear-color`.
 */
export function expandCommittedChain(chainNodes, isLoop, board, cfg, options = {}) {
  const orderedNodes = [...chainNodes];
  const uniqueIds = new Set(orderedNodes.map((n) => n.id));
  const specialResult = resolveChainSpecialEffects(chainNodes, board, cfg, options);

  let indirectBlastCount = 0;
  for (const extra of specialResult.extraNodes) {
    if (!uniqueIds.has(extra.id)) {
      orderedNodes.push(extra);
      uniqueIds.add(extra.id);
      indirectBlastCount += 1;
    }
  }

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

  const usedPrism = chainNodes.some((n) => n.special === 'prism');
  const triggeredSpecials = specialResult.triggeredSpecials + (usedPrism ? 1 : 0);

  return {
    orderedNodes,
    uniqueIds,
    specialResult,
    indirectBlastCount,
    beamIndirectCount: specialResult.beamIndirectCount,
    impactTriggered: specialResult.impactTriggered,
    primaryType,
    usedPrism,
    triggeredSpecials,
  };
}

/**
 * Calcola punteggio e carica barra mosse:
 * - i nodi della catena seguono la curva non lineare (2->0.5, 3->2, 4+->len + 0.4*(len-4));
 * - i nodi indiretti distrutti da Nova/Arco/Impatto contribuiscono con `blastChargeFactor` (0.45),
 *   mentre quelli colpiti da Beam usano `beamBlastChargeFactor` (0.55) per compensare le diagonali corte;
 * - se `surgeActive` è armato: ×2 punti e +50% carica (cap bonus +6 per impedire infiniti).
 */
export function computeChainReward({
  totalNodes,
  rawChainLen,
  indirectBlastCount,
  beamIndirectCount = 0,
  isLoop,
  combo,
  surgeActive = false,
  cfg,
}) {
  const s = cfg.scoring;
  const m = cfg.moves;
  const lenMul = 1 + Math.max(0, rawChainLen - 2) * s.chainMultiplierStep;
  const loopMul = isLoop ? s.loopScoreMultiplier : 1;
  const streakBonus = Math.min(s.maxStreakBonus, combo * s.streakBonusStep);

  let scoreGain = Math.round(
    totalNodes * s.basePerNode * lenMul * loopMul * (1 + streakBonus)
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

  const beamNodes = Math.min(indirectBlastCount, Math.max(0, beamIndirectCount));
  const otherBlastNodes = Math.max(0, indirectBlastCount - beamNodes);
  const baseBlastFactor = m.blastChargeFactor ?? 0.45;
  const beamBlastFactor = m.beamBlastChargeFactor ?? baseBlastFactor;
  const blastCharge = otherBlastNodes * baseBlastFactor + beamNodes * beamBlastFactor;

  let chargeGain = isLoop
    ? Math.min(m.loopChargeCap, Math.max(baseCharge, totalNodes * 0.7))
    : baseCharge + blastCharge;

  if (surgeActive) {
    const surgeCard = cfg.cards?.deck?.find((c) => c.buff === 'surge');
    const scoreMul = surgeCard?.scoreMultiplier ?? 2;
    const chargeBonusRatio = surgeCard?.chargeBonusRatio ?? 0.5;
    const maxBonusCharge = surgeCard?.maxBonusCharge ?? 6;
    scoreGain = Math.round(scoreGain * scoreMul);
    chargeGain += Math.min(maxBonusCharge, chargeGain * chargeBonusRatio);
  }

  const monsterBonusMove =
    !cfg.noRefill && !isLoop && rawChainLen >= (m.monsterChainBonusMovesAt ?? 10) ? 1 : 0;

  return { scoreGain, chargeGain, monsterBonusMove };
}
