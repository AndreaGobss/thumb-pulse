import { CONFIG } from '../../config.js';

/**
 * Sistema di carte tattiche per la modalità Flow:
 * - query sui perk permanenti della run (`overclock`, `resonance`);
 * - pesca pesata dei 2 slot su ricarica (speciale + bivio sopravvivenza/perk/speciale);
 * - applicazione della carta scelta, feedback visivi/audio e check anti-deadlock.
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
  onThresholdChanged = null,
}) {
  // Coda FIFO di nodi speciali attivati dal dock durante cascate/cadute attive
  let queuedSpecials = [];

  function resetQueuedSpecials() {
    queuedSpecials = [];
  }

  function hasQueuedSpecials() {
    return queuedSpecials.length > 0;
  }

  function hasPendingOffer() {
    return Array.isArray(state.pendingCardChoices) && state.pendingCardChoices.length > 0;
  }

  function getResonanceReduction() {
    const cfg = getConfig();
    const card = cfg.cards.deck.find((c) => c.perk === 'resonance');
    return state.resonanceStacks * (card?.thresholdReduction ?? 3);
  }

  function getOverclockBonus() {
    const cfg = getConfig();
    const card = cfg.cards.deck.find((c) => c.perk === 'overclock');
    return {
      multiplier: 1 + state.overclockStacks * (card?.scoreBonusPerStack ?? 0.25),
      minChain: card?.minChainForBonus ?? 5,
    };
  }

  function getHudPerkTokens() {
    const perks = [];
    if (state.overclockStacks > 0) perks.push(`OC ×${state.overclockStacks}`);
    if (state.resonanceStacks > 0) perks.push(`-${getResonanceReduction()}`);
    return perks;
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

  function drawCardOffer() {
    const cfg = getConfig();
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

  function flushQueuedSpecials(now) {
    let spawnedCount = 0;
    while (queuedSpecials.length > 0) {
      const kind = queuedSpecials.shift();
      const spawned = board.spawnSpecialNode(kind, now);
      if (spawned) {
        applySpecialSpawnVisual(spawned, now);
        spawnedCount += 1;
      }
    }
    return spawnedCount;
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

    if (card.kind === 'special' && card.special) {
      if (deferBoardMutation) {
        // Evita di trasformare nodi mentre cascata/refill stanno modificando la griglia
        queuedSpecials.push(card.special);
      } else {
        const spawned = board.spawnSpecialNode(card.special, now);
        applySpecialSpawnVisual(spawned, now);
      }
    } else if (card.kind === 'perk') {
      if (card.perk === 'overclock') {
        state.overclockStacks += 1;
      } else if (card.perk === 'resonance') {
        state.resonanceStacks += 1;
        onThresholdChanged?.();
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
      index: Math.min(3, Math.max(0, state.recharges - 1)),
      modeId: 'arcade',
    });
    host.vibrate(CONFIG.haptics.doubleHitDurationMs);

    notifyCardOffer(null);

    if (!deferBoardMutation && !board.hasAnyValidPair(cfg.rules.allowDiagonals)) {
      board.shufflePreservingCounts(now);
      state.lastShuffleAt = now;
      telemetry.shufflesCount += 1;
    }

    return true;
  }

  return {
    resetQueuedSpecials,
    hasQueuedSpecials,
    hasPendingOffer,
    flushQueuedSpecials,
    getResonanceReduction,
    getOverclockBonus,
    getHudPerkTokens,
    drawCardOffer,
    notifyCardOffer,
    applySpecialSpawnVisual,
    chooseCard,
  };
}
