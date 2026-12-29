/**
 * Parametri centralizzati di LinkClear (tarati con simulazione Monte Carlo per 8 direzioni
 * su griglia 7×8 e ulteriormente tarabili dal vivo tramite link-lab.html).
 */
export const LINK_CONFIG = {
  // Layout e geometria della griglia (100% parametrici su cols x rows)
  grid: {
    cols: 7,
    rows: 8,
    marginXRatio: 0.055, // margine laterale minimo rispetto alla larghezza canvas
    topRatio: 0.22, // inizio area utile sotto HUD (protetto comunque da safe-area)
    bottomRatio: 0.90, // margine inferiore per comfort pollice
    minTopHudReservePx: 126, // spazio minimo riservato sopra la griglia per Score/Mosse/Barra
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
    minLoopNodesDiag: 6, // ciclo minimo in 8 direzioni (evita loop accidentali su rombi da 4)
    colorCount: 5, // partenza a 5 forme/colori per bilanciare la connettività a 8 direzioni
    maxColorCount: 6, // tetto massimo forme/colori (entra il 6° tipo in progressione)
    unlockExtraColorAtTier: 2, // dopo quante ricariche entra il colore extra nei nuovi spawn (0 = off)
    comboMinChainLength: 4, // catena minima per mantenere/incrementare la streak audio & glow
  },

  // Economia mosse "Flow" (non time-based, curva non lineare + soglia crescente anti-infinito)
  // Tarata su 7×8 a 8 direzioni: casual ~20 mosse, skilled ~33-40 mosse, mai infinito.
  moves: {
    initialMoves: 16,
    maxMovesCap: 30,
    rechargeBase: 20, // carica richiesta per la prima ricarica mosse
    rechargeStep: 4, // incremento soglia a ogni ricarica (20 -> 24 -> 28 -> 32 -> ...)
    rechargeMaxThreshold: 64, // tetto massimo della soglia
    rechargeReward: 3, // mosse aggiunte a ogni ricarica completata
    // Curva di carica non lineare: coppie da 2 sbloccano spazio ma non farmano mosse;
    // catene lunghe (4+) sono il motore vero della ricarica.
    pairCharge: 0.5, // carica per coppia da 2 nodi
    tripleCharge: 2.0, // carica per catena da 3 nodi
    chainChargeBonusPerExtra: 0.35, // bonus efficienza per ogni nodo oltre il 4° nella catena
    loopChargeCap: 8, // tetto carica da un Loop (premiante ma impedisce mosse infinite)
    lowMovesThreshold: 4, // soglia sotto cui il contatore mosse pulsa in rosso
  },

  // Regole della modalità Clear (svuota griglia senza refill, con compattazione colonne)
  clear: {
    startColorCount: 5, // Board 1-2 con 5 colori/forme
    unlock6thAtBoard: 3, // dalla Board 3 entra il 6° colore/forma
    // Numero massimo di nodi rimasti a fine board per avanzare alla board successiva
    // (indice 0 = Board 1, l'ultimo valore vale per tutte le board successive)
    maxRemainingByBoard: [6, 5, 6, 5, 4],
    perfectClearBonus: 1500, // bonus per 0 nodi rimasti
    nearClearBonus: 500, // bonus per 1-2 nodi rimasti
    boardClearBaseBonus: 250, // bonus base al superamento della board
    boardTransitionDelayMs: 950, // breve pausa celebrativa prima della discesa della nuova board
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
    loopExtraStaggerMs: 16, // cadenza più rapida per i nodi extra puliti dal Loop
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
    shuffleDurationMs: 280,
    landingTickEnabled: true, // micro-thock filtrato quando i nodi toccano terra
  },

  // Juice visivo specifico LinkClear
  juice: {
    shakeMinChain: 5, // screen shake su catene lunghe (>= 5) o Loop
    hitstopMinChain: 6, // micro-hitstop visivo su super-catene o Loop
    boardFill: 'rgba(15, 20, 34, 0.56)',
    boardStroke: 'rgba(255, 255, 255, 0.08)',
    cellDot: 'rgba(255, 255, 255, 0.07)',
    loopGlow: '#fef08a',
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
    },
    linkClear: {
      hasGameOver: true,
      noRefill: true,
      rules: {
        // In Clear il Loop dà bonus punteggio ma non spazza via un intero colore gratis
        loopMode: 'score-bonus',
        colorCount: 5,
        maxColorCount: 6,
        unlockExtraColorAtTier: 0,
      },
    },
  },
};

export function resolveLinkConfig(modeId = 'linkFlow', overrides = null) {
  const preset = LINK_CONFIG.presets[modeId] || LINK_CONFIG.presets.linkFlow;
  const ov = overrides || {};

  return {
    hasGameOver: ov.hasGameOver ?? preset.hasGameOver ?? true,
    noRefill: ov.noRefill ?? preset.noRefill ?? false,
    grid: { ...LINK_CONFIG.grid, ...(preset.grid || {}), ...(ov.grid || {}) },
    rules: { ...LINK_CONFIG.rules, ...(preset.rules || {}), ...(ov.rules || {}) },
    moves: { ...LINK_CONFIG.moves, ...(preset.moves || {}), ...(ov.moves || {}) },
    clear: { ...LINK_CONFIG.clear, ...(preset.clear || {}), ...(ov.clear || {}) },
    scoring: { ...LINK_CONFIG.scoring, ...(preset.scoring || {}), ...(ov.scoring || {}) },
    animation: { ...LINK_CONFIG.animation, ...(preset.animation || {}), ...(ov.animation || {}) },
    juice: { ...LINK_CONFIG.juice, ...(preset.juice || {}), ...(ov.juice || {}) },
    types: LINK_CONFIG.types,
  };
}
