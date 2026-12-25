/**
 * Unica fonte di verità per tutti i parametri di ThumbPulse:
 * rendering, comfort zone, dimensioni, timing, scoring, audio e vibrazione.
 */
export const CONFIG = {
  render: {
    // Limite superiore al DPR per mantenere 60 fps stabili su display ad altissima densità
    maxDpr: 2,
    showComfortZoneGuide: true,
    hudTopOffsetPx: 24,
    hudHorizontalPaddingPx: 20,
  },

  loop: {
    // Clamp massimo per dt (secondi) per evitare salti dopo cambio tab o notifiche
    maxDtSeconds: 0.05,
  },

  // Comfort zone ergonomica per i due pollici in portrait (coordinate normalizzate 0..1)
  comfortZone: {
    top: 0.35, // 35% dall'alto
    bottom: 0.80, // 80% dall'alto
    marginX: 0.11, // 11% di margine sinistro e destro (range target 10–12%)
    centerGapX: 0.14, // fascia centrale libera per separare pollice SX e pollice DX
    minDistanceFromPrevNormalized: 0.14, // evita spawn sovrapposti al target precedente
    doubleTapMaxVerticalDelta: 0.18, // massima differenza verticale tra i due nodi di un double-tap
  },

  target: {
    // Raggio proporzionale alla larghezza viewport, con limiti in CSS px
    radiusRatio: 0.095,
    minRadiusPx: 32,
    maxRadiusPx: 46,
    // Tolleranza spaziale extra attorno al cerchio per compensare l'impronta del pollice
    hitSlopPx: 14,
    // Scala iniziale dell'anello di approccio rispetto al raggio del target
    approachStartScale: 2.35,
    approachRingLineWidth: 3.5,
    targetBorderWidth: 3,
    doubleLinkLineWidth: 3,
  },

  timing: {
    // Durata dell'avvicinamento dell'anello prima del momento perfetto (ms)
    approachTimeMs: 650,
    // Intervallo base tra uno spawn e il successivo (ms)
    spawnIntervalMs: 800,
    // Ritardo iniziale prima del primo target (ms)
    initialDelayMs: 650,
    // Finestre di giudizio rispetto a hitTime (±ms)
    perfectWindowMs: 75,
    goodWindowMs: 200,
    // Oltre hitTime + missWindowMs il target scade come MISS
    missWindowMs: 250,
    // Finestra massima di sincronia tra i due pollici in un double-tap (range 80–120 ms)
    doubleTapToleranceMs: 100,
  },

  patterns: {
    // Probabilità di generare un double-tap simultaneo collegato invece di un target singolo
    doubleTapChance: 0.3,
    // Probabilità che un target singolo sia uno swipe direzionale invece di un tap base
    swipeChance: 0.3,
    // Evita due double-tap consecutivi troppo ravvicinati
    minSinglesBetweenDoubles: 1,
  },

  // Parametri di riconoscimento e resa visiva per i target swipe direzionali
  swipe: {
    // Raggio/distanza minima dello swipe in CSS px per confermare il gesto
    minDistancePx: 34,
    // Tolleranza angolare rispetto alla direzione richiesta (±gradi)
    angleToleranceDeg: 40,
    // Velocità minima dello swipe (CSS px / secondo) per distinguere uno flick da un trascinamento lento
    minSpeedPxPerSec: 260,
    // Margine anticipato (ms) prima di goodWindowMs per agganciare il pollice all'inizio dello flick
    earlyTouchGraceMs: 100,
    // Lunghezza della coda/freccia direzionale rispetto al raggio del target
    tailLengthRatio: 1.05,
  },

  scoring: {
    perfectPoints: 100,
    goodPoints: 50,
    // Moltiplicatore extra quando entrambi i nodi di un double-tap vengono chiusi in sincronia
    doubleTapBonusMultiplier: 1.5,
    // Moltiplicatore extra per uno swipe direzionale chiuso correttamente
    swipeBonusMultiplier: 1.25,
  },

  effects: {
    hitPulseDurationMs: 280,
    missFadeDurationMs: 320,
    judgmentDurationMs: 420,
    judgmentRisePx: 26,
  },

  colors: {
    background: '#0b0e17',
    backgroundGlow: '#131a2b',
    comfortZoneStroke: 'rgba(255, 255, 255, 0.06)',
    comfortZoneDivider: 'rgba(255, 255, 255, 0.04)',

    // Colori distinti per lato SX, lato DX e coppia double-tap
    leftFill: 'rgba(56, 189, 248, 0.22)',
    leftStroke: '#38bdf8',
    rightFill: 'rgba(244, 114, 182, 0.22)',
    rightStroke: '#f472b6',

    doubleFill: 'rgba(167, 139, 250, 0.24)',
    doubleStroke: '#a78bfa',
    doubleLink: 'rgba(167, 139, 250, 0.45)',
    doubleLinkArmed: 'rgba(250, 204, 21, 0.85)',

    armedFill: 'rgba(250, 204, 21, 0.32)',
    armedStroke: '#facc15',

    swipeFill: 'rgba(251, 146, 60, 0.24)',
    swipeStroke: '#fb923c',
    swipeTrackingFill: 'rgba(251, 146, 60, 0.42)',
    swipeTrackingStroke: '#fdba74',
    swipeTail: 'rgba(251, 146, 60, 0.78)',

    approachRing: 'rgba(248, 250, 252, 0.82)',

    perfectFeedback: '#34d399',
    goodFeedback: '#38bdf8',
    missFeedback: '#fb7185',

    hudPrimary: '#f8fafc',
    hudSecondary: 'rgba(248, 250, 252, 0.62)',
    hudComboAccent: '#facc15',
  },

  audio: {
    enabled: true,
    masterVolume: 0.7,
  },

  haptics: {
    enabled: true,
    hitDurationMs: 12,
    doubleHitDurationMs: 20,
    swipeHitDurationMs: 16,
    missDurationMs: 35,
  },
};
