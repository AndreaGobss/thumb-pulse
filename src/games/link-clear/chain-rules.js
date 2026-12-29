/**
 * Regole pure di collegamento, chiusura Loop, risoluzione nodi speciali
 * (`nova`, `prism`, `beam` + reazioni a catena BFS) e calcolo ricompense di LinkClear.
 *
 * Nessuno stato mutabile: ogni funzione riceve configurazione, board e catena in ingresso.
 */

export function getMinLoopNodes(cfg) {
  return cfg.rules.allowDiagonals
    ? Math.max(4, Math.round(cfg.rules.minLoopNodesDiag ?? 6))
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

/**
 * Calcola l'effetto combinato di tutti i nodi speciali (`nova` e `beam`) toccati dalla catena,
 * incluse eventuali reazioni a catena se un'esplosione colpisce un altro `nova`/`beam` sulla griglia.
 */
export function resolveChainSpecialEffects(chain, board, cfg) {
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
      // Reazione a catena se il blast colpisce un altro Nova o Beam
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

/**
 * Costruisce lo stato di anteprima live durante il drag (raggi Beam, blast Nova/chain, Loop target).
 */
export function buildLivePreview(chain, isLoopClosed, board, cfg) {
  if (!chain || chain.length < 2) {
    return {
      specialPreview: null,
      loopTargetType: -1,
      loopPreviewCount: 0,
    };
  }

  const specialPreview = resolveChainSpecialEffects(chain, board, cfg);

  if (isLoopClosed && cfg.rules.loopMode === 'clear-color') {
    const lastNormal = [...chain].reverse().find((n) => !n.special);
    const loopTargetType = lastNormal ? lastNormal.type : -1;
    const loopPreviewCount =
      loopTargetType >= 0 ? board.findAllOfType(loopTargetType).length : chain.length;
    return { specialPreview, loopTargetType, loopPreviewCount };
  }

  return {
    specialPreview,
    loopTargetType: -1,
    loopPreviewCount: 0,
  };
}

/**
 * Espande una catena confermata con:
 * 1. nodi indiretti colpiti da Nova / Beam (e relative reazioni a catena);
 * 2. tutti gli altri nodi dello stesso colore se è un Loop in modalità `clear-color`.
 */
export function expandCommittedChain(chainNodes, isLoop, board, cfg) {
  const orderedNodes = [...chainNodes];
  const uniqueIds = new Set(orderedNodes.map((n) => n.id));
  const specialResult = resolveChainSpecialEffects(chainNodes, board, cfg);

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
    primaryType,
    usedPrism,
    triggeredSpecials,
  };
}

/**
 * Calcola punteggio e carica barra mosse:
 * - i nodi della catena seguono la curva non lineare (2->0.5, 3->2, 4+->len + 0.4*(len-4));
 * - i nodi indiretti distrutti da Nova/Beam danno punteggio pieno ma contribuiscono
 *   con `blastChargeFactor` (0.45) alla barra mosse per evitare loop infiniti di carte;
 * - Overclock potenzia lo score delle catene 5+.
 */
export function computeChainReward({
  totalNodes,
  rawChainLen,
  indirectBlastCount,
  isLoop,
  combo,
  overclockBonus,
  cfg,
}) {
  const s = cfg.scoring;
  const m = cfg.moves;
  const lenMul = 1 + Math.max(0, rawChainLen - 2) * s.chainMultiplierStep;
  const loopMul = isLoop ? s.loopScoreMultiplier : 1;
  const streakBonus = Math.min(s.maxStreakBonus, combo * s.streakBonusStep);
  const oc = overclockBonus || { multiplier: 1, minChain: 5 };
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
