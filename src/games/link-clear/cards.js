import { CONFIG } from '../../config.js';

/**
 * Sistema di 9 carte tattiche 100% attive per la modalità Flow (zero perk passivi):
 * - pescaggio pesato a 2 slot per ruolo (Slot 1: Speciale o Azione board; Slot 2: Buff, Riserva dinamica
 *   o categoria alternativa) con memoria anti-ripetizione e filtro sui buff già armati;
 * - coda FIFO sicura per le mutazioni griglia (`special` e `action`) attivate durante cascate/cadute;
 * - applicazione immediata di `buff` (`surge`, `impact`), `moves` (`reserve`), feedback e anti-deadlock.
 */
export function createLinkCards({
  getConfig,
  board,
  renderer,
  effects,
  audio,
  getHost,
  state,
  telemetry,
  onCardOffer = null,
}) {
  // Coda FIFO di carte che modificano la griglia (`special` o `action`) toccate durante cascate/cadute
  let queuedBoardActions = [];
  let lastOfferSig = '';

  function resetQueuedActions() {
    queuedBoardActions = [];
  }

  function resetDraftHistory() {
    lastOfferSig = '';
  }

  function hasQueuedActions() {
    return queuedBoardActions.length > 0;
  }

  function hasPendingOffer() {
    return Array.isArray(state.pendingCardChoices) && state.pendingCardChoices.length > 0;
  }

  function notifyCardOffer(cards, meta = null) {
    const nextCards = Array.isArray(cards) && cards.length > 0 ? cards : null;
    state.pendingCardChoices = nextCards;
    const payloadMeta = nextCards
      ? {
          urgent: Boolean(meta?.urgent ?? state.movesLeft <= 0),
          replaced: Boolean(meta?.replaced),
          nudge: Boolean(meta?.nudge),
        }
      : null;
    onCardOffer?.(
      nextCards ? nextCards.map((c) => ({ ...c })) : null,
      payloadMeta
    );
  }

  function pickWeighted(items) {
    let total = 0;
    for (const item of items) {
      total += Math.max(0, item.weight);
    }
    if (total <= 0) return items[0]?.card || null;
    let roll = Math.random() * total;
    for (const item of items) {
      roll -= Math.max(0, item.weight);
      if (roll <= 0) return item.card;
    }
    return items[items.length - 1]?.card || null;
  }

  function buildSingleOffer(cfg) {
    const deck = cfg.cards.deck || [];
    const maxSame = cfg.cards.maxSameSpecialOnBoard ?? 2;

    const specialPool = deck.filter(
      (c) => c.kind === 'special' && board.countSpecial(c.special) < maxSame
    );
    const actionPool = deck.filter((c) => c.kind === 'action');
    const buffPool = deck.filter((c) => {
      if (c.kind !== 'buff') return false;
      if (c.buff === 'surge' && state.activeBuffs?.surge) return false;
      if (c.buff === 'impact' && state.activeBuffs?.impact) return false;
      return true;
    });
    const reserveCard = deck.find((c) => c.id === 'reserve') || null;

    const pickRandom = (arr) => arr[Math.floor(Math.random() * arr.length)];
    const chosen = [];

    // Slot 1: Strumento Board — 70% Speciale (Nova/Prism/Beam/Arco), 30% Azione Board (Convergenza/Calamita)
    if (specialPool.length > 0 && actionPool.length > 0) {
      chosen.push(Math.random() < 0.7 ? pickRandom(specialPool) : pickRandom(actionPool));
    } else if (specialPool.length > 0) {
      chosen.push(pickRandom(specialPool));
    } else if (actionPool.length > 0) {
      chosen.push(pickRandom(actionPool));
    } else if (buffPool.length > 0) {
      chosen.push(pickRandom(buffPool));
    } else if (reserveCard) {
      chosen.push(reserveCard);
    }

    const first = chosen[0] || null;
    const lowMoves = state.movesLeft <= (cfg.cards.lowMovesReserveBias ?? 5);
    const highMoves = state.movesLeft > (cfg.cards.highMovesReservePenaltyAt ?? 10);

    // Slot 2: Bivio reale — privilegia una categoria diversa da Slot 1 tra Buff, Riserva dinamica e board tool opposto
    const slot2Weighted = [];

    if (reserveCard && first?.id !== reserveCard.id) {
      const reserveWeight = lowMoves ? 3.2 : highMoves ? 0.45 : 1.15;
      slot2Weighted.push({ card: reserveCard, weight: reserveWeight });
    }

    for (const buff of buffPool) {
      if (first?.id === buff.id) continue;
      slot2Weighted.push({ card: buff, weight: 1.35 });
    }

    if (first?.kind === 'special') {
      for (const action of actionPool) {
        slot2Weighted.push({ card: action, weight: 0.75 });
      }
      for (const sp of specialPool) {
        if (sp.id !== first.id) {
          slot2Weighted.push({ card: sp, weight: 0.35 });
        }
      }
    } else if (first?.kind === 'action') {
      for (const sp of specialPool) {
        slot2Weighted.push({ card: sp, weight: 0.95 });
      }
      for (const action of actionPool) {
        if (action.id !== first.id) {
          slot2Weighted.push({ card: action, weight: 0.2 });
        }
      }
    } else {
      for (const sp of specialPool) {
        if (sp.id !== first?.id) slot2Weighted.push({ card: sp, weight: 0.8 });
      }
      for (const action of actionPool) {
        if (action.id !== first?.id) slot2Weighted.push({ card: action, weight: 0.7 });
      }
    }

    if (slot2Weighted.length > 0) {
      const second = pickWeighted(slot2Weighted);
      if (second) chosen.push(second);
    }

    return chosen.slice(0, cfg.cards.choicesPerRecharge || 2);
  }

  function drawCardOffer() {
    const cfg = getConfig();
    let offer = buildSingleOffer(cfg);

    // Anti-ripetizione morbida: riprova fino a 3 volte se esce esattamente la stessa coppia precedente
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const sig = offer.map((c) => c.id).sort().join('|');
      if (!lastOfferSig || sig !== lastOfferSig) break;
      offer = buildSingleOffer(cfg);
    }

    lastOfferSig = offer.map((c) => c.id).sort().join('|');
    return offer;
  }

  function applySpecialSpawnVisual(node, now) {
    if (!node) return;
    const host = getHost();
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

  function applyBoardCardEffect(card, now) {
    if (!card) return false;
    const host = getHost();

    if (card.kind === 'special' && card.special) {
      const spawned = board.spawnSpecialNode(card.special, now);
      applySpecialSpawnVisual(spawned, now);
      return Boolean(spawned);
    }

    if (card.kind === 'action' && card.action === 'converge') {
      const { convertedNodes, targetType } = board.convergeColors(card.maxConvertNodes ?? 6, now);
      const spec = targetType >= 0 ? renderer.getTypeSpec(targetType) : null;
      const metrics = host.getMetrics();
      for (const node of convertedNodes) {
        const pos = renderer.cellToNormalized(node.visualX ?? node.col, node.visualY, metrics);
        state.effects.push({
          kind: 'ring',
          nx: pos.nx,
          ny: pos.ny,
          color: spec?.stroke || card.accent,
          grade: 'perfect',
          expandScale: 1.32,
          lineWidth: 3.6,
          delayMs: 0,
          createdAt: now,
          durationMs: 340,
        });
      }
      state.statusBanner = {
        text: convertedNodes.length > 0 ? `CONVERGENZA ×${convertedNodes.length}!` : 'CONVERGENZA!',
        color: spec?.stroke || card.accent,
        startedAt: now,
        durationMs: 1200,
      };
      return convertedNodes.length > 0;
    }

    if (card.kind === 'action' && card.action === 'magnet') {
      const moved = board.magnetizeColors(
        { clusterMin: card.clusterMin ?? 4, clusterMax: card.clusterMax ?? 6 },
        now
      );
      state.statusBanner = {
        text: 'CALAMITA ATTIVA!',
        color: card.accent,
        startedAt: now,
        durationMs: 1200,
      };
      return moved > 0;
    }

    return false;
  }

  function flushQueuedActions(now) {
    let appliedCount = 0;
    while (queuedBoardActions.length > 0) {
      const card = queuedBoardActions.shift();
      if (applyBoardCardEffect(card, now)) {
        appliedCount += 1;
      }
    }
    return appliedCount;
  }

  function chooseCard(cardId, now, { deferBoardMutation = false } = {}) {
    if (!hasPendingOffer()) return false;
    const card = state.pendingCardChoices.find((c) => c.id === cardId);
    if (!card) return false;

    const cfg = getConfig();
    const host = getHost();
    telemetry.cardsPicked += 1;

    if (card.moves > 0) {
      state.movesLeft = Math.min(cfg.moves.maxMovesCap, state.movesLeft + card.moves);
    }

    const mutatesBoard = card.kind === 'special' || card.kind === 'action';
    if (mutatesBoard) {
      if (deferBoardMutation) {
        // Evita conflitti mentre cascata o caduta gravitazionale stanno modificando la griglia
        queuedBoardActions.push({ ...card });
      } else {
        applyBoardCardEffect(card, now);
      }
    } else if (card.kind === 'buff') {
      if (card.buff === 'surge') {
        state.activeBuffs.surge = true;
        state.statusBanner = {
          text: 'SURGE ×2 PRONTO!',
          color: card.accent,
          startedAt: now,
          durationMs: 1250,
        };
      } else if (card.buff === 'impact') {
        state.activeBuffs.impact = true;
        state.statusBanner = {
          text: 'IMPATTO 3×3 PRONTO!',
          color: card.accent,
          startedAt: now,
          durationMs: 1250,
        };
      }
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
      index: Math.min(3, Math.max(0, state.recharges - 1)),
      modeId: 'arcade',
    });
    host.vibrate(CONFIG.haptics.doubleHitDurationMs);

    notifyCardOffer(null);

    if (mutatesBoard && !deferBoardMutation && !board.hasAnyValidPair(cfg.rules.allowDiagonals)) {
      board.shufflePreservingCounts(now);
      state.lastShuffleAt = now;
      telemetry.shufflesCount += 1;
    }

    return true;
  }

  return {
    resetQueuedActions,
    resetDraftHistory,
    hasQueuedActions,
    hasPendingOffer,
    flushQueuedActions,
    drawCardOffer,
    notifyCardOffer,
    applySpecialSpawnVisual,
    chooseCard,
  };
}
