import { CONFIG } from './config.js';

const SILENT_FLOOR = 0.0001; // gli exponentialRamp non accettano 0

/**
 * Audio sintetico con Web Audio API basato sul click "cremoso" tarato nel Sound Lab.
 * Catena persistente:
 *   click (body + transiente) -> warmthFilter (lowpass) -> master (+ bus delay) -> compressor -> out
 *
 * Layer progressivi sulle soglie di combo (senza salita di pitch):
 * - Tier 1: lieve sub-thump caldo sui colpi perfect (dry).
 * - Tier 2: apertura del warmthFilter + bus delay persistente corto e morbido.
 * - Tier 3: micro-shimmer percussivo su double-tap e swipe + cue discreto al cambio soglia.
 */
export function createAudio() {
  const cfg = CONFIG.audio;

  let ctx = null;
  let master = null;
  let warmthFilter = null;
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

  // ---------- contesto, filtri persistenti, bus delay e sblocco ----------

  function ensureContext() {
    if (!cfg.enabled) return null;
    if (ctx) return ctx;

    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;

    ctx = new AudioContextClass();

    // Filtro calore persistente per tutti i click (si apre leggermente da Tier 2+)
    warmthFilter = ctx.createBiquadFilter();
    warmthFilter.type = 'lowpass';
    warmthFilter.frequency.value = cfg.click.warmthLowpassHz;

    master = ctx.createGain();
    master.gain.value = cfg.masterVolume;

    // Compressore dolce: evita picchi quando più click o layer si sovrappongono
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -16;
    compressor.knee.value = 20;
    compressor.ratio.value = 6;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.18;

    warmthFilter.connect(master);
    master.connect(compressor);
    compressor.connect(ctx.destination);

    // Bus delay persistente (Tier 2+): creato una sola volta per evitare allocazioni per colpo
    const tCfg = cfg.tiers;
    delayInput = ctx.createGain();
    delayNode = ctx.createDelay(1.0);
    delayNode.delayTime.value = tCfg.tier2DelayMs / 1000;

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

    // 0.35 s di rumore bianco riutilizzato da tutti i transienti click e whoosh
    const length = Math.floor(ctx.sampleRate * 0.35);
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

  // ---------- tier e sincronizzazione bus persistenti ----------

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

  function syncTierBuses(tier, now) {
    const tCfg = cfg.tiers;

    if (warmthFilter) {
      const cutoff = cfg.click.warmthLowpassHz + (tier >= 2 ? tCfg.tier2LowpassBoostHz : 0);
      warmthFilter.frequency.setTargetAtTime(cutoff, now, 0.025);
    }

    if (delayWet && delayNode && delayFeedback && delayFilter) {
      delayNode.delayTime.setTargetAtTime(tCfg.tier2DelayMs / 1000, now, 0.02);
      delayFeedback.gain.setTargetAtTime(tCfg.tier2DelayFeedback, now, 0.02);
      delayFilter.frequency.setTargetAtTime(tCfg.tier2DelayLowpassHz, now, 0.02);

      const targetWet = tier >= 2 ? tCfg.tier2DelayWet : 0;
      delayWet.gain.setTargetAtTime(targetWet, now, 0.03);
    }
  }

  // ---------- primitive di sintesi ----------

  /**
   * Click cremoso (corpo thock + micro-transiente filtrato) con micro-jitter casuale sul pitch
   * per evitare l'effetto robotico nelle raffiche veloci.
   */
  function triggerClick({
    start,
    pitchMul = 1,
    gainMul = 1,
    sendToDelay = true,
    useJitter = true,
  }) {
    const c = cfg.click;
    const jitter = useJitter ? 1 + ((Math.random() * 2 - 1) * c.pitchJitterPct) / 100 : 1;
    const mult = pitchMul * jitter;

    // 1. Corpo tonale ("thock")
    if (c.bodyGain > 0.001) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const decay = c.bodyDecayMs / 1000;

      osc.type = c.wave;
      osc.frequency.setValueAtTime(Math.max(30, c.bodyStartHz * mult), start);
      osc.frequency.exponentialRampToValueAtTime(Math.max(30, c.bodyEndHz * mult), start + decay);

      gain.gain.setValueAtTime(SILENT_FLOOR, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(SILENT_FLOOR, c.bodyGain * gainMul), start + 0.0025);
      gain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, start + decay + 0.006);

      osc.connect(gain);
      gain.connect(warmthFilter);
      if (sendToDelay && delayInput) {
        gain.connect(delayInput);
      }

      osc.start(start);
      osc.stop(start + decay + 0.02);
    }

    // 2. Transiente meccanico (micro-burst di rumore passa-banda)
    if (c.clickGain > 0.001) {
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(c.clickFilterHz * mult, start);
      bp.Q.setValueAtTime(c.clickQ, start);

      const gain = ctx.createGain();
      const decay = c.clickDecayMs / 1000;

      gain.gain.setValueAtTime(SILENT_FLOOR, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(SILENT_FLOOR, c.clickGain * gainMul), start + 0.0012);
      gain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, start + decay + 0.002);

      src.connect(bp);
      bp.connect(gain);
      gain.connect(warmthFilter);
      if (sendToDelay && delayInput) {
        gain.connect(delayInput);
      }

      src.start(start);
      src.stop(start + decay + 0.015);
    }
  }

  /** Tier 1: lieve sub-thump caldo un'ottava sotto il corpo, dry (fuori dal delay). */
  function triggerSubThump(start, gainMul = 1) {
    const c = cfg.click;
    const tCfg = cfg.tiers;
    const decay = tCfg.tier1SubDecayMs / 1000;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(Math.max(40, c.bodyStartHz * 0.5), start);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, c.bodyEndHz * 0.58), start + decay);

    gain.gain.setValueAtTime(SILENT_FLOOR, start);
    gain.gain.exponentialRampToValueAtTime(Math.max(SILENT_FLOOR, tCfg.tier1SubGain * gainMul), start + 0.004);
    gain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, start + decay + 0.008);

    osc.connect(gain);
    gain.connect(master);

    osc.start(start);
    osc.stop(start + decay + 0.02);
  }

  /** Whoosh morbido dello swipe (rumore filtrato passa-banda con sweep verso l'alto). */
  function triggerWhoosh(start, peak) {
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
    gain.gain.exponentialRampToValueAtTime(Math.max(SILENT_FLOOR, peak), start + duration * 0.3);
    gain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, start + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);

    src.start(start);
    src.stop(start + duration + 0.04);
  }

  /** Conferma discreta al superamento di una soglia abilitata: due soft-thock ascendenti. */
  function playTierUpCue(start, tier) {
    const cueVol = cfg.tiers.cueVolume;
    const basePitch = tier === 1 ? 1.15 : tier === 2 ? 1.25 : 1.35;

    triggerClick({
      start: start + 0.02,
      pitchMul: basePitch,
      gainMul: cueVol * 0.75,
      sendToDelay: true,
      useJitter: false,
    });
    triggerClick({
      start: start + 0.075,
      pitchMul: basePitch * 1.22,
      gainMul: cueVol,
      sendToDelay: true,
      useJitter: false,
    });
  }

  // ---------- API pubblica ----------

  /**
   * @param {{kind: 'tap'|'double'|'swipe', grade: 'perfect'|'good', combo: number}} hit
   */
  function playHit({ kind, grade, combo }) {
    if (!canPlay()) return;

    const tCfg = cfg.tiers;
    const v = cfg.volumes;
    const start = ctx.currentTime + 0.004;
    master.gain.value = cfg.masterVolume;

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
    syncTierBuses(tier, start);

    const perfect = grade === 'perfect';

    if (kind === 'double') {
      // Doppio micro-click ravvicinato (come Test Double-Tap del Sound Lab)
      triggerClick({ start, pitchMul: 0.96, gainMul: v.double });
      triggerClick({ start: start + 0.022, pitchMul: 1.16, gainMul: v.double * 0.92 });

      if (tier >= 1 && perfect) {
        triggerSubThump(start, 1.0);
      }
      if (tier >= 3) {
        triggerClick({
          start: start + 0.022 + tCfg.tier3ShimmerDelayMs / 1000,
          pitchMul: 1.16 * tCfg.tier3ShimmerPitchMul,
          gainMul: v.double * tCfg.tier3ShimmerGain,
        });
      }
      return;
    }

    if (kind === 'swipe') {
      // Click leggermente più brillante + breve whoosh morbido
      triggerWhoosh(start, v.whoosh);
      triggerClick({ start, pitchMul: 1.12, gainMul: v.swipe });

      if (tier >= 1 && perfect) {
        triggerSubThump(start, 0.85);
      }
      if (tier >= 3) {
        triggerClick({
          start: start + tCfg.tier3ShimmerDelayMs / 1000,
          pitchMul: 1.12 * tCfg.tier3ShimmerPitchMul,
          gainMul: v.swipe * tCfg.tier3ShimmerGain,
        });
      }
      return;
    }

    // Tap singolo: il click cremoso pulito
    const tapGain = perfect ? v.tapPerfect : v.tapGood;
    triggerClick({ start, pitchMul: 1.0, gainMul: tapGain });

    if (tier >= 1 && perfect) {
      triggerSubThump(start, 0.9);
    }
  }

  /** Micro-click soffice e dry quando il primo pollice di un double-tap aggancia il nodo. */
  function playArm() {
    if (!canPlay()) return;

    master.gain.value = cfg.masterVolume;
    triggerClick({
      start: ctx.currentTime + 0.004,
      pitchMul: 0.88,
      gainMul: cfg.volumes.arm,
      sendToDelay: false,
      useJitter: false,
    });
  }

  /** Miss: tono basso e smorzato (dry); azzera il tier e richiude filtro/delay. */
  function playMiss() {
    currentTier = 0;

    if (ctx) {
      syncTierBuses(0, ctx.currentTime);
    }

    if (!canPlay()) return;

    master.gain.value = cfg.masterVolume;
    const m = cfg.miss;
    const start = ctx.currentTime + 0.005;
    const decay = m.decayMs / 1000;

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(m.startHz, start);
    osc.frequency.exponentialRampToValueAtTime(m.endHz, start + decay);

    filter.type = 'lowpass';
    filter.frequency.value = m.lowpassHz;

    gain.gain.setValueAtTime(SILENT_FLOOR, start);
    gain.gain.exponentialRampToValueAtTime(Math.max(SILENT_FLOOR, cfg.volumes.miss), start + 0.01);
    gain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, start + decay);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(master);

    osc.start(start);
    osc.stop(start + decay + 0.04);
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
