/**
 * Unica fonte di verità per tutti i parametri di ThumbPulse:
 * modalità, rendering, comfort zone, dimensioni, timing, scoring, audio, vibrazione e persistenza.
 */

export const MODES = {
  zen: {
    id: 'zen',
    label: 'Zen',
    subtitle: 'Per paponi gay · Nessun game over',
    hasGameOver: false,
    health: null,
    combo: {
      // In Zen un miss riduce la combo dolcemente invece di azzerarla di colpo
      missMode: 'soft',
      keepRatio: 0.5,
      minLoss: 2,
    },
    timing: {
      approachTimeMs: 760,
      spawnIntervalMs: 880,
      initialDelayMs: 750,
      perfectWindowMs: 95,
      goodWindowMs: 240,
      missWindowMs: 290,
      doubleTapToleranceMs: 125,
    },
    patterns: {
      // Alta alternanza SX/DX per un flusso rilassato e naturale
      alternationChance: 0.94,
      doubleTapChance: 0.24,
      swipeChance: 0.18,
      minSinglesBetweenDoubles: 3,
      doublePostDelayMultiplier: 1.2,
    },
    waves: null,
  },

  arcade: {
    id: 'arcade',
    label: 'Arcade',
    subtitle: 'Swishhh · Difficoltà a onde',
    hasGameOver: true,
    health: {
      max: 100,
      start: 100,
      missDamage: 22,
      // Una coppia double-tap mancata infligge un solo danno leggermente più alto
      doubleMissDamage: 26,
      perfectHeal: 4,
      goodHeal: 1.5,
      doubleHealBonus: 1.25,
      swipeHealBonus: 1.15,
      lowThreshold: 30,
    },
    combo: {
      missMode: 'reset',
      keepRatio: 0,
      minLoss: 0,
    },
    timing: {
      approachTimeMs: 640,
      spawnIntervalMs: 760,
      initialDelayMs: 650,
      perfectWindowMs: 70,
      goodWindowMs: 185,
      missWindowMs: 235,
      doubleTapToleranceMs: 95,
    },
    patterns: {
      alternationChance: 0.8,
      doubleTapChance: 0.34,
      swipeChance: 0.26,
      minSinglesBetweenDoubles: 1,
      doublePostDelayMultiplier: 1.12,
    },
    // Progressione a onde: build-up costante seguito da un breve respiro prima dell'onda successiva
    waves: {
      enabled: true,
      buildUpDurationMs: 18000,
      breatherDurationMs: 3500,
      // Accelerazione progressiva dentro il build-up della singola onda
      intraWaveIntervalDeltaMs: -90,
      intraWaveApproachDeltaMs: -45,
      // Incremento base di velocità a ogni nuova onda
      waveIntervalStepMs: -45,
      waveApproachStepMs: -25,
      // Limiti minimi per restare sempre leggibile e giocabile su mobile
      minSpawnIntervalMs: 380,
      minApproachTimeMs: 400,
      // Parametri della fase di respiro tra un'onda e la successiva
      breatherIntervalMultiplier: 1.25, 
      breatherApproachBonusMs: 60,  
      disableDoublesInBreather: true ,
      breatherSwipeMultiplier: 0.40,
      // Crescita graduale della densità di pattern speciali tra le onde
      waveDoubleChanceStep: 0.025,
      maxDoubleTapChance: 0.42,
      waveSwipeChanceStep: 0.025,
      maxSwipeChance: 0.34,
    },
  },
};

export const CONFIG = {
  modes: MODES,

  storage: {
    key: 'thumbpulse.state.v1',
    legacyMutedKey: 'thumbpulse.muted',
    defaultMode: 'zen',
  },

  render: {
    // Limite superiore al DPR per mantenere 60 fps stabili su display ad altissima densità
    maxDpr: 2,
    showComfortZoneGuide: true,
    hudTopOffsetPx: 18,
    hudHorizontalPaddingPx: 20,
    // Barra energia Arcade e badge onda posizionati sotto Score/Combo, ben sopra la comfort zone
    healthBarOffsetY: 56,
    healthBarWidthRatio: 0.54,
    healthBarMaxWidthPx: 220,
    healthBarHeightPx: 7,
    healthEasePerSecond: 10,
  },

  loop: {
    // Clamp massimo per dt (secondi) per evitare salti dopo cambio tab o notifiche
    maxDtSeconds: 0.05,
    // Micro-countdown al Resume (ms). Impostare a 0 per ripartire istantaneamente.
    resumeCountdownMs: 900,
    resumeCountdownSteps: 3,
    // Mette automaticamente in pausa se l'app/tab va in background durante il gioco
    autoPauseOnBackground: true,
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

  // Valori di riferimento base (le partite attive leggono il preset da MODES[modeId])
  timing: {
    approachTimeMs: 650,
    spawnIntervalMs: 800,
    initialDelayMs: 650,
    perfectWindowMs: 75,
    goodWindowMs: 200,
    missWindowMs: 250,
    doubleTapToleranceMs: 100,
  },

  patterns: {
    alternationChance: 0.85,
    maxConsecutiveSameSide: 3,
    doubleTapChance: 0.3,
    swipeChance: 0.3,
    minSinglesBetweenDoubles: 1,
    doublePostDelayMultiplier: 1.15,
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
    damageFlashDurationMs: 260,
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
    perfectFlash: '#fef3c7',
    perfectRingSecondary: '#fde68a',
    goodFeedback: '#38bdf8',
    goodFlash: '#7dd3fc',
    missFeedback: '#fb7185',
    swipeTrailCore: '#fff7ed',

    hudPrimary: '#f8fafc',
    hudSecondary: 'rgba(248, 250, 252, 0.62)',
    hudComboAccent: '#facc15',

    // Barra energia e indicatore onda in Arcade
    healthHigh: '#34d399',
    healthMid: '#facc15',
    healthLow: '#fb7185',
    healthTrack: 'rgba(255, 255, 255, 0.11)',
    damageFlashRgb: '251, 113, 133',
    waveAccent: 'rgba(248, 250, 252, 0.65)',
    breatherAccent: '#34d399',

    // Triplette RGB (senza alpha) usate da glow di combo e pulse perimetrale delle milestone
    comboGlowRgb: '250, 204, 21',
    milestonePulseRgb: '250, 204, 21',
    milestonePulseZenRgb: '125, 211, 252',

    // Token UI condivisi (applicati come CSS custom properties da ui.js)
    uiSurface: 'rgba(15, 20, 34, 0.84)',
    uiScrim: 'rgba(8, 11, 19, 0.72)',
    uiBorder: 'rgba(255, 255, 255, 0.1)',
    uiAccent: '#38bdf8',
    uiAccentSecondary: '#a78bfa',
    uiDanger: '#fb7185',
    uiSuccess: '#34d399',
    uiGold: '#facc15',
    pauseButtonBg: 'rgba(255, 255, 255, 0.08)',
    pauseButtonIcon: 'rgba(248, 250, 252, 0.78)',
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
    // Anello d'onda che si espande e sfuma
    wave: {
      expandScale: 1.1,
      durationMs: 340,
    },
    // Particelle leggere: burst radiale su tap/double, cono lungo il flick sugli swipe
    particles: {
      enabled: true,
      count: 7, // consigliato 6-8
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
      fontSizePx: 12,
      perfectFontSizePx: 13,
      goodFontSizePx: 11,
      durationMs: 250,
      risePx: 20,
      perfectPopScale: 1.14,
      goodAlpha: 0.78,
    },
    // Micro-flash cromatico pulito sul cerchio colpito (alternativa/complemento al testo)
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
      // Moltiplicatore per modalità: 0 ms in Zen di default, 1.0 in Arcade
      modeScale: {
        zen: 0,
        arcade: 1,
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
      // Intensità visiva differenziata: più morbida e discreta in Zen rispetto ad Arcade
      modeIntensity: {
        zen: 0.45,
        arcade: 1.0,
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
    },
    // Screen shake leggero, solo su double-tap e/o swipe
    shake: {
      enabled: true,
      onDouble: true,
      onSwipe: true,
      intensityPx: 10,
      durationMs: 150,
      frequencyHz: 28,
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

    // Moltiplicatori di guadagno per tipo di azione
    volumes: {
      tapPerfect: 1.0,
      tapGood: 0.80,
      double: 0.92,
      swipe: 0.95,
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
      },
      delaySend: 0.28,
    },
  },

  haptics: {
    enabled: true,
    hitDurationMs: 6,
    doubleHitDurationMs: [5, 18, 5],
    swipeHitDurationMs: [5, 14, 5],
    missDurationMs: 6,
    gameOverDurationMs: [18, 45, 28],
  },
};
