/**
 * Parametri centralizzati di LinkClear (tarati con simulazione Monte Carlo per 8 direzioni
 * su griglia 7×8 con carte tattiche, nodi speciali e tetto morbido anti-muro).
 */
export const LINK_CONFIG = {
  // Layout e geometria della griglia (100% parametrici su cols x rows)
  grid: {
    cols: 7,
    rows: 8,
    marginXRatio: 0.055, // margine laterale minimo rispetto alla larghezza canvas
    topRatio: 0.18, // inizio area utile sotto HUD (protetto comunque da safe-area)
    bottomRatio: 0.84, // margine inferiore per comfort pollice
    minTopHudReservePx: 100, // spazio minimo riservato sopra la griglia per Score/Mosse/Barra
    boardPaddingPx: 10, // respiro interno dentro il frame della griglia
    nodeRadiusRatio: 0.36, // raggio visivo del nodo in frazione del lato cella
    tapHitRadiusRatio: 0.50, // hit-test generoso su pointerdown (intera cella)
    dragHitRadiusRatio: 0.39, // cerchio interno in pointermove: preciso anche sulle diagonali strette
  },

  // Regole di collegamento e varietà (tarate per 8 direzioni)
  rules: {
    allowDiagonals: true, // true = 8 direzioni (ortogonali + diagonali), false = 4 direzioni
    // 'off' | 'clear-color' (pulisce tutti i nodi dello stesso tipo) | 'score-bonus' (solo bonus punti)
    loopMode: 'clear-color',
    minChainLength: 2,
    minLoopNodesOrtho: 4, // ciclo minimo in 4 direzioni (quadrato 2×2)
    minLoopNodesDiag: 9, // ciclo minimo in 8 direzioni (evita loop accidentali su rombi da 4)
    colorCount: 5, // partenza a 5 forme/colori per bilanciare la connettività a 8 direzioni
    maxColorCount: 6, // tetto massimo forme/colori (entra il 6° tipo in progressione)
    unlockExtraColorAtTier: 2, // dopo quante ricariche entra il 6° colore nei nuovi spawn (0 = off)
    comboMinChainLength: 4, // catena minima per mantenere/incrementare la streak audio & glow
  },

  // Economia mosse "Flow" con tetto morbido (niente muro verticale a 40 mosse, ma mai infinito):
  // simulato su 250 run: casual ~20 mosse (1-2 carte), skilled ~35-50 (7-9 carte), master ~55-100+ (14+ carte)
  moves: {
    initialMoves: 16,
    maxMovesCap: 28,
    rechargeBase: 18, // carica richiesta per la prima carta
    rechargeStep: 3, // incremento morbido a ogni ricarica (18 -> 21 -> 24 -> 27 -> 30 -> 33 -> 34)
    rechargeMaxThreshold: 34, // tetto morbido sostenibile da un giocatore esperto con Prism/setup
    minThresholdFloor: 12, // limite inferiore anche dopo carte Risonanza
    rechargeReward: 3, // fallback mosse se le carte sono disattivate
    // Curva di carica non lineare: coppie da 2 sbloccano spazio, catene 4+ e setup spingono la run
    pairCharge: 0.5, // carica per coppia da 2 nodi
    tripleCharge: 2.0, // carica per catena da 3 nodi
    chainChargeBonusPerExtra: 0.4, // bonus efficienza per ogni nodo oltre il 4° nella catena
    loopChargeCap: 8, // tetto carica da un Loop (forte, ma impedisce mosse infinite)
    blastChargeFactor: 0.45, // frazione di carica data dai nodi indiretti distrutti da Nova/Arco/Impatto
    beamBlastChargeFactor: 0.55, // leggero boost carica per Beam (compensa le diagonali corte su 7×8)
    monsterChainBonusMovesAt: 10, // +1 mossa istantanea su catena non-loop costruita >= 10 nodi
    lowMovesThreshold: 4, // soglia sotto cui il contatore mosse pulsa in rosso
  },

  // Sistema di 9 carte 100% attive su ricarica in modalità Flow (zero perk passivi)
  cards: {
    enabled: true,
    choicesPerRecharge: 2,
    maxSameSpecialOnBoard: 2, // evita accumulo eccessivo dello stesso nodo speciale
    lowMovesReserveBias: 5, // <= 5 mosse: peso alto (3×) per Riserva nello slot 2
    highMovesReservePenaltyAt: 10, // > 10 mosse: riduce comparsa di Riserva per favorire varietà tattica
    deck: [
      {
        id: 'nova',
        kind: 'special',
        special: 'nova',
        overchargeMinChain: 6,
        title: 'Nova 3×3',
        badge: '+2 Mosse',
        desc: 'Genera un nodo esplosivo 3×3 (stella da 13 celle su catena 6+).',
        moves: 2,
        accent: '#fb923c',
      },
      {
        id: 'prism',
        kind: 'special',
        special: 'prism',
        title: 'Prism',
        badge: '+3 Mosse',
        desc: 'Jolly ponte: collega e cambia colore dentro la stessa catena.',
        moves: 3,
        accent: '#e879f9',
      },
      {
        id: 'beam',
        kind: 'special',
        special: 'beam',
        overchargeMinChain: 6,
        title: 'Beam',
        badge: '+2 Mosse',
        desc: 'Spara un laser lungo la direzione di ingresso (croce +/× su catena 6+).',
        moves: 2,
        accent: '#38bdf8',
      },
      {
        id: 'spark',
        kind: 'special',
        special: 'spark',
        sparkTargets: 5,
        title: 'Arco',
        badge: '+2 Mosse',
        desc: 'Fulmina fino a 5 nodi vicini dello stesso colore della tua catena.',
        moves: 2,
        accent: '#a3e635',
      },
      {
        id: 'converge',
        kind: 'action',
        action: 'converge',
        maxConvertNodes: 6,
        title: 'Convergenza',
        badge: '+2 Mosse',
        desc: 'Converte fino a 6 nodi del colore più raro nel colore dominante.',
        moves: 2,
        accent: '#f472b6',
      },
      {
        id: 'magnet',
        kind: 'action',
        action: 'magnet',
        clusterMin: 3,
        clusterMax: 4,
        title: 'Calamita',
        badge: '+1 Mossa',
        desc: 'Avvicina i nodi dello stesso colore in gruppi giocabili senza toccare gli speciali.',
        moves: 1,
        accent: '#a78bfa',
      },
      {
        id: 'surge',
        kind: 'buff',
        buff: 'surge',
        scoreMultiplier: 2,
        chargeBonusRatio: 0.5,
        maxBonusCharge: 6,
        title: 'Surge',
        badge: '+1 Mossa',
        desc: 'La prossima catena vale ×2 punti e +50% carica barra (max +6).',
        moves: 1,
        accent: '#fb7185',
      },
      {
        id: 'impact',
        kind: 'buff',
        buff: 'impact',
        minChainLength: 4,
        title: 'Impatto',
        badge: '+2 Mosse',
        desc: 'La prossima catena da 4+ nodi esplode in un 3×3 sull’ultimo nodo.',
        moves: 2,
        accent: '#facc15',
      },
      {
        id: 'reserve',
        kind: 'moves',
        title: 'Riserva',
        badge: '+4 Mosse',
        desc: 'Ricarica sicura di mosse extra per salvare o allungare la run.',
        moves: 4,
        accent: '#34d399',
      },
    ],
  },

  // Regole della modalità Clear (svuota griglia senza refill, con compattazione colonne)
  // 6 colori fin da Board 1 + Prism tattico (su Loop / catena 6+ o carry-over Perfect Clear):
  // tarato con simulazione Monte Carlo su percorsi semplici (OPT 3: progressione senza muri)
  clear: {
    startColorCount: 6, // 6 colori/forme fin da Board 1 (niente gradino a Board 3)
    unlock6thAtBoard: 0, // già a 6 colori da subito (0 = off)
    maxRemainingByBoard: [8, 7, 6, 5, 4, 3, 2],
    perfectClearBonus: 1500,
    nearClearBonus: 500,
    boardClearBaseBonus: 250,
    boardTransitionDelayMs: 950,
    // Ricompensa tattica Prism anti-RNG (solo Clear)
    prismOnLoop: true, // chiudere un Loop (6+ nodi) genera 1 Prism sulla griglia
    prismMinChainLength: 6, // oppure una catena manuale >= 6 nodi genera 1 Prism
    maxPrismOnBoard: 2, // fino a 2 Prism attivi (consente di conservare il 1° per il finale)
    maxEarnedPrismsPerBoard: 2, // max 2 Prism guadagnati in-board per livello
    carryOverPrismOnPerfect: true, // Perfect Clear (0 rimasti) fa iniziare la board successiva con 1 Prism
  },

  // Punteggio
  scoring: {
    basePerNode: 25,
    chainMultiplierStep: 0.24, // moltiplicatore crescente: 1 + (len - 2) * step
    loopScoreMultiplier: 1.85, // moltiplicatore extra quando la catena chiude un Loop
    streakBonusStep: 0.08, // bonus leggero per streak consecutiva di catene >= comboMinChainLength
    maxStreakBonus: 0.8,
  },

  // Animazioni di cascata, gravità reale, compattazione orizzontale e squash elastico (su dt virtuale)
  animation: {
    cascadeStaggerMs: 30, // intervallo tra lo scoppio di un nodo e il successivo lungo la catena
    loopExtraStaggerMs: 16, // cadenza più rapida per i nodi extra puliti da Loop / Nova / Beam
    cascadeEndHoldMs: 50, // micro-respiro tra ultimo pop e avvio caduta
    gravityCellsPerSec2: 48, // accelerazione gravitazionale (celle / s^2)
    maxFallSpeedCellsPerSec: 23, // velocità terminale caduta
    compactSpeedCellsPerSec: 12, // velocità scorrimento orizzontale colonne nella modalità Clear
    refillStartOffsetRows: 0.75, // quota sopra il bordo superiore da cui entrano i nuovi nodi
    refillColumnStaggerRows: 0.2, // sfalsamento leggero tra colonne per caduta a cascata
    landingSquashX: 1.16, // deformazione orizzontale all'atterraggio
    landingSquashY: 0.84, // schiacciamento verticale all'atterraggio
    landingBounceDurationMs: 145, // durata rientro elastico a scala 1.0
    selectPulseAmp: 0.14, // micro-bump quando un nodo entra nella catena
    selectPulseDurationMs: 150,
    specialSpawnDurationMs: 340, // animazione comparsa di un nuovo nodo speciale
    beamRayDurationMs: 280, // durata scia laser allo sparo del Beam
    sparkArcDurationMs: 290, // durata scariche elettriche allo sparo di Arco
    shuffleDurationMs: 280,
    landingTickEnabled: true, // micro-thock filtrato quando i nodi toccano terra
  },

  // Juice visivo specifico LinkClear
  juice: {
    shakeMinChain: 5, // screen shake su catene lunghe (>= 5), Loop o esplosioni speciali
    hitstopMinChain: 6, // micro-hitstop visivo su super-catene, Loop o Nova/Beam/Arco
    boardFill: 'rgba(15, 20, 34, 0.56)',
    boardStroke: 'rgba(255, 255, 255, 0.08)',
    cellDot: 'rgba(255, 255, 255, 0.07)',
    loopGlow: '#fef08a',
    novaColor: '#fb923c',
    novaCore: '#fef08a',
    beamColor: '#38bdf8',
    beamCore: '#e0f2fe',
    prismColor: '#e879f9',
    sparkColor: '#a3e635',
    sparkCore: '#ecfccb',
    surgeColor: '#fb7185',
    impactColor: '#facc15',
  },

  // Escalation audiovisiva & aptica su catene lunghe / grandi esplosioni (2 soglie distinte).
  // Tutti i parametri (soglie, visivi live/release, audio, pattern aptici) sono regolabili e disattivabili da qui.
  chainEscalation: {
    enabled: true, // master toggle
    liveVisual: true, // tensione live su linea catena, frame griglia e pillola durante il drag
    releaseVisual: true, // onde d'urto, corona geometrica, glint e pulse perimetrale allo scoppio
    audio: true, // cue di aggancio soglia durante il drag + bloom armonico allo scoppio
    haptics: true, // pattern aptici dedicati per drag, soglie e release

    // Soglia 1 ("Catena Forte"): scatta se catena manuale >= minManualChain OPPURE nodi totali >= minTotalNodes
    tier1: {
      minManualChain: 6,
      minTotalNodes: 9,
    },
    // Soglia 2 ("Super Catena / Climax"): scatta su catene lunghe o esplosioni ~25% della griglia
    tier2: {
      minManualChain: 10, // in Clear (preset linkClear) scende a 9 per compensare assenza speciali e 6 colori
      minTotalNodes: 14,
    },

    // Effetti visivi LIVE durante il drag (zero shadowBlur: tratti stratificati a 120Hz)
    live: {
      lineWidthMulTier1: 1.16, // aumento spessore corpo catena su Tier 1
      lineWidthMulTier2: 1.32, // aumento spessore corpo catena su Tier 2
      lineGlowMulTier1: 1.25, // intensità alone esterno catena su Tier 1
      lineGlowMulTier2: 1.5, // intensità alone esterno catena su Tier 2
      flowPulsesTier1: 2, // impulsi luminosi contemporanei lungo i segmenti (base = 1)
      flowPulsesTier2: 3,
      flowCycleSecTier1: 0.68, // ciclo scorrimento impulso più vivace (base = 0.85s)
      flowCycleSecTier2: 0.52,
      frameRimAlphaTier1: 0.42, // luminosità bordo frame griglia energizzato (Tier 1)
      frameRimAlphaTier2: 0.72, // luminosità bordo frame griglia energizzato (Tier 2)
      cornerBracketAlphaTier2: 0.9, // parentesi neon agli angoli del frame griglia (Tier 2)
      thresholdPulseDurationMs: 320, // durata pulse perimetrale al passaggio soglia
      tier2NonChainNodeAlpha: 0.85, // leggero dimming selettivo nodi fuori catena/blast in Tier 2 (1 = off)
      tier2NodeAuraAlpha: 0.48, // sottile anello pulsante sui nodi agganciati in Tier 2
      pillBumpScaleTier1: 1.1, // micro scale-bump sulla pillola testo sopra la griglia (Tier 1)
      pillBumpScaleTier2: 1.18, // micro scale-bump sulla pillola testo sopra la griglia (Tier 2)
      pillBumpDurationMs: 220,
    },

    // Effetti visivi RELEASE sull'ultimo pop della cascata
    release: {
      shockwaveDurationMsTier1: 360, // durata onda d'urto circolare Tier 1
      shockwaveDurationMsTier2: 460, // durata onda d'urto primaria Tier 2
      shockwaveRadiusMulTier1: 2.8, // raggio massimo in multipli di nodeRadius (Tier 1)
      shockwaveRadiusMulTier2: 4.1, // raggio massimo in multipli di nodeRadius (Tier 2)
      secondaryWaveDelayMs: 55, // ritardo della seconda onda d'urto in Tier 2
      spokesTier1: 8, // micro-raggi geometrici nitidi sul punto finale (Tier 1)
      glintCountTier2: 12, // scintille radiali a segmento corto (Tier 2)
      glintDurationMs: 420,
      glintDistanceMul: 3.1, // corsa particelle glint in multipli di nodeRadius
      polygonSidesTier2: 6, // corona geometrica neon (esagono) in espansione (Tier 2)
      polygonDurationMs: 420,
      boardFlashDurationMsTier1: 280, // bagliore pulito sul bordo del frame griglia (Tier 1)
      boardFlashAlphaTier1: 0.55,
      boardFlashDurationMsTier2: 420, // bagliore sul bordo del frame griglia (Tier 2)
      boardFlashAlphaTier2: 0.85,
      boardInnerWashAlphaTier2: 0.1, // leggero bagliore radiale interno al board (Tier 2)
      boardInnerWashDurationMs: 185,
      outerPulseEnabledTier2: true, // pulse neon sui bordi laterali esterni stile milestone (Tier 2)
      outerPulseDurationMs: 420,
      shakeScaleTier1: 0.82, // moltiplicatore intensità screen shake (Tier 1)
      shakeScaleTier2: 1.15, // moltiplicatore intensità screen shake (Tier 2)
      hitstopMsTier1: 22, // micro-hitstop visivo su Tier 1 (ms, 0 = off)
      hitstopMsTier2: 34, // micro-hitstop visivo su Tier 2 (ms, 0 = off)
      hitstopRecoverMs: 40, // riallineamento fluido post-hitstop (ms)
      climaxLabelColor: '#fef08a', // accento oro morbido sulla label punteggio Tier 2
    },

    // Parametri audio per le primitive generiche di core/audio.js (scala pentatonica Sol maggiore calda)
    audioParams: {
      liveStepHarmonicGainTier1: 0.08, // sottile rinforzo tonale sui passi sopra Soglia 1
      liveStepHarmonicGainTier2: 0.13, // rinforzo tonale sui passi sopra Soglia 2
      liveStepDelaySendTier2: 0.14, // lieve invio al bus delay persistente sopra Soglia 2
      thresholdCueGainTier1: 0.22, // volume cue "harmonic lock" al passaggio 0 -> 1
      thresholdCueGainTier2: 0.3, // volume bicordo caldo al passaggio -> 2
      thresholdCueLowpassHz: 1100,
      thresholdSubGainTier2: 0.16, // leggero sub-thump morbido al passaggio -> 2
      releaseGainTier1: 0.26, // quinta calda allo scoppio finale Tier 1
      releaseSubGainTier1: 0.22, // sub-thump dry allo scoppio finale Tier 1
      releaseLowpassHzTier1: 1080,
      releaseDelaySendTier1: 0.22,
      releaseGainTier2: 0.34, // triade "Creamy Bloom" a 3 note allo scoppio finale Tier 2
      releaseSubGainTier2: 0.3, // sub-bloom profondo dry allo scoppio finale Tier 2
      releaseLowpassHzTier2: 1260,
      releaseNoteStepMsTier2: 34, // arpeggio stretto tra le 3 note del bloom
      releaseDelaySendTier2: 0.32,
      releaseShimmerGainTier2: 0.18, // micro-shimmer percussivo cremoso su Tier 2
    },

    // Pattern aptici in ms (numero singolo o array [vibra, pausa, vibra, ...]) — regolabili da qui
    hapticsParams: {
      stepTier1Ms: 5, // micro-tick passo drag quando sei già in Tier 1
      stepTier2Ms: 6, // micro-tick passo drag quando sei già in Tier 2
      thresholdUpTier1: [5, 16, 7], // aggancio Soglia 1 durante il drag
      thresholdUpTier2: [6, 14, 6, 14, 10], // aggancio Soglia 2 durante il drag
      releaseTier1: [6, 14, 10], // esplosione finale cascata Tier 1
      releaseTier2: [8, 16, 10, 18, 16], // esplosione finale cascata Tier 2 (Climax)
    },
  },

  // Palette forme + colori abbinati (6 tipi ben distinti anche per daltonici)
  types: [
    { id: 0, name: 'Ciano', shape: 'circle', stroke: '#38bdf8', fill: 'rgba(56, 189, 248, 0.26)' },
    { id: 1, name: 'Rosa', shape: 'diamond', stroke: '#f472b6', fill: 'rgba(244, 114, 182, 0.26)' },
    { id: 2, name: 'Viola', shape: 'hexagon', stroke: '#a78bfa', fill: 'rgba(167, 139, 250, 0.26)' },
    { id: 3, name: 'Arancio', shape: 'square', stroke: '#fb923c', fill: 'rgba(251, 146, 60, 0.26)' },
    { id: 4, name: 'Teal', shape: 'triangle', stroke: '#2dd4bf', fill: 'rgba(45, 212, 191, 0.26)' },
    { id: 5, name: 'Oro', shape: 'star', stroke: '#facc15', fill: 'rgba(250, 204, 21, 0.26)' },
  ],

  // Override per sotto-modalità
  presets: {
    linkFlow: {
      hasGameOver: true,
      noRefill: false,
      grid: {
        bottomRatio: 0.78, // riserva spazio pulito sotto la griglia per il dock carte non-bloccante
      },
    },
    linkClear: {
      hasGameOver: true,
      noRefill: true,
      cards: {
        enabled: false,
      },
      rules: {
        // In Clear il Loop dà bonus punteggio + Prism tattico, ma non spazza via un intero colore gratis
        loopMode: 'score-bonus',
        colorCount: 6,
        maxColorCount: 6,
        unlockExtraColorAtTier: 0,
      },
      chainEscalation: {
        tier2: {
          minManualChain: 9, // a 6 colori senza speciali/clear-color una catena da 9+ è già climax
        },
      },
    },
  },
};

function mergeChainEscalation(base, presetPart, ovPart) {
  const p = presetPart || {};
  const o = ovPart || {};
  return {
    ...base,
    ...p,
    ...o,
    tier1: { ...base.tier1, ...(p.tier1 || {}), ...(o.tier1 || {}) },
    tier2: { ...base.tier2, ...(p.tier2 || {}), ...(o.tier2 || {}) },
    live: { ...base.live, ...(p.live || {}), ...(o.live || {}) },
    release: { ...base.release, ...(p.release || {}), ...(o.release || {}) },
    audioParams: { ...base.audioParams, ...(p.audioParams || {}), ...(o.audioParams || {}) },
    hapticsParams: { ...base.hapticsParams, ...(p.hapticsParams || {}), ...(o.hapticsParams || {}) },
  };
}

export function resolveLinkConfig(modeId = 'linkFlow', overrides = null) {
  const preset = LINK_CONFIG.presets[modeId] || LINK_CONFIG.presets.linkFlow;
  const ov = overrides || {};

  return {
    hasGameOver: ov.hasGameOver ?? preset.hasGameOver ?? true,
    noRefill: ov.noRefill ?? preset.noRefill ?? false,
    grid: { ...LINK_CONFIG.grid, ...(preset.grid || {}), ...(ov.grid || {}) },
    rules: { ...LINK_CONFIG.rules, ...(preset.rules || {}), ...(ov.rules || {}) },
    moves: { ...LINK_CONFIG.moves, ...(preset.moves || {}), ...(ov.moves || {}) },
    cards: { ...LINK_CONFIG.cards, ...(preset.cards || {}), ...(ov.cards || {}) },
    clear: { ...LINK_CONFIG.clear, ...(preset.clear || {}), ...(ov.clear || {}) },
    scoring: { ...LINK_CONFIG.scoring, ...(preset.scoring || {}), ...(ov.scoring || {}) },
    animation: { ...LINK_CONFIG.animation, ...(preset.animation || {}), ...(ov.animation || {}) },
    juice: { ...LINK_CONFIG.juice, ...(preset.juice || {}), ...(ov.juice || {}) },
    chainEscalation: mergeChainEscalation(
      LINK_CONFIG.chainEscalation,
      preset.chainEscalation,
      ov.chainEscalation
    ),
    types: LINK_CONFIG.types,
  };
}