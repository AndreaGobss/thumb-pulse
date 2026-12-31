/**
 * Unica fonte di verità per tutti i parametri di ThumbPulse.
 *
 * Struttura:
 * - `MODES`: preset completi per modalità (`zen` / `arcade` / `hardcore`) usati dalle partite attive
 *   per timing, pattern, meccaniche abilitate, combo, energia (HP), onde o scaling continuo.
 * - `CONFIG`: parametri condivisi/trasversali (rendering, comfort zone, target, swipe,
 *   scoring, colori + token UI, juice, audio, haptics, persistenza) e fallback sicuri.
 */

export const MODES = {
  zen: {
    id: 'zen',
    game: 'classic',
    label: 'Zen',
    subtitle: 'Per paponi gay · Nessun game over',
    hasGameOver: false,
    health: null,
    combo: {
      // In Zen un miss riduce la combo dolcemente invece di azzerarla di colpo
      missMode: 'soft',
      keepRatio: 0.5, // frazione massima conservata su miss
      minLoss: 2, // perdita minima garantita se combo > 0
    },
    timing: {
      approachTimeMs: 760, // durata chiusura dell'anello di approccio (ms)
      spawnIntervalMs: 880, // intervallo base tra uno spawn e il successivo (ms)
      initialDelayMs: 750, // attesa prima del primo target a inizio partita (ms)
      perfectWindowMs: 95, // tolleranza ±ms attorno a hitTime per PERFECT
      goodWindowMs: 240, // tolleranza ±ms attorno a hitTime per GOOD
      missWindowMs: 290, // ritardo oltre hitTime dopo il quale il target scade in MISS (ms)
      doubleTapToleranceMs: 125, // delta massimo tra primo e secondo pollice in un double-tap (ms)
    },
    patterns: {
      // Alta alternanza SX/DX per un flusso rilassato e naturale
      alternationChance: 0.94,
      doubleTapChance: 0.24,
      swipeChance: 0.18,
      minSinglesBetweenDoubles: 3, // minimo di target singoli tra due double-tap
      doublePostDelayMultiplier: 1.2, // moltiplicatore pausa extra dopo una coppia double-tap
    },
    // Toggle configurabili per meccanica (false azzera il contributo e ri-normalizza le restanti)
    mechanics: {
      swipe: true,
      doubleTap: true,
      burstChain: true,
    },
    burst: {
      enabled: true,
      chance: 0.16, // probabilità moderata per mantenere il flusso Zen arioso ma percepibile
      minNodes: 3,
      maxNodes: 4,
      // Cadenza fluida per una strisciata naturale del pollice (non lenta)
      spacingMs: 80,
      arcSpanRatio: 0.42, // estensione morbida dell'arco nella comfort zone
      dragRadiusMultiplier: 1.8, // hit-test generoso durante il trascinamento continuo
      dragEarlyWindowMs: 280, // finestra anticipata permissiva per sweep fluidi e naturali
      maxDamagePerChainArcade: null,
      disableInBreather: false,
      minPatternsBetweenBursts: 3,
      maxPatternsBetweenBursts: 20, // evita lunghi tratti senza alcun burst in Zen
      postChainDelayMultiplier: 1.25,
    },
    waves: null,
  },

  arcade: {
    id: 'arcade',
    game: 'classic',
    label: 'Arcade',
    subtitle: 'Swishhh · Difficoltà a onde',
    hasGameOver: true,
    health: {
      max: 100,
      start: 100,
      missDamage: 22,
      // Una coppia double-tap mancata infligge un solo danno leggermente più alto
      doubleMissDamage: 26,
      // Danno per singolo nodo burst mancato (limitato per catena da maxDamagePerChainArcade)
      burstNodeMissDamage: 10,
      perfectHeal: 4,
      goodHeal: 1.5,
      doubleHealBonus: 1.25, // moltiplicatore cura su double-tap riuscito
      swipeHealBonus: 1.15, // moltiplicatore cura su swipe riuscito
      burstNodeHealRatio: 0.45, // cura leggera per singolo nodo burst
      burstCompleteHealBonus: 4.5, // bonus cura al completamento perfetto (0 miss) della catena
      lowThreshold: 30, // soglia HP sotto cui la barra diventa rossa e pulsa
    },
    combo: {
      missMode: 'reset', // in Arcade ogni miss azzera la combo
      keepRatio: 0,
      minLoss: 0,
    },
    timing: {
      approachTimeMs: 600, // durata iniziale anello di approccio (accelerata dalle onde)
      spawnIntervalMs: 720, // cadenza iniziale di spawn (accelerata dalle onde)
      initialDelayMs: 610, // attesa prima del primo target a inizio partita (ms)
      perfectWindowMs: 70, // tolleranza ±ms per PERFECT
      goodWindowMs: 185, // tolleranza ±ms per GOOD
      missWindowMs: 235, // ritardo massimo oltre hitTime prima del MISS (ms)
      doubleTapToleranceMs: 95, // delta massimo tra i due pollici per chiudere un double-tap (ms)
    },
    patterns: {
      alternationChance: 0.8,
      doubleTapChance: 0.34, // probabilità base di double-tap (cresce con le onde)
      swipeChance: 0.26, // probabilità base di swipe (cresce con le onde)
      minSinglesBetweenDoubles: 1,
      doublePostDelayMultiplier: 1.12,
    },
    // Toggle configurabili per meccanica (false azzera il contributo e ri-normalizza le restanti)
    mechanics: {
      swipe: true,
      doubleTap: true,
      burstChain: true,
    },
    burst: {
      enabled: true,
      chance: 0.14, // probabilità base di burst-arc nelle onde di build-up
      minNodes: 3,
      maxNodes: 5,
      // Cadenza scattante: 3-5 nodi in un unico sweep rapido e soddisfacente (~160-320 ms)
      spacingMs: 100,
      arcSpanRatio: 0.38, // estensione ergonomica lungo il movimento naturale del pollice
      dragRadiusMultiplier: 1.85, // moltiplicatore raggio di hit durante pointermove
      dragEarlyWindowMs: 210,
      // Cap massimo al danno HP cumulativo dai miss della stessa catena
      maxDamagePerChainArcade: 28,
      disableInBreather: true,
      minPatternsBetweenBursts: 2,
      maxPatternsBetweenBursts: 6, // garantisce presenza regolare nelle onde di build-up
      postChainDelayMultiplier: 1.15,
    },
    // Progressione a onde (ciclo = buildUpDurationMs + breatherDurationMs, funzione pura di gameTimeMs)
    waves: {
      enabled: true,
      buildUpDurationMs: 9000,
      // Allungamento progressivo del build-up onda dopo onda (step fisso, moltiplicatore o entrambi):
      // durata(k) = min(maxBuildUpDurationMs, buildUpDurationMs * waveBuildUpMultiplier^k + k * waveBuildUpStepMs)
      waveBuildUpStepMs: 1000, // incremento fisso per onda in ms (0 per usare solo il moltiplicatore)
      waveBuildUpMultiplier: 1.035, // moltiplicatore per onda (1 = crescita lineare pura, es. 1.08 per curva crescente)
      maxBuildUpDurationMs: 36000, // tetto massimo del build-up per evitare onde infinite
      breatherDurationMs: 3000,
      // Accelerazione progressiva dentro il build-up della singola onda
      intraWaveIntervalDeltaMs: -120,
      intraWaveApproachDeltaMs: -80,
      // Incremento base di velocità a ogni nuova onda
      waveIntervalStepMs: -80,
      waveApproachStepMs: -50,
      // Limiti minimi per restare sempre leggibile e giocabile su mobile
      minSpawnIntervalMs: 350,
      minApproachTimeMs: 380,
      // Parametri della fase di respiro tra un'onda e la successiva
      breatherIntervalMultiplier: 1.25,
      breatherApproachBonusMs: 60,
      disableDoublesInBreather: true,
      breatherSwipeMultiplier: 0.40,
      // Crescita graduale della densità di pattern speciali tra le onde
      waveDoubleChanceStep: 0.025,
      maxDoubleTapChance: 0.42,
      waveSwipeChanceStep: 0.025,
      maxSwipeChance: 0.34,
      waveBurstChanceStep: 0.02,
      maxBurstChance: 0.18,
      // Leggera compressione dello spacing dei burst nelle onde avanzate (mai illeggibile)
      waveBurstSpacingStepMs: -4,
      minBurstSpacingMs: 68,
    },
  },

  hardcore: {
    id: 'hardcore',
    game: 'classic',
    label: 'Hardcore',
    subtitle: 'Nessuna tregua',
    hasGameOver: true,
    health: {
      max: 100,
      start: 100,
      // Energia più severa: 3-4 errori ravvicinati portano al Game Over
      missDamage: 30,
      doubleMissDamage: 30,
      burstNodeMissDamage: 14,
      perfectHeal: 2.5,
      goodHeal: 0.75,
      doubleHealBonus: 1.2,
      swipeHealBonus: 1.15,
      burstNodeHealRatio: 0.35,
      burstCompleteHealBonus: 3.0,
      lowThreshold: 35,
    },
    combo: {
      missMode: 'reset',
      keepRatio: 0,
      minLoss: 0,
    },
    timing: {
      approachTimeMs: 520, // partenza più tesa rispetto ad Arcade (640 ms)
      spawnIntervalMs: 620, // cadenza iniziale sostenuta (760 ms in Arcade)
      initialDelayMs: 550,
      perfectWindowMs: 58,
      goodWindowMs: 155,
      missWindowMs: 205,
      doubleTapToleranceMs: 85,
    },
    patterns: {
      alternationChance: 0.74,
      doubleTapChance: 0.36,
      swipeChance: 0.28,
      minSinglesBetweenDoubles: 1,
      doublePostDelayMultiplier: 1.08,
    },
    // Toggle configurabili per meccanica: mettere a false per disattivarle con ri-normalizzazione automatica
    mechanics: {
      swipe: false,
      doubleTap: true,
      burstChain: false,
    },
    burst: {
      enabled: true,
      chance: 0.16,
      minNodes: 3,
      maxNodes: 5,
      spacingMs: 90,
      arcSpanRatio: 0.38,
      dragRadiusMultiplier: 1.85,
      dragEarlyWindowMs: 195,
      // Cap massimo al danno HP cumulativo dai miss della stessa catena
      maxDamagePerChainArcade: 36,
      disableInBreather: false,
      minPatternsBetweenBursts: 2,
      maxPatternsBetweenBursts: 6,
      postChainDelayMultiplier: 1.1,
    },
    // Nessun riposo: waves disattivate, escalation continua pura in funzione di gameTimeMs
    waves: null,
    scaling: {
      enabled: true,
      // Tempo di run (ms) per raggiungere il 100% della rampa: u = clamp(gameTimeMs / rampDurationMs, 0, 1)
      rampDurationMs: 75000,
      // Esponente curva (p = u^curveExponent * capScale): < 1 rende l'accelerazione subito percepibile
      curveExponent: 0.80,  
      // Moltiplicatore tetto di intensità (0..1): consente tuning globale del cap senza riscrivere ogni target
      capScale: 1.0,
      // Valori target al cap (p = 1) e floor assoluti di sicurezza/leggibilità su mobile
      capSpawnIntervalMs: 290,
      minSpawnIntervalMs: 280,
      capApproachTimeMs: 330,
      minApproachTimeMs: 320,
      // Crescita continua delle meccaniche speciali fino al cap (solo se attive in mechanics)
      maxDoubleTapChance: 0.48,
      maxSwipeChance: 0.38,
      maxBurstChance: 0.22,
      minBurstSpacingMs: 62,
    },
  },

  linkFlow: {
    id: 'linkFlow',
    game: 'link-clear',
    label: 'Flow',
    subtitle: 'Mosse a ricarica · 8 direzioni',
    hasGameOver: true,
    // LinkClear non è basato sui riflessi a tempo: il Resume riparte subito senza countdown 3-2-1
    resumeCountdown: false,
    health: null,
    waves: null,
  },

  linkClear: {
    id: 'linkClear',
    game: 'link-clear',
    label: 'Clear',
    subtitle: 'Svuota la griglia · Nessun refill',
    hasGameOver: true,
    resumeCountdown: false,
    health: null,
    waves: null,
  },
};

export const CONFIG = {
  // Alias comodo verso i preset di modalità (i moduli importano direttamente MODES)
  modes: MODES,

  storage: {
    key: 'thumbpulse.state.v1', // chiave unica letta/scritta solo da src/storage.js
    legacyMutedKey: 'thumbpulse.muted', // vecchia chiave migrata in lettura se presente
    defaultMode: 'zen',
  },

  render: {
    // Limite superiore al DPR a 60Hz; su display ad alto refresh (>75Hz) usa highRefreshMaxDpr per ridurre fillrate e calore
    maxDpr: 2,
    highRefreshMaxDpr: 1.65,
    // Valore iniziale del toggle "Limita a 60 Hz" nelle Impostazioni (persistito in storage.js)
    limit60HzDefault: false,
    // Guida tratteggiata della comfort zone in Classic: disattivata di default per non sovrapporsi ai puntini di sfondo
    showComfortZoneGuide: false,
    // Matrice di micro-puntini discreti sullo sfondo statico del canvas (pre-cachata al resize, zero costo per-frame)
    backgroundDots: {
      enabled: true, // toggle rapido: false per disattivare i puntini sullo sfondo in partita
      spacingPx: 24, // passo della griglia in CSS px
      radiusPx: 1.1, // raggio del singolo puntino in CSS px
      maxAlpha: 0.105, // opacità massima nella fascia centrale
      edgeAlpha: 0.04, // opacità minima verso i bordi/angoli (0 per dissolvenza completa ai margini)
      fadeInnerRatio: 0.25, // raggio interno (0..1 rispetto alla diagonale) a opacità piena
      fadeOuterRatio: 1.15, // raggio esterno (oltre 1 copre in modo morbido anche i 4 angoli)
    },
    hudTopOffsetPx: 18, // margine verticale HUD sotto safe-area-inset-top (CSS px)
    hudHorizontalPaddingPx: 20, // margine laterale di Score e Combo (CSS px)
    // Barra centrale HUD (HP Arcade/Hardcore, carica Flow, progresso Clear) sotto Score/Combo e #pause-btn
    healthBarOffsetY: 52,
    healthBarWidthRatio: 0.6,
    healthBarMaxWidthPx: 252,
    healthBarHeightPx: 11,
    healthEasePerSecond: 10, // velocità di interpolazione fluida della barra energia
  },

  loop: {
    // Clamp massimo per dt (secondi): l'eventuale scarto soppresso viene sommato a clockOffsetMs
    maxDtSeconds: 0.05,
    // Soglia minima tra due frame renderizzati quando l'utente abilita il cap 60 Hz (ms):
    // su 120Hz (8.33ms) salta esattamente 1 frame -> 60.0 fps; su 60Hz (16.67ms) non salta mai frame
    cap60HzMinIntervalMs: 13.5,
    // Cadenza idle-ambient (ms) per micro-pulsazioni nodi speciali/armati in LinkClear (~14 fps)
    ambientIdleIntervalMs: 72,
    // Cadenza di mantenimento (ms) quando il dito è fermo a pensare durante un drag LinkClear (~35 fps)
    dragHoldIntervalMs: 28,
    // Micro-countdown al Resume (ms). Impostare a 0 per ripartire istantaneamente.
    resumeCountdownMs: 900,
    resumeCountdownSteps: 3,
    // Mette automaticamente in pausa se l'app/tab va in background durante playing o countdown
    autoPauseOnBackground: true,
  },

  // Comfort zone ergonomica per i due pollici in portrait (coordinate normalizzate 0..1)
  comfortZone: {
    top: 0.34, // 34% dall'alto
    bottom: 0.80, // 80% dall'alto
    marginX: 0.14, // 14% di margine sinistro e destro (anche limite esterno del pulse milestone)
    centerGapX: 0.18, // fascia centrale libera per separare pollice SX e pollice DX
    minDistanceFromPrevNormalized: 0.14, // evita spawn sovrapposti al target precedente sullo stesso lato
    doubleTapMaxVerticalDelta: 0.18, // massima differenza verticale tra i due nodi di un double-tap
  },

  target: {
    // Raggio proporzionale alla larghezza viewport, con limiti in CSS px
    radiusRatio: 0.095,
    minRadiusPx: 32,
    maxRadiusPx: 46,
    // Tolleranza spaziale extra attorno al cerchio (CSS px) per compensare l'impronta del pollice
    hitSlopPx: 14,
    // Scala iniziale dell'anello di approccio rispetto al raggio del target
    approachStartScale: 2.35,
    approachRingLineWidth: 2,
    targetBorderWidth: 2.75,
    doubleLinkLineWidth: 3,
    // Stile visivo tarato dal Target Lab (unica fonte di verità in config.js)
    style: {
      fillStyle: 'radial-rim', // 'flat' | 'radial-center' | 'radial-rim' | 'soft-glass'
      fillAlpha: 0.26,
      innerRing: false,
      innerRingRatio: 0.76,
      innerRingAlpha: 0.36,
      glowBlurPx: 20,
      glowAlpha: 0.5,
      specularAlpha: 0,
      approachStyle: 'soft-glow', // 'solid' | 'fading' | 'soft-glow' | 'segmented'
      approachAlpha: 0.66,
      coreStyle: 'dot', // 'dot' | 'ring' | 'double-dot' | 'hollow'
      coreSizePx: 2.5,
      cardinalTicks: false,
      swipeStyle: 'minimal-chevron', // 'classic' | 'minimal-chevron' | 'detached-arc'
      linkStyle: 'gradient', // 'solid' | 'gradient' | 'dashed'
    },
  },

  // Fallback per il renderer se un target fosse privo di approachTimeMs proprio.
  // Tutti i timing di partita vivono in MODES[modeId].timing.
  timing: {
    approachTimeMs: 650,
  },

  // Parametro trasversale ai pattern (tutte le probabilità/delay per modalità vivono in MODES[modeId].patterns)
  patterns: {
    maxConsecutiveSameSide: 3, // tetto massimo di target singoli consecutivi sullo stesso pollice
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

  // Parametri condivisi e fallback per le catene burst-arc (i preset per modalità vivono in MODES[modeId].burst)
  burst: {
    enabled: true,
    chance: 0.15,
    minNodes: 3,
    maxNodes: 5,
    spacingMs: 85, // intervallo di base tra nodi consecutivi (ms)
    arcSpanRatio: 0.52, // frazione della comfort zone coperta dall'arco
    arcCurveBendRatio: 0.28, // curvatura ergonomica verso l'arco naturale del pollice (0 = retta)
    minNodeSpacingNormalized: 0.075, // distanza normalizzata minima garantita tra nodi adiacenti
    dragRadiusMultiplier: 1.65, // moltiplicatore raggio di hit durante pointermove
    dragEarlyWindowMs: 215, // margine anticipato (ms) per colpire nodi in drag continuo
    maxDamagePerChainArcade: 28,
    disableInBreather: true,
    minPatternsBetweenBursts: 3,
    maxPatternsBetweenBursts: 8,
    postChainDelayMultiplier: 1.18,
    // Resa visiva nodi e arco di collegamento (tarata dal Target Lab)
    nodeRadiusScale: 0.86, // fallback / scala base coda
    tailShape: 'concave', // 'circle' | 'concave' | 'teardrop' | 'chevron-disc'
    shapeScope: 'tail-only', // 'tail-only' (solo dal 2° nodo) | 'all'
    concaveDepth: 0.44, // profondità della rientranza concava sul retro del nodo (0..0.8)
    concaveSmooth: false, // false = punte nette sulla rientranza, true = raccordo morbido
    headStyle: 'launch-arrow', // 'launch-arrow' | 'ring-pulse' | 'beacon' | 'numbered'
    trackStyle: 'animated-flow', // 'animated-flow' | 'tapered' | 'dashed-flow' | 'ribbon'
    headScale: 1.11, // scala del nodo Start (1°) rispetto al raggio target
    tailScale: 0.86, // scala iniziale dei nodi in coda
    taper: 0.20, // decrescita progressiva dei nodi lungo la coda
    arcTrackLineWidth: 7.5,
    arcCoreLineWidth: 2.4,
    flowSpeed: 1.3, // velocità dell'impulso luminoso che scorre lungo l'arco
    chevrons: true, // micro-chevron direzionali lungo i segmenti dell'arco
    activeHaloScale: 1.2,
    queuedNodeAlpha: 0.71,
    // Durate effetti specifici della catena
    linkTrailDurationMs: 240,
    completePulseDurationMs: 360,
  },

  scoring: {
    perfectPoints: 100,
    goodPoints: 50,
    // Moltiplicatore extra quando entrambi i nodi di un double-tap vengono chiusi in sincronia
    doubleTapBonusMultiplier: 1.5,
    // Moltiplicatore extra per uno swipe direzionale chiuso correttamente
    swipeBonusMultiplier: 1.25,
    // Frazione punteggio per singolo nodo burst + bonus al completamento senza miss
    burstNodePointsRatio: 0.55,
    burstChainCompleteBonusPerNode: 45,
  },

  // Durate e spostamenti base usati dagli effetti non specializzati per grado (linkFlash, arm, miss, damage)
  effects: {
    hitPulseDurationMs: 280, // usato da linkFlash, arm (*0.7) e come fallback flash (*0.75)
    missFadeDurationMs: 320, // durata anello rosso su miss
    judgmentDurationMs: 420, // durata label MISS (le label PERFECT/GOOD usano juice.floatingText.durationMs)
    judgmentRisePx: 26, // salita label MISS in CSS px
    damageFlashDurationMs: 260, // durata micro-vignetta rossa su danno Arcade
  },

  // Juice visivo: tutto disattivabile/regolabile da qui
  juice: {
    // Pop elastico del cerchio colpito: oscillazione smorzata sin * exp(-damping * t)
    pop: {
      enabled: true,
      amplitude: 0.35,
      durationMs: 260,
      cycles: 1.25,
      damping: 3,
    },
    // Anello d'onda base (fallback se juice.feedback[grade] non specifica override)
    wave: {
      expandScale: 1.1,
      durationMs: 340,
    },
    // Particelle leggere: burst radiale su tap/double, cono lungo il flick sugli swipe
    particles: {
      enabled: true,
      count: 7, // conteggio base di fallback (override per grado in juice.feedback[grade].particleCount)
      durationMs: 420,
      distanceMinPx: 26,
      distanceMaxPx: 62,
      sizeMinPx: 2,
      sizeMaxPx: 3.8,
      swipeConeDeg: 50, // apertura del cono centrato sulla direzione reale del flick
    },
    // Testo floating minimale PERFECT / GOOD (~250 ms) e MISS vicino al colpo
    floatingText: {
      enabled: true,
      showMiss: true,
      fontSizePx: 12, // usato per MISS e come fallback per PERFECT/GOOD
      perfectFontSizePx: 13,
      goodFontSizePx: 11,
      durationMs: 250,
      risePx: 20,
      perfectPopScale: 1.14,
      goodAlpha: 0.78,
    },
    // Micro-flash cromatico pulito sul cerchio colpito (alpha usato come fallback di juice.feedback[grade].flashAlpha)
    colorFlash: {
      enabled: true,
      alpha: 0.45,
    },
    // Differenziazione visiva netta tra Perfect (secco, doppio anello, vivo) e Good (morbido)
    feedback: {
      perfect: {
        ringExpandScale: 1.28,
        ringDurationMs: 330,
        ringLineWidth: 4.8,
        doubleRing: true,
        secondaryRingDelayMs: 42,
        secondaryRingExpandScale: 0.92,
        flashAlpha: 0.62,
        flashDurationMs: 185,
        // Piccolo burst cromatico a micro-raggi attorno al punto d'impatto
        burstEnabled: true,
        burstSpokes: 6,
        burstLengthRatio: 0.72,
        burstDurationMs: 205,
        particleCount: 9,
        particleDistanceMul: 1.16,
        particleSizeMul: 1.15,
      },
      good: {
        ringExpandScale: 0.88,
        ringDurationMs: 285,
        ringLineWidth: 3.0,
        doubleRing: false,
        flashAlpha: 0.26,
        flashDurationMs: 165,
        burstEnabled: false,
        particleCount: 5,
        particleDistanceMul: 0.76,
        particleSizeMul: 0.85,
      },
    },
    // Micro-hitstop esclusivamente visivo sulla progressione degli anelli / frame d'impatto.
    // Non congela mai input.js né il clock virtuale del game loop.
    hitstop: {
      enabled: true,
      doubleMs: 26, // attivo sui double-tap confermati
      perfectMs: 0, // 0 di default per non rendere i Perfect singoli troppo permissivi
      timeScale: 0, // 0 = freeze visivo puro, es. 0.15 = rallentamento leggero
      recoverMs: 36, // breve riallineamento fluido degli anelli al termine dell'hitstop
      freezeImpactEffects: true,
      // Moltiplicatore per modalità: 0 ms in Zen, 1.0 in Arcade, 1.25 in Hardcore (solo double/burstComplete)
      modeScale: {
        zen: 0,
        arcade: 1,
        hardcore: 1.25,
      },
    },
    // Scia direzionale fluida lungo il vettore reale dello swipe confermato
    swipeTrail: {
      enabled: true,
      durationMs: 145, // dissolvenza rapida (120–160 ms)
      segments: 4, // segmenti interpolati lungo il vettore del flick (3–5)
      minLengthRatio: 1.45,
      maxLengthRatio: 2.75,
      headWidthPx: 7.5,
      tailWidthPx: 1.5,
      perfectWidthBoost: 1.18,
      perfectCoreHighlight: true,
    },
    // Milestone discrete di combo: pulse sui bordi esterni (mai sulla comfort zone) + bump HUD
    milestones: {
      enabled: true,
      thresholds: [25, 50, 100, 150],
      borderPulseDurationMs: 420,
      borderPulseMaxAlpha: 0.55, 
      comboBumpScale: 0.24, 
      comboBumpDurationMs: 320,
      // Intensità visiva differenziata: morbida in Zen, piena in Arcade, leggermente più tesa in Hardcore
      modeIntensity: {
        zen: 0.45,
        arcade: 1.0,
        hardcore: 1.2,
      },
    },
    // Alone sottile ai bordi quando la combo supera la soglia
    comboGlow: {
      enabled: true,
      threshold: 15, // combo da cui inizia il glow
      fullAtCombo: 40, // combo a cui il glow raggiunge l'intensità massima
      maxAlpha: 0.14, // opacità massima dell'alone (mantienila bassa)
      pulseBoost: 0.1, // extra di opacità a ogni colpo andato a segno
      pulseDurationMs: 260,
      easePerSecond: 4, // velocità con cui il glow sale/scende
      innerRadiusRatio: 0.5, // raggio interno (rispetto al lato corto) dove l'alone è trasparente
      // Override opzionali per modalità (l'innerRadiusRatio protegge sempre la comfort zone)
      modeProfile: {
        hardcore: {
          threshold: 10,
          fullAtCombo: 32,
          maxAlpha: 0.19,
          pulseBoost: 0.13,
          easePerSecond: 5.5,
        },
      },
    },
    // Screen shake leggero, solo su double-tap, swipe e chiusura burst completa
    shake: {
      enabled: true,
      onDouble: true,
      onSwipe: true,
      onBurstComplete: true,
      intensityPx: 10,
      durationMs: 150,
      frequencyHz: 28,
      modeScale: {
        zen: 1.0,
        arcade: 1.0,
        hardcore: 1.18,
      },
    },
  },

  audio: {
    enabled: true, // false = nessun AudioContext creato
    masterVolume: 0.85, // 0..1
    startMuted: false, // stato iniziale se l'utente non ha ancora scelto

    // Preset click "cremoso" tarato dal Sound Lab (corpo thock + micro-transiente filtrato)
    click: {
      wave: 'sine',
      bodyStartHz: 405,
      bodyEndHz: 135,
      bodyDecayMs: 38,
      bodyGain: 0.78,
      clickFilterHz: 1075,
      clickQ: 3.2,
      clickDecayMs: 8,
      clickGain: 0.32,
      warmthLowpassHz: 1850,
      pitchJitterPct: 4,
    },

    // Moltiplicatori di guadagno per tipo di azione (0 disattiva il singolo layer, es. whoosh)
    volumes: {
      tapPerfect: 1.0,
      tapGood: 0.80,
      double: 0.92,
      swipe: 0.95,
      burstNode: 0.92,
      burstChime: 0.28,
      whoosh: 0,
      arm: 0.35,
      miss: 0.22,
      countdown: 0.36,
      gameOver: 0.3,
    },

    // Soglie fisse di combo: aggiungono layer progressivi senza snaturare il click
    tiers: {
      thresholds: [10, 25, 45], // [Tier 1, Tier 2, Tier 3]
      // Suono discreto di conferma al superamento della soglia (1 sola volta per serie)
      announceTierUp: [false, false, true],
      cueVolume: 0.42,
      // Tier 1: lieve sub-thump caldo sui colpi perfect (un'ottava sotto il corpo, dry)
      tier1SubGain: 0.28,
      tier1SubDecayMs: 55,
      // Tier 2: apertura del filtro calore + bus delay/eco persistente corto e morbido
      tier2LowpassBoostHz: 650,
      tier2DelayMs: 155,
      tier2DelayFeedback: 0.18,
      tier2DelayLowpassHz: 1500,
      tier2DelayWet: 0.14,
      // Tier 3: leggero micro-shimmer percussivo su double-tap e swipe
      tier3ShimmerDelayMs: 12,
      tier3ShimmerPitchMul: 1.04,
      tier3ShimmerGain: 0.28,
    },

    // Whoosh dello swipe: rumore filtrato morbido coerente col click cremoso
    whoosh: {
      startHz: 420,
      endHz: 1500,
      q: 0.9,
      durationMs: 130,
    },

    // Miss: tono basso e smorzato molto discreto (dry)
    miss: {
      startHz: 130,
      endHz: 85,
      decayMs: 200,
      lowpassHz: 500,
    },

    // Burst-arc: thock cremoso leggermente ascendente + marimba morbida in registro caldo (G3–G4)
    burst: {
      // Pentatonica maggiore calda e bassa (Sol3, La3, Si3, Re4, Mi4, Sol4): zero note stridule
      pentatonicHz: [196.0, 220.0, 246.94, 293.66, 329.63, 392.0],
      minStepSeparationSec: 0.036, // mantiene ogni colpo distinto e pastoso anche negli sweep velocissimi
      clickPitchStart: 0.88, // parte leggermente più profondo del tap base e sale in modo naturale
      clickPitchStep: 0.045,
      toneGain: 0.22, // layer tonale caldo a supporto del thock (non copre mai il click cremoso)
      toneAttackMs: 7,
      toneDecayMs: 105, // decay asciutto stile legno/marimba così le raffiche restano pulite
      toneAttackBendRatio: 1.07, // micro-glissando discendente all'attacco (elimina l'effetto "beep")
      toneAttackBendMs: 18,
      toneLowpassHz: 920,
      delaySend: 0.18,
      // Bloom di chiusura catena: sub-thump tattile + quinta calda (Re4 -> Sol4) molto filtrata
      subBloomHz: 122,
      subBloomEndHz: 86,
      subBloomDecayMs: 170,
      subBloomGain: 0.22,
      chimeStepMs: 36,
      chimeAttackMs: 12,
      chimeDecayMs: 240,
      chimeLowpassHz: 1020,
      zenChimeLowpassHz: 780,
      modeChimeScale: {
        zen: 0.72,
        arcade: 1.0,
        hardcore: 1.05,
      },
    },

    // "Creamy Bloom" su scala pentatonica calda (C4–C5): sub-bloom profondo + 2 note sine morbide
    milestone: {
      enabled: true,
      // Pentatonica maggiore calda un'ottava sotto (Do4, Re4, Mi4, Sol4, La4, Do5)
      pentatonicHz: [261.63, 293.66, 329.63, 392.0, 440.0, 523.25],
      noteStepMs: 58,
      noteAttackMs: 14,
      noteDecayMs: 340,
      lowpassHz: 1150,
      zenLowpassHz: 880,
      volume: 0.34,
      // Morbido sub-bloom tattile sotto le note (dry, coerente col thock del click)
      subBloomHz: 118,
      subBloomEndHz: 88,
      subBloomDecayMs: 260,
      subBloomGain: 0.24,
      modeVolumeScale: {
        zen: 0.62,
        arcade: 1.0,
        hardcore: 1.08,
      },
      delaySend: 0.28,
    },
  },

  // Feedback aptico tramite navigator.vibrate (protetto da feature-check; assente su iOS Safari).
  // Durate singole o pattern [vibra, pausa, vibra] in ms.
  haptics: {
    enabled: true,
    hitDurationMs: 6,
    doubleHitDurationMs: [5, 18, 5],
    swipeHitDurationMs: [5, 14, 5],
    burstNodeDurationMs: 4,
    burstCompleteDurationMs: [5, 14, 7],
    missDurationMs: 6,
    gameOverDurationMs: [18, 45, 28],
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

    // Palette dedicata burst-arc (teal/ciano brillante, distinta da SX/DX/double/swipe)
    burstHead: '#99f6e4',
    burstTail: '#2dd4bf',
    burstFill: 'rgba(45, 212, 191, 0.20)',
    burstStroke: '#2dd4bf',
    burstActiveFill: 'rgba(94, 234, 212, 0.36)',
    burstActiveStroke: '#99f6e4',
    burstTrack: 'rgba(45, 212, 191, 0.24)',
    burstTrackCore: 'rgba(153, 246, 228, 0.48)',
    burstLinkFlash: '#5eead4',
    burstCompleteGlow: '#fef08a',

    approachRing: 'rgba(248, 250, 252, 0.82)',

    perfectFeedback: '#34d399',
    perfectFlash: '#fef3c7',
    perfectRingSecondary: '#fde68a',
    goodFeedback: '#38bdf8',
    goodFlash: '#7dd3fc',
    missFeedback: '#fb7185',
    swipeTrailCore: '#fff7ed',

    hudPrimary: '#f8fafc',
    hudSecondary: 'rgba(248, 250, 252, 0.62)',
    hudComboAccent: '#facc15',

    // Barra centrale HUD (energia Arcade/Hardcore, carica Flow, progresso Clear) e badge modalità
    healthHigh: '#34d399',
    healthMid: '#facc15',
    healthLow: '#fb7185',
    healthTrack: 'rgba(13, 18, 31, 0.9)',
    healthTrackBorder: 'rgba(248, 250, 252, 0.16)',
    damageFlashRgb: '251, 113, 133',
    waveAccent: 'rgba(248, 250, 252, 0.78)',
    breatherAccent: '#34d399',
    hardcoreAccent: '#fb7185',
    hardcoreMaxAccent: '#facc15',

    // Triplette RGB (senza alpha) usate da glow di combo e pulse perimetrale delle milestone
    comboGlowRgb: '250, 204, 21',
    comboGlowHardcoreRgb: '251, 113, 133',
    milestonePulseRgb: '250, 204, 21',
    milestonePulseZenRgb: '125, 211, 252',
    milestonePulseHardcoreRgb: '251, 113, 133',

    // Token UI condivisi (applicati come CSS custom properties da ui.js)
    uiSurface: '#121827',
    uiScrim: 'rgba(7, 10, 18, 0.74)',
    uiBorder: 'rgba(255, 255, 255, 0.1)',
    uiAccent: '#38bdf8',
    uiAccentSecondary: '#a78bfa',
    uiDanger: '#fb7185',
    uiSuccess: '#34d399',
    uiGold: '#facc15',
    uiLinkFlow: '#2dd4bf',
    pauseButtonBg: 'rgba(18, 24, 39, 0.9)',
    pauseButtonIcon: 'rgba(248, 250, 252, 0.78)',
  },
};
