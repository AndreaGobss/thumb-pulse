import { CONFIG } from './config.js';

/**
 * Placeholder strutturato per Web Audio API (Slice 1).
 * Gestisce l'unlock dell'AudioContext sul primo pointerdown;
 * i suoni sintetizzati/campionati verranno aggiunti negli slice successivi.
 */
export function createAudio() {
  let audioCtx = null;
  let unlocked = false;

  function ensureContext() {
    if (!CONFIG.audio.enabled) {
      return null;
    }

    if (!audioCtx) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) {
        return null;
      }
      audioCtx = new AudioContextClass();
    }

    return audioCtx;
  }

  function unlock() {
    if (!CONFIG.audio.enabled || unlocked) {
      return;
    }

    const ctx = ensureContext();
    if (!ctx) {
      return;
    }

    if (ctx.state === 'suspended') {
      ctx
        .resume()
        .then(() => {
          unlocked = ctx.state === 'running';
        })
        .catch(() => {
          // Alcuni browser mobile richiedono un altro gesto utente se il primo fallisce
        });
    } else if (ctx.state === 'running') {
      unlocked = true;
    }
  }

  function playHit(_grade, _isDouble) {
    if (!CONFIG.audio.enabled || !unlocked) {
      return;
    }
    // Placeholder Slice 1: nessuna sintesi audio ancora
  }

  function playArm() {
    if (!CONFIG.audio.enabled || !unlocked) {
      return;
    }
    // Placeholder Slice 1: feedback sonoro di aggancio primo pollice
  }

  function playMiss() {
    if (!CONFIG.audio.enabled || !unlocked) {
      return;
    }
    // Placeholder Slice 1: feedback sonoro di miss
  }

  return {
    unlock,
    playHit,
    playArm,
    playMiss,
    isUnlocked() {
      return unlocked;
    },
  };
}
