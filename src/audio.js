import { CONFIG } from './config.js';

const SILENT_FLOOR = 0.0001; // gli exponentialRamp non accettano 0

/**
 * Audio sintetico con Web Audio API (zero file esterni).
 * Catena: voci -> masterGain (+ bus delay persistente) -> compressor -> destination.
 *
 * Progressione musicale:
 * Le note seguono un motivo ciclico in scala pentatonica di Do maggiore nel registro caldo
 * (senza salire linearmente di ottava). Con la combo si attivano 3 tier di layering:
 * - Tier 1: lieve sub-armonica un'ottava sotto sui colpi perfect.
 * - Tier 2: filtro più aperto + eco corto sul bus delay persistente.
 * - Tier 3: leggero shimmer/detune su double-tap e swipe + cue discreto al cambio soglia.
 */
export function createAudio() {
  const cfg = CONFIG.audio;

  let ctx = null;
  let master = null;
  let delayInput = null;
  let delayNode = null;
  let delayFeedback = null;
  let delayFilter = null;
  let delayWet = null;
  let noiseBuffer = null;
  let primed = false;
  let userMuted = loadMuted();
  let currentTier = 0;

  // ---------- persistenza mute ----------

  function loadMuted() {
    try {
      const stored = window.localStorage.getItem(cfg.storageKey);
      if (stored === '1') return true;
      if (stored === '0') return false;
    } catch (_err) {
      // localStorage può essere bloccato (modalità privata): si usa il default
    }
    return Boolean(cfg.startMuted);
  }

  function saveMuted() {
    try {
      window.localStorage.setItem(cfg.storageKey, userMuted ? '1' : '0');
    } catch (_err) {
      // ignorato volutamente
    }
  }

  // ---------- contesto, bus delay persistente e sblocco ----------

  function ensureContext() {
    if (!cfg.enabled) return null;
    if (ctx) return ctx;

    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;

    ctx = new AudioContextClass();

    master = ctx.createGain();
    master.gain.value = cfg.masterVolume;

    // Compressore dolce: protegge da picchi quando più voci si sovrappongono
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 24;
    compressor.ratio.value = 6;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.2;

    master.connect(compressor);
    compressor.connect(ctx.destination);

    // Bus delay persistente (Tier 2+): creato una sola volta per evitare allocazioni per colpo
    const tCfg = cfg.tiers;
    delayInput = ctx.createGain();
    delayNode = ctx.createDelay(1.0);
    delayNode.delayTime.value = tCfg.tier2DelayMs / 1000;

    // Lowpass nel loop di feedback: rende l'eco caldo e impedisce che i colpi veloci si impastino
    delayFilter = ctx.createBiquadFilter();
    delayFilter.type = 'lowpass';
    delayFilter.frequency.value = tCfg.tier2DelayLowpassHz;

    delayFeedback = ctx.createGain();
    delayFeedback.gain.value = tCfg.tier2DelayFeedback;

    delayWet = ctx.createGain();
    delayWet.gain.value = 0; // si apre dolcemente solo da Tier 2 in poi

    delayInput.connect(delayNode);
    delayNode.connect(delayFilter);
    delayFilter.connect(delayWet);
    delayWet.connect(master);
    delayFilter.connect(delayFeedback);
    delayFeedback.connect(delayNode);

    // 0.5 s di rumore bianco riutilizzato da tutti i whoosh
    const length = Math.floor(ctx.sampleRate * 0.5);
    noiseBuffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }

    return ctx;
  }

  /**
   * Va chiamata dentro un gesto utente (pointerdown). Crea il contesto, lo riprende se sospeso
   * (anche dopo interruzioni iOS) ed esegue un buffer silenzioso per sbloccare Safari.
   */
  function unlock() {
    const c = ensureContext();
    if (!c) return;

    if (c.state !== 'running') {
      c.resume().catch(() => {
        // Alcuni browser richiedono un altro gesto utente: al prossimo pointerdown si riprova
      });
    }

    if (!primed) {
      const buffer = c.createBuffer(1, 1, 22050);
      const src = c.createBufferSource();
      src.buffer = buffer;
      src.connect(c.destination);
      src.start(0);
      primed = true;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
  });

  function canPlay() {
    return cfg.enabled && !userMuted && ctx !== null && ctx.state === 'running';
  }

  // ---------- intonazione e tier ----------

  function clampFrequency(freq) {
    let f = freq;
    while (f > cfg.maxFrequencyHz) {
      f /= 2;
    }
    return f;
  }

  /**
   * Restituisce la frequenza seguendo il motivo ciclico melodyPattern sulla scala pentatonica,
   * restando nel registro caldo sotto maxFrequencyHz.
   */
  function noteFrequency(comboIndex, extraSemitones = 0) {
    const scale = cfg.scaleSemitones;
    const pattern = cfg.melodyPattern;
    const idx = Math.max(0, comboIndex);
    const rawDegree = pattern[idx % pattern.length];
    const degree = ((rawDegree % scale.length) + scale.length) % scale.length;
    const semitones = scale[degree] + extraSemitones;

    return clampFrequency(cfg.rootHz * 2 ** (semitones / 12));
  }

  function getTierForCombo(combo) {
    const thresholds = cfg.tiers.thresholds;
    let tier = 0;
    for (let i = 0; i < thresholds.length; i += 1) {
      if (combo >= thresholds[i]) {
        tier = i + 1;
      }
    }
    return tier;
  }

  function syncDelayBus(tier, now) {
    if (!delayWet || !delayNode || !delayFeedback || !delayFilter) {
      return;
    }
    const tCfg = cfg.tiers;
    delayNode.delayTime.setTargetAtTime(tCfg.tier2DelayMs / 1000, now, 0.02);
    delayFeedback.gain.setTargetAtTime(tCfg.tier2DelayFeedback, now, 0.02);
    delayFilter.frequency.setTargetAtTime(tCfg.tier2DelayLowpassHz, now, 0.02);

    const targetWet = tier >= 2 ? tCfg.tier2DelayWet : 0;
    delayWet.gain.setTargetAtTime(targetWet, now, 0.03);
  }

  // ---------- primitive di sintesi ----------

  /** Oscillatore con inviluppo attack/decay esponenziale, detune, lowpass e send delay opzionali. */
  function voice({
    type,
    freq,
    freqEnd = null,
    detuneCents = 0,
    start,
    peak,
    attack,
    decay,
    lowpassHz = null,
    sendToDelay = true,
  }) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(clampFrequency(freq), start);
    if (detuneCents !== 0) {
      osc.detune.setValueAtTime(detuneCents, start);
    }
    if (freqEnd !== null) {
      osc.frequency.exponentialRampToValueAtTime(clampFrequency(freqEnd), start + attack + decay);
    }

    gain.gain.setValueAtTime(SILENT_FLOOR, start);
    gain.gain.exponentialRampToValueAtTime(Math.max(peak, SILENT_FLOOR), start + attack);
    gain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, start + attack + decay);

    let tail = osc;
    if (lowpassHz !== null) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = lowpassHz;
      osc.connect(filter);
      tail = filter;
    }
    tail.connect(gain);
    gain.connect(master);

    if (sendToDelay && delayInput) {
      gain.connect(delayInput);
    }

    osc.start(start);
    osc.stop(start + attack + decay + 0.05);
  }

  /** Pop morbido: sinusoide con rapida caduta di pitch (dry, fuori dal delay). */
  function pop(start, peak) {
    voice({
      type: 'sine',
      freq: 280,
      freqEnd: 90,
      start,
      peak: peak * 0.8,
      attack: 0.003,
      decay: 0.08,
      sendToDelay: false,
    });
  }

  /** Whoosh: rumore bianco filtrato passa-banda con sweep esponenziale verso l'alto. */
  function whoosh(start, peak) {
    const w = cfg.whoosh;
    const duration = w.durationMs / 1000;

    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = w.q;
    filter.frequency.setValueAtTime(w.startHz, start);
    filter.frequency.exponentialRampToValueAtTime(w.endHz, start + duration);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(SILENT_FLOOR, start);
    gain.gain.exponentialRampToValueAtTime(Math.max(peak, SILENT_FLOOR), start + duration * 0.3);
    gain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, start + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);

    src.start(start);
    src.stop(start + duration + 0.05);
  }

  /** Breve bicordo discreto emesso una sola volta quando la combo supera una soglia abilitata. */
  function playTierUpCue(start, tier) {
    const cueVol = cfg.tiers.cueVolume;
    const rootSemitones = tier === 1 ? 0 : tier === 2 ? 4 : 7;
    const f1 = clampFrequency(cfg.rootHz * 2 ** (rootSemitones / 12));
    const f2 = clampFrequency(f1 * 2 ** (7 / 12)); // quinta giusta

    voice({
      type: 'sine',
      freq: f1,
      start: start + 0.015,
      peak: cueVol * 0.7,
      attack: 0.008,
      decay: 0.22,
      lowpassHz: 2200,
      sendToDelay: true,
    });
    voice({
      type: 'sine',
      freq: f2,
      start: start + 0.07,
      peak: cueVol,
      attack: 0.008,
      decay: 0.28,
      lowpassHz: 2400,
      sendToDelay: true,
    });
  }

  // ---------- API pubblica ----------

  /**
   * @param {{kind: 'tap'|'double'|'swipe', grade: 'perfect'|'good', combo: number}} hit
   * combo è il valore già incrementato dal colpo, quindi l'indice melodia è combo - 1.
   */
  function playHit({ kind, grade, combo }) {
    if (!canPlay()) return;

    const tCfg = cfg.tiers;
    const start = ctx.currentTime + 0.005;
    master.gain.value = cfg.masterVolume;

    // Se la combo è ripartita da 1, riallinea lo stato tier
    if (combo <= 1) {
      currentTier = 0;
    }

    const tier = getTierForCombo(combo);
    if (tier > currentTier) {
      if (tCfg.announceTierUp[tier - 1]) {
        playTierUpCue(start, tier);
      }
      currentTier = tier;
    }
    syncDelayBus(tier, start);

    const freq = noteFrequency(combo - 1);
    const perfect = grade === 'perfect';
    const v = cfg.volumes;
    const d = cfg.decayMs;
    const lowpassBoost = tier >= 2 ? tCfg.tier2LowpassBoostHz : 0;

    if (kind === 'double') {
      // Nota + quinta (+7 semitoni) + corpo sub-ottava
      const fifth = clampFrequency(freq * 2 ** (7 / 12));
      const decay = d.double / 1000;
      const lp = 2800 + lowpassBoost;

      voice({ type: 'triangle', freq, start, peak: v.double * 0.58, attack: 0.005, decay, lowpassHz: lp });
      voice({ type: 'triangle', freq: fifth, start, peak: v.double * 0.42, attack: 0.005, decay, lowpassHz: lp });

      // Corpo sub-ottava (ulteriormente rinforzato in modo morbido da Tier 1 sui perfect)
      const subPeak = v.double * (0.44 + (tier >= 1 && perfect ? tCfg.tier1SubGain * 0.45 : 0));
      voice({ type: 'sine', freq: freq / 2, start, peak: subPeak, attack: 0.008, decay: decay * 1.1, sendToDelay: false });

      // Tier 3: leggero shimmer/detune caldo in cents (senza salire su frequenze acute)
      if (tier >= 3) {
        voice({
          type: 'triangle',
          freq,
          detuneCents: tCfg.tier3DetuneCents,
          start,
          peak: v.double * tCfg.tier3ShimmerGain,
          attack: 0.008,
          decay: decay * 0.95,
          lowpassHz: lp,
        });
        voice({
          type: 'triangle',
          freq: fifth,
          detuneCents: -tCfg.tier3DetuneCents,
          start,
          peak: v.double * tCfg.tier3ShimmerGain * 0.75,
          attack: 0.008,
          decay: decay * 0.9,
          lowpassHz: lp,
        });
      }
      return;
    }

    if (kind === 'swipe') {
      // Whoosh + nota più brillante (sempre sotto maxFrequencyHz)
      const decay = d.swipe / 1000;
      const lp = 3600 + lowpassBoost;

      whoosh(start, v.swipe * 0.55);
      voice({ type: 'triangle', freq, start, peak: v.swipe * 0.68, attack: 0.004, decay, lowpassHz: lp });
      voice({
        type: 'sine',
        freq: clampFrequency(freq * 2),
        start,
        peak: v.swipe * 0.16,
        attack: 0.004,
        decay: decay * 0.65,
      });

      // Tier 1: lieve sub-armonica un'ottava sotto sui colpi perfect
      if (tier >= 1 && perfect) {
        voice({
          type: 'sine',
          freq: freq / 2,
          start,
          peak: v.swipe * tCfg.tier1SubGain,
          attack: 0.006,
          decay: decay * 0.9,
          sendToDelay: false,
        });
      }

      // Tier 3: leggero shimmer/detune caldo sullo swipe
      if (tier >= 3) {
        voice({
          type: 'triangle',
          freq,
          detuneCents: tCfg.tier3DetuneCents,
          start,
          peak: v.swipe * tCfg.tier3ShimmerGain,
          attack: 0.006,
          decay: decay * 0.9,
          lowpassHz: lp,
        });
      }
      return;
    }

    // Tap: pop morbido + nota pentatonica dal motivo ciclico
    const decay = d.tap / 1000;
    const lp = 2600 + lowpassBoost;

    pop(start, v.tap);
    voice({ type: 'triangle', freq, start, peak: v.tap * 0.7, attack: 0.004, decay, lowpassHz: lp });

    // Tier 1: lieve sub-armonica un'ottava sotto sui colpi perfect
    if (tier >= 1 && perfect) {
      voice({
        type: 'sine',
        freq: freq / 2,
        start,
        peak: v.tap * tCfg.tier1SubGain,
        attack: 0.006,
        decay: decay * 0.9,
        sendToDelay: false,
      });
    }
  }

  /** Tick leggerissimo quando il primo pollice di un double-tap aggancia il suo nodo. */
  function playArm(combo = 0) {
    if (!canPlay()) return;

    master.gain.value = cfg.masterVolume;
    voice({
      type: 'sine',
      freq: noteFrequency(combo),
      start: ctx.currentTime + 0.005,
      peak: cfg.volumes.arm,
      attack: 0.003,
      decay: cfg.decayMs.arm / 1000,
      lowpassHz: 2000,
      sendToDelay: false,
    });
  }

  /** Miss: tono basso, smorzato, con calo di pitch; azzera anche il tier e chiude il delay. */
  function playMiss() {
    currentTier = 0;

    if (ctx && delayWet) {
      delayWet.gain.setTargetAtTime(0, ctx.currentTime, 0.03);
    }

    if (!canPlay()) return;

    master.gain.value = cfg.masterVolume;
    voice({
      type: 'sine',
      freq: cfg.miss.startHz,
      freqEnd: cfg.miss.endHz,
      start: ctx.currentTime + 0.005,
      peak: cfg.volumes.miss,
      attack: 0.01,
      decay: cfg.decayMs.miss / 1000,
      lowpassHz: cfg.miss.lowpassHz,
      sendToDelay: false,
    });
  }

  function setMuted(value) {
    userMuted = Boolean(value);
    saveMuted();
  }

  return {
    unlock,
    playHit,
    playArm,
    playMiss,
    setMuted,
    toggleMuted() {
      setMuted(!userMuted);
      return userMuted;
    },
    isMuted() {
      return userMuted;
    },
    isUnlocked() {
      return ctx !== null && ctx.state === 'running';
    },
  };
}
