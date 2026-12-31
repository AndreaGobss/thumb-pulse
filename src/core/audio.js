import { CONFIG } from '../config.js';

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
export function createAudio(initialSettings = {}) {
  const cfg = CONFIG.audio;

  let ctx = null;
  let master = null;
  let warmthFilter = null;
  let delayInput = null;
  let delayNode = null;
  let delayFeedback = null;
  let delayFilter = null;
  let delayWet = null;
  let delayFeedbackConnected = false;
  let noiseBuffer = null;
  let primed = false;
  let currentTier = 0;
  let lastBurstScheduledTime = 0;
  let lastLandTickTime = 0;
  let muteSuspendTimerId = null;
  let idleSuspendTimerId = null;
  let suspendedByIdle = false;

  const AUDIO_IDLE_SUSPEND_MS = 4000; // sospende il DSP dopo 4s di silenzio (es. LinkClear fermo)

  // Stato runtime controllato da UI/storage e pausa del game loop
  let enabled =
    typeof initialSettings.audioEnabled === 'boolean'
      ? initialSettings.audioEnabled
      : Boolean(cfg.enabled && !cfg.startMuted);
  let masterVolume =
    typeof initialSettings.masterVolume === 'number'
      ? Math.max(0, Math.min(1, initialSettings.masterVolume))
      : cfg.masterVolume;
  let suspendedByGame = false;

  function clearAudioTimers() {
    if (muteSuspendTimerId !== null) {
      clearTimeout(muteSuspendTimerId);
      muteSuspendTimerId = null;
    }
    if (idleSuspendTimerId !== null) {
      clearTimeout(idleSuspendTimerId);
      idleSuspendTimerId = null;
    }
  }

  function scheduleIdleSuspend() {
    if (idleSuspendTimerId !== null) {
      clearTimeout(idleSuspendTimerId);
      idleSuspendTimerId = null;
    }
    if (!ctx || !enabled || suspendedByGame) return;
    idleSuspendTimerId = setTimeout(() => {
      idleSuspendTimerId = null;
      if (ctx && ctx.state === 'running' && !suspendedByGame && enabled) {
        suspendedByIdle = true;
        ctx.suspend().catch(() => {});
      }
    }, AUDIO_IDLE_SUSPEND_MS);
  }

  function setDelayFeedbackActive(active) {
    if (!delayFeedback || !delayNode) return;
    if (active && !delayFeedbackConnected) {
      delayFeedback.connect(delayNode);
      delayFeedbackConnected = true;
    } else if (!active && delayFeedbackConnected) {
      try {
        delayFeedback.disconnect(delayNode);
      } catch (_err) {
        // Safe fallback se già disconnesso
      }
      delayFeedbackConnected = false;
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
    master.gain.value = masterVolume;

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
    // Il loop di feedback resta disconnesso finché delayWet è 0 (Tier < 2) per non far girare il DSP a vuoto
    delayFeedbackConnected = false;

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
   * Va chiamata dentro un gesto utente (pointerdown / click). Crea il contesto, lo riprende se
   * sospeso (solo se non congelato dalla pausa di gioco) ed esegue un buffer silenzioso per Safari.
   */
  function unlock() {
    if (!enabled) return;
    const c = ensureContext();
    if (!c) return;

    if (!suspendedByGame && c.state !== 'running') {
      suspendedByIdle = false;
      c.resume().catch(() => {
        // Alcuni browser richiedono un altro gesto utente: al prossimo tap si riprova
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
    scheduleIdleSuspend();
  }

  document.addEventListener('visibilitychange', () => {
    // Non riattiva mai l'audio mentre la partita è congelata in pausa o in idle silenzioso
    if (
      !document.hidden &&
      !suspendedByGame &&
      !suspendedByIdle &&
      enabled &&
      ctx &&
      ctx.state === 'suspended'
    ) {
      ctx.resume().catch(() => {});
    }
  });

  function canPlay() {
    if (!cfg.enabled || !enabled || masterVolume <= 0.001 || suspendedByGame || ctx === null) {
      return false;
    }
    if (ctx.state === 'suspended' && suspendedByIdle) {
      suspendedByIdle = false;
      ctx.resume().catch(() => {});
      scheduleIdleSuspend();
      return true;
    }
    if (ctx.state !== 'running') {
      return false;
    }
    scheduleIdleSuspend();
    return true;
  }

  // ---------- controllo pausa/riprendi e impostazioni ----------

  function suspend() {
    suspendedByGame = true;
    suspendedByIdle = false;
    clearAudioTimers();
    if (ctx && ctx.state === 'running') {
      ctx.suspend().catch(() => {});
    }
  }

  function resume() {
    suspendedByGame = false;
    if (enabled && ctx && ctx.state === 'suspended') {
      suspendedByIdle = false;
      ctx.resume().catch(() => {});
      scheduleIdleSuspend();
    }
  }

  function resetTier() {
    currentTier = 0;
    lastBurstScheduledTime = 0;
    lastLandTickTime = 0;
    if (ctx) {
      syncTierBuses(0, ctx.currentTime);
    }
  }

  function setEnabled(nextEnabled) {
    enabled = Boolean(nextEnabled);
    if (muteSuspendTimerId !== null) {
      clearTimeout(muteSuspendTimerId);
      muteSuspendTimerId = null;
    }
    if (master && ctx) {
      master.gain.setTargetAtTime(enabled ? masterVolume : 0, ctx.currentTime, 0.015);
      if (!enabled) {
        if (idleSuspendTimerId !== null) {
          clearTimeout(idleSuspendTimerId);
          idleSuspendTimerId = null;
        }
        suspendedByIdle = false;
        // Sospende realmente il DSP dopo il fade-out di 15ms invece di lasciarlo acceso a volume 0
        muteSuspendTimerId = setTimeout(() => {
          muteSuspendTimerId = null;
          if (!enabled && ctx && ctx.state === 'running') {
            ctx.suspend().catch(() => {});
          }
        }, 45);
      } else if (!suspendedByGame && ctx.state === 'suspended') {
        suspendedByIdle = false;
        ctx.resume().catch(() => {});
        scheduleIdleSuspend();
      }
    }
  }

  function setMasterVolume(nextVolume) {
    masterVolume = Math.max(0, Math.min(1, Number(nextVolume) || 0));
    if (master && ctx && enabled) {
      master.gain.setTargetAtTime(masterVolume, ctx.currentTime, 0.015);
    }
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
      setDelayFeedbackActive(tier >= 2 && targetWet > 0.001);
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
    if (peak <= 0.001) return;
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
    master.gain.value = masterVolume;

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

  /**
   * Feedback audio per i nodi burst-arc sulla catena persistente Web Audio:
   * click cremoso con pitch ascendente + armonica sine lungo la scala pentatonica
   * in base a chainIndex / chainTotal, più chime finale sul completamento senza miss.
   */
  function playBurstHit({
    chainIndex = 0,
    chainTotal = 3,
    grade = 'good',
    combo = 1,
    isComplete = false,
    skipCompleteChime = false,
    modeId = 'arcade',
  } = {}) {
    if (!canPlay()) return;

    const bCfg = cfg.burst;
    const tCfg = cfg.tiers;
    const v = cfg.volumes;
    const scale = bCfg?.pentatonicHz;
    if (!bCfg || !Array.isArray(scale) || scale.length < 2) {
      playHit({ kind: 'tap', grade, combo });
      return;
    }

    master.gain.value = masterVolume;

    // Micro-spaziatura minima così sweep rapidissimi suonano come un arpeggio fluido e nitido
    const rawStart = ctx.currentTime + 0.004;
    const minSep = bCfg.minStepSeparationSec ?? 0.032;
    const start = Math.min(rawStart + 0.14, Math.max(rawStart, lastBurstScheduledTime + minSep));
    lastBurstScheduledTime = start;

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
    const progress =
      chainTotal > 1 ? Math.max(0, Math.min(1, chainIndex / (chainTotal - 1))) : 1;

    // 1. Click cremoso ascendente nella catena persistente (warmthFilter -> master + delayInput)
    const clickPitch = (bCfg.clickPitchStart ?? 0.88) + chainIndex * (bCfg.clickPitchStep ?? 0.045);
    const clickGain = (v.burstNode ?? 0.92) * (perfect ? 1.0 : 0.88);
    triggerClick({
      start,
      pitchMul: clickPitch,
      gainMul: clickGain,
      sendToDelay: true,
      useJitter: false,
    });

    // 2. Corpo marimba caldo lungo la pentatonica bassa (G3–G4) con micro-bend d'attacco anti-beep
    const maxStepIndex = Math.max(0, scale.length - 2);
    const noteIndex = Math.min(maxStepIndex, Math.round(progress * maxStepIndex));
    const freq = scale[noteIndex];
    const tonePeak = (bCfg.toneGain ?? 0.22) * (perfect ? 1.0 : 0.82);

    if (tonePeak > 0.001) {
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      const attackSec = (bCfg.toneAttackMs || 7) / 1000;
      const decaySec = (bCfg.toneDecayMs || 105) / 1000;
      const bendRatio = bCfg.toneAttackBendRatio ?? 1.07;
      const bendSec = (bCfg.toneAttackBendMs || 18) / 1000;

      osc.type = 'sine';
      osc.frequency.setValueAtTime(Math.max(40, freq * bendRatio), start);
      if (bendRatio > 1.001) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq), start + bendSec);
      }

      filter.type = 'lowpass';
      filter.frequency.value = bCfg.toneLowpassHz || 920;

      gain.gain.setValueAtTime(SILENT_FLOOR, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(SILENT_FLOOR, tonePeak), start + attackSec);
      gain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, start + decaySec);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(master);

      if (delayInput && bCfg.delaySend > 0) {
        const sendGain = ctx.createGain();
        sendGain.gain.value = bCfg.delaySend;
        gain.connect(sendGain);
        sendGain.connect(delayInput);
      }

      osc.start(start);
      osc.stop(start + decaySec + 0.025);
    }

    // 3. Chiusura morbida "creamy bloom" al completamento senza miss: sub-thump tattile + quinta calda
    if (isComplete && !skipCompleteChime) {
      const isZen = modeId === 'zen';
      const modeScale = bCfg.modeChimeScale?.[modeId] ?? 1;
      const chimePeak = (v.burstChime ?? 0.28) * modeScale;

      const subPeak = (bCfg.subBloomGain ?? 0.22) * modeScale;
      if (subPeak > 0.001) {
        const subOsc = ctx.createOscillator();
        const subGain = ctx.createGain();
        const subDecay = (bCfg.subBloomDecayMs || 170) / 1000;

        subOsc.type = 'sine';
        subOsc.frequency.setValueAtTime(bCfg.subBloomHz || 122, start);
        subOsc.frequency.exponentialRampToValueAtTime(bCfg.subBloomEndHz || 86, start + subDecay);

        subGain.gain.setValueAtTime(SILENT_FLOOR, start);
        subGain.gain.exponentialRampToValueAtTime(Math.max(SILENT_FLOOR, subPeak), start + 0.01);
        subGain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, start + subDecay);

        subOsc.connect(subGain);
        subGain.connect(master);

        subOsc.start(start);
        subOsc.stop(start + subDecay + 0.025);
      }

      if (chimePeak > 0.001) {
        const chimeStart = start + (bCfg.chimeStepMs || 36) / 1000;
        const stepSec = ((bCfg.chimeStepMs || 36) * 0.78) / 1000;
        const attackSec = (bCfg.chimeAttackMs || 12) / 1000;
        const decaySec = (bCfg.chimeDecayMs || 240) / 1000;
        const chimeFreqs = [scale[Math.max(0, scale.length - 3)], scale[scale.length - 1]];

        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = isZen
          ? bCfg.zenChimeLowpassHz || 780
          : bCfg.chimeLowpassHz || 1020;
        filter.connect(master);

        if (delayInput && bCfg.delaySend > 0) {
          const sendGain = ctx.createGain();
          sendGain.gain.value = bCfg.delaySend * 1.1;
          filter.connect(sendGain);
          sendGain.connect(delayInput);
        }

        chimeFreqs.forEach((chimeFreq, idx) => {
          const t0 = chimeStart + idx * stepSec;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          const peak = chimePeak * (idx === 0 ? 0.8 : 1.0);

          osc.type = 'sine';
          osc.frequency.setValueAtTime(Math.max(40, chimeFreq * 1.03), t0);
          osc.frequency.exponentialRampToValueAtTime(Math.max(40, chimeFreq), t0 + 0.016);

          gain.gain.setValueAtTime(SILENT_FLOOR, t0);
          gain.gain.exponentialRampToValueAtTime(Math.max(SILENT_FLOOR, peak), t0 + attackSec);
          gain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, t0 + decaySec);

          osc.connect(gain);
          gain.connect(filter);

          osc.start(t0);
          osc.stop(t0 + decaySec + 0.03);
        });
      }
    }
  }

  /** Micro-click soffice e dry quando il primo pollice di un double-tap aggancia il nodo. */
  function playArm() {
    if (!canPlay()) return;

    master.gain.value = masterVolume;
    triggerClick({
      start: ctx.currentTime + 0.004,
      pitchMul: 0.88,
      gainMul: cfg.volumes.arm,
      sendToDelay: false,
      useJitter: false,
    });
  }

  /**
   * Micro-click tattile durante il trascinamento di una catena:
   * pitch delicatamente ascendente nodo dopo nodo, oppure leggermente più basso su backtrack.
   * Su tier >= 1 aggiunge un leggero corpo armonico caldo (pentatonica filtrata) e su tier >= 2
   * un lieve invio al bus delay persistente.
   */
  function playLinkStep(stepIndex = 0, isBacktrack = false, options = null) {
    if (!canPlay()) return;

    master.gain.value = masterVolume;
    const clampedStep = Math.max(0, Math.min(12, stepIndex));
    const tier = !isBacktrack && options?.tier ? options.tier : 0;
    const pitchMul = isBacktrack ? 0.78 : 0.86 + clampedStep * 0.042;
    const gainMul = isBacktrack
      ? cfg.volumes.arm * 0.85
      : cfg.volumes.arm * (tier >= 2 ? 1.24 : tier >= 1 ? 1.2 : 1.15);
    const start = ctx.currentTime + 0.003;

    triggerClick({
      start,
      pitchMul,
      gainMul,
      sendToDelay: tier >= 2,
      useJitter: false,
    });

    const harmonicGain = Number(options?.harmonicGain) || 0;
    if (!isBacktrack && tier >= 1 && harmonicGain > 0.001) {
      const scale = cfg.burst?.pentatonicHz || [196.0, 220.0, 246.94, 293.66, 329.63, 392.0];
      const noteFreq = scale[Math.min(scale.length - 1, clampedStep % scale.length)];
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      const decaySec = tier >= 2 ? 0.115 : 0.09;

      osc.type = 'sine';
      osc.frequency.setValueAtTime(noteFreq * 1.03, start);
      osc.frequency.exponentialRampToValueAtTime(noteFreq, start + 0.014);

      filter.type = 'lowpass';
      filter.frequency.value = tier >= 2 ? 1050 : 880;

      gain.gain.setValueAtTime(SILENT_FLOOR, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(SILENT_FLOOR, harmonicGain), start + 0.006);
      gain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, start + decaySec);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(master);

      const delaySend = Number(options?.delaySend) || 0;
      if (delayInput && delaySend > 0) {
        const sendGain = ctx.createGain();
        sendGain.gain.value = delaySend;
        gain.connect(sendGain);
        sendGain.connect(delayInput);
      }

      osc.start(start);
      osc.stop(start + decaySec + 0.025);
    }
  }

  /**
   * Cue caldo al superamento di una soglia live durante il drag (in Sol maggiore pentatonica
   * per armonizzarsi senza attriti con playBurstHit):
   * - tier 1: "harmonic lock" (click morbido + singola nota calda Re4 filtrata);
   * - tier 2: sub-thump morbido dry + bicordo ascendente caldo (Re4 -> Sol4).
   */
  function playLinkThreshold(tier = 1, params = null) {
    if (!canPlay() || tier < 1) return;

    master.gain.value = masterVolume;
    const start = ctx.currentTime + 0.004;
    const p = params || {};
    const lowpassHz = p.thresholdCueLowpassHz ?? 1100;

    if (tier >= 2) {
      const subGainPeak = p.thresholdSubGainTier2 ?? 0.16;
      if (subGainPeak > 0.001) {
        const subOsc = ctx.createOscillator();
        const subGain = ctx.createGain();
        const subDecay = 0.15;
        subOsc.type = 'sine';
        subOsc.frequency.setValueAtTime(118, start);
        subOsc.frequency.exponentialRampToValueAtTime(84, start + subDecay);
        subGain.gain.setValueAtTime(SILENT_FLOOR, start);
        subGain.gain.exponentialRampToValueAtTime(Math.max(SILENT_FLOOR, subGainPeak), start + 0.01);
        subGain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, start + subDecay);
        subOsc.connect(subGain);
        subGain.connect(master);
        subOsc.start(start);
        subOsc.stop(start + subDecay + 0.025);
      }

      const peak = p.thresholdCueGainTier2 ?? 0.3;
      if (peak > 0.001) {
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = lowpassHz;
        filter.connect(master);
        if (delayInput) {
          const sendGain = ctx.createGain();
          sendGain.gain.value = 0.24;
          filter.connect(sendGain);
          sendGain.connect(delayInput);
        }

        const freqs = [293.66, 392.0]; // Re4 -> Sol4 (quinta aperta calda)
        freqs.forEach((freq, idx) => {
          const t0 = start + idx * 0.034;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          const decay = 0.21;
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq * 1.03, t0);
          osc.frequency.exponentialRampToValueAtTime(freq, t0 + 0.014);
          gain.gain.setValueAtTime(SILENT_FLOOR, t0);
          gain.gain.exponentialRampToValueAtTime(
            Math.max(SILENT_FLOOR, peak * (idx === 0 ? 0.84 : 1)),
            t0 + 0.009
          );
          gain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, t0 + decay);
          osc.connect(gain);
          gain.connect(filter);
          osc.start(t0);
          osc.stop(t0 + decay + 0.025);
        });
      }
      return;
    }

    // Tier 1: harmonic lock caldo e asciutto
    const peak = p.thresholdCueGainTier1 ?? 0.22;
    if (peak > 0.001) {
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      const decay = 0.165;

      osc.type = 'sine';
      osc.frequency.setValueAtTime(293.66 * 1.04, start);
      osc.frequency.exponentialRampToValueAtTime(293.66, start + 0.016);

      filter.type = 'lowpass';
      filter.frequency.value = lowpassHz;

      gain.gain.setValueAtTime(SILENT_FLOOR, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(SILENT_FLOOR, peak), start + 0.008);
      gain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, start + decay);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(master);

      if (delayInput) {
        const sendGain = ctx.createGain();
        sendGain.gain.value = 0.15;
        gain.connect(sendGain);
        sendGain.connect(delayInput);
      }

      osc.start(start);
      osc.stop(start + decay + 0.025);
    }
  }

  /**
   * Release armonico sull'ultimo pop della cascata di una catena sopra soglia:
   * - tier 1: sub-thump dry pieno + quinta calda filtrata (Re4 -> Sol4) con lieve coda delay;
   * - tier 2 (Climax): sub-bloom profondo dry + triade aperta a 3 note (Re4 -> Sol4 -> Si4)
   *   arpeggiata stretta in lowpass morbido + micro-shimmer percussivo cremoso.
   */
  function playLinkClimax({ tier = 1, params = null } = {}) {
    if (!canPlay() || tier < 1) return;

    master.gain.value = masterVolume;
    const start = ctx.currentTime + 0.005;
    const p = params || {};
    const isClimax = tier >= 2;

    // 1. Sub-bloom caldo e dry (fuori dal bus delay per mantenere l'impatto pulito)
    const subPeak = isClimax ? (p.releaseSubGainTier2 ?? 0.3) : (p.releaseSubGainTier1 ?? 0.22);
    if (subPeak > 0.001) {
      const subOsc = ctx.createOscillator();
      const subGain = ctx.createGain();
      const subDecay = isClimax ? 0.27 : 0.195;

      subOsc.type = 'sine';
      subOsc.frequency.setValueAtTime(isClimax ? 110 : 116, start);
      subOsc.frequency.exponentialRampToValueAtTime(isClimax ? 74 : 78, start + subDecay);

      subGain.gain.setValueAtTime(SILENT_FLOOR, start);
      subGain.gain.exponentialRampToValueAtTime(
        Math.max(SILENT_FLOOR, subPeak),
        start + (isClimax ? 0.014 : 0.01)
      );
      subGain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, start + subDecay);

      subOsc.connect(subGain);
      subGain.connect(master);

      subOsc.start(start);
      subOsc.stop(start + subDecay + 0.03);
    }

    // 2. Bloom armonico filtrato (pentatonica di Sol maggiore, coerente con playBurstHit)
    const tonePeak = isClimax ? (p.releaseGainTier2 ?? 0.34) : (p.releaseGainTier1 ?? 0.26);
    if (tonePeak > 0.001) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = isClimax
        ? (p.releaseLowpassHzTier2 ?? 1260)
        : (p.releaseLowpassHzTier1 ?? 1080);
      filter.connect(master);

      const delaySend = isClimax
        ? (p.releaseDelaySendTier2 ?? 0.32)
        : (p.releaseDelaySendTier1 ?? 0.22);
      if (delayInput && delaySend > 0) {
        const sendGain = ctx.createGain();
        sendGain.gain.value = delaySend;
        filter.connect(sendGain);
        sendGain.connect(delayInput);
      }

      const freqs = isClimax ? [293.66, 392.0, 493.88] : [293.66, 392.0];
      const stepSec = isClimax ? (p.releaseNoteStepMsTier2 ?? 34) / 1000 : 0.034;
      const attackSec = isClimax ? 0.012 : 0.01;
      const decaySec = isClimax ? 0.34 : 0.255;

      freqs.forEach((freq, idx) => {
        const t0 = start + 0.018 + idx * stepSec;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const weight = idx === freqs.length - 1 ? 1.0 : idx === 0 ? 0.8 : 0.9;

        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq * 1.025, t0);
        osc.frequency.exponentialRampToValueAtTime(freq, t0 + 0.016);

        gain.gain.setValueAtTime(SILENT_FLOOR, t0);
        gain.gain.exponentialRampToValueAtTime(
          Math.max(SILENT_FLOOR, tonePeak * weight),
          t0 + attackSec
        );
        gain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, t0 + decaySec);

        osc.connect(gain);
        gain.connect(filter);

        osc.start(t0);
        osc.stop(t0 + decaySec + 0.03);
      });
    }

    // 3. Micro-shimmer percussivo morbido su Tier 2 (sfrutta il click cremoso sul bus delay)
    const shimmerGain = isClimax ? (p.releaseShimmerGainTier2 ?? 0.18) : 0;
    if (isClimax && shimmerGain > 0.001) {
      triggerClick({
        start: start + 0.02,
        pitchMul: 1.24,
        gainMul: shimmerGain,
        sendToDelay: true,
        useJitter: false,
      });
    }
  }

  /**
   * Micro-thock morbido e rate-limited quando i nodi LinkClear atterrano dopo la caduta.
   * Mantiene un cooldown minimo per produrre un "trrr" organico senza saturare su cadute multiple.
   */
  function playLandTick(landedCount = 1) {
    if (!canPlay()) return;

    const now = ctx.currentTime;
    if (now - lastLandTickTime < 0.032) {
      return;
    }
    lastLandTickTime = now;

    master.gain.value = masterVolume;
    const weightBoost = Math.min(1.45, 0.9 + landedCount * 0.12);
    triggerClick({
      start: now + 0.003,
      pitchMul: 0.62,
      gainMul: 0.18 * weightBoost,
      sendToDelay: false,
      useJitter: true,
    });
  }

  /**
   * Miss: tono basso e smorzato (dry). Aggiorna il tier in base alla combo residua
   * (0 in Arcade, ridotta dolcemente in Zen).
   */
  function playMiss(remainingCombo = 0) {
    currentTier = getTierForCombo(remainingCombo);

    if (ctx) {
      syncTierBuses(currentTier, ctx.currentTime);
    }

    if (!canPlay()) return;

    master.gain.value = masterVolume;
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

  /** Tick discreto per il micro-countdown al Resume o anteprima slider volume. */
  function playUiTick(isAccent = false) {
    if (!cfg.enabled || !enabled || masterVolume <= 0.001) return;
    const c = ensureContext();
    if (!c) return;
    if (c.state === 'suspended') {
      suspendedByIdle = false;
      c.resume().catch(() => {});
    }
    if (c.state !== 'running') return;
    scheduleIdleSuspend();

    master.gain.value = masterVolume;
    triggerClick({
      start: c.currentTime + 0.004,
      pitchMul: isAccent ? 1.18 : 0.92,
      gainMul: cfg.volumes.countdown,
      sendToDelay: false,
      useJitter: false,
    });
  }

  /**
   * "Creamy Bloom" al raggiungimento di una milestone di combo:
   * un sub-bloom morbido e profondo (dry) + un intervallo caldo a 2 note sine (stile marimba/kalimba
   * filtrata su scala pentatonica) coerente col timbro cremoso del click e col vibe neon/chill.
   * @param {{index?: number, modeId?: string}} [options]
   */
  function playComboMilestone({ index = 0, modeId = 'arcade' } = {}) {
    const m = cfg.milestone;
    if (!m || !m.enabled || !canPlay()) return;

    const scale = m.pentatonicHz;
    if (!Array.isArray(scale) || scale.length < 4) return;

    const modeVol = m.modeVolumeScale?.[modeId] ?? 1;
    const peakGain = m.volume * modeVol;
    if (peakGain <= 0.001) return;

    const isZen = modeId === 'zen';
    master.gain.value = masterVolume;

    const start = ctx.currentTime + 0.006;

    // 1. Sub-bloom caldo e avvolgente (dry, fuori dal delay per restare pulito)
    const subPeak = (m.subBloomGain || 0) * modeVol;
    if (subPeak > 0.001) {
      const subOsc = ctx.createOscillator();
      const subGain = ctx.createGain();
      const subDecay = (m.subBloomDecayMs || 260) / 1000;

      subOsc.type = 'sine';
      subOsc.frequency.setValueAtTime(m.subBloomHz || 118, start);
      subOsc.frequency.exponentialRampToValueAtTime(m.subBloomEndHz || 88, start + subDecay);

      subGain.gain.setValueAtTime(SILENT_FLOOR, start);
      subGain.gain.exponentialRampToValueAtTime(Math.max(SILENT_FLOOR, subPeak), start + 0.018);
      subGain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, start + subDecay);

      subOsc.connect(subGain);
      subGain.connect(master);

      subOsc.start(start);
      subOsc.stop(start + subDecay + 0.03);
    }

    // 2. Intervallo caldo a 2 note sine su scala pentatonica (es. quinta/quarta aperta, zero asprezza)
    const pairs = [
      [0, 3], // Do4 -> Sol4
      [1, 4], // Re4 -> La4
      [2, 5], // Mi4 -> Do5
      [3, 5], // Sol4 -> Do5
    ];
    const [i0, i1] = pairs[Math.min(pairs.length - 1, Math.max(0, index))];
    const noteFreqs = [
      scale[Math.min(scale.length - 1, i0)],
      scale[Math.min(scale.length - 1, i1)],
    ];

    const stepSec = (m.noteStepMs || 58) / 1000;
    const attackSec = (m.noteAttackMs || 14) / 1000;
    const decaySec = (m.noteDecayMs || 340) / 1000;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = isZen ? m.zenLowpassHz || 880 : m.lowpassHz || 1150;
    filter.connect(master);

    if (delayInput && m.delaySend > 0) {
      const sendGain = ctx.createGain();
      sendGain.gain.value = m.delaySend * (isZen ? 0.8 : 1);
      filter.connect(sendGain);
      sendGain.connect(delayInput);
    }

    noteFreqs.forEach((freq, notePos) => {
      const t0 = start + notePos * stepSec;
      const noteGain = peakGain * (notePos === 0 ? 0.86 : 1.0);

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t0);

      gain.gain.setValueAtTime(SILENT_FLOOR, t0);
      gain.gain.exponentialRampToValueAtTime(Math.max(SILENT_FLOOR, noteGain), t0 + attackSec);
      gain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, t0 + decaySec);

      osc.connect(gain);
      gain.connect(filter);

      osc.start(t0);
      osc.stop(t0 + decaySec + 0.03);
    });
  }

  /** Cue discendente morbido al Game Over (Arcade). */
  function playGameOver() {
    resetTier();
    if (!canPlay()) return;

    master.gain.value = masterVolume;
    const start = ctx.currentTime + 0.01;
    const notes = [
      { delay: 0, startHz: 185, endHz: 140, dur: 0.16 },
      { delay: 0.13, startHz: 138, endHz: 92, dur: 0.28 },
    ];

    for (const n of notes) {
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      const t0 = start + n.delay;

      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.startHz, t0);
      osc.frequency.exponentialRampToValueAtTime(n.endHz, t0 + n.dur);

      filter.type = 'lowpass';
      filter.frequency.value = 560;

      gain.gain.setValueAtTime(SILENT_FLOOR, t0);
      gain.gain.exponentialRampToValueAtTime(Math.max(SILENT_FLOOR, cfg.volumes.gameOver), t0 + 0.012);
      gain.gain.exponentialRampToValueAtTime(SILENT_FLOOR, t0 + n.dur);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(master);

      osc.start(t0);
      osc.stop(t0 + n.dur + 0.04);
    }
  }

  return {
    unlock,
    suspend,
    resume,
    resetTier,
    playHit,
    playBurstHit,
    playArm,
    playLinkStep,
    playLinkThreshold,
    playLinkClimax,
    playLandTick,
    playMiss,
    playUiTick,
    playComboMilestone,
    playGameOver,
    setEnabled,
    setMasterVolume,
    isEnabled() {
      return enabled;
    },
    getMasterVolume() {
      return masterVolume;
    },
    isUnlocked() {
      return ctx !== null && ctx.state === 'running';
    },
  };
}
