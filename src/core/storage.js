import { CONFIG } from '../config.js';

function clampVolume(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return CONFIG.audio.masterVolume;
  }
  return Math.max(0, Math.min(1, num));
}

function toNonNegativeInt(value, fallback = 0) {
  const num = Math.floor(Number(value));
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

function sanitizeModeStatsMap(rawModes) {
  const clean = {};
  if (!rawModes || typeof rawModes !== 'object') {
    return clean;
  }
  for (const [modeId, entry] of Object.entries(rawModes)) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    clean[modeId] = {
      bestScore: toNonNegativeInt(entry.bestScore),
      bestCombo: toNonNegativeInt(entry.bestCombo),
      bestChain: toNonNegativeInt(entry.bestChain),
      bestBoard: toNonNegativeInt(entry.bestBoard),
      gamesPlayed: toNonNegativeInt(entry.gamesPlayed),
    };
  }
  return clean;
}

function getDefaultData() {
  return {
    settings: {
      audioEnabled: Boolean(CONFIG.audio.enabled && !CONFIG.audio.startMuted),
      masterVolume: clampVolume(CONFIG.audio.masterVolume),
      hapticsEnabled: Boolean(CONFIG.haptics.enabled),
      limit60Hz: Boolean(CONFIG.render.limit60HzDefault),
    },
    stats: {
      // Campi storici di Classic mantenuti 1:1 per piena retrocompatibilità con localStorage esistente
      arcadeBestScore: 0,
      arcadeBestCombo: 0,
      arcadeGamesPlayed: 0,
      hardcoreBestScore: 0,
      hardcoreBestCombo: 0,
      hardcoreGamesPlayed: 0,
      zenBestCombo: 0,
      // Mappa estensibile per le nuove modalità (es. LinkClear)
      modes: {},
    },
  };
}

/**
 * Persistenza leggera su localStorage per impostazioni utente e statistiche di gioco.
 * Tollera ambienti con storage bloccato (es. navigazione privata) ripiegando in memoria.
 */
export function createStorage() {
  let cache = loadFromDisk();

  function loadFromDisk() {
    const defaults = getDefaultData();

    try {
      const raw = window.localStorage.getItem(CONFIG.storage.key);
      if (raw) {
        const parsed = JSON.parse(raw);
        const rawSettings = parsed?.settings || {};
        const rawStats = parsed?.stats || {};

        return {
          settings: {
            audioEnabled:
              typeof rawSettings.audioEnabled === 'boolean'
                ? rawSettings.audioEnabled
                : defaults.settings.audioEnabled,
            masterVolume: clampVolume(rawSettings.masterVolume),
            hapticsEnabled:
              typeof rawSettings.hapticsEnabled === 'boolean'
                ? rawSettings.hapticsEnabled
                : defaults.settings.hapticsEnabled,
            limit60Hz:
              typeof rawSettings.limit60Hz === 'boolean'
                ? rawSettings.limit60Hz
                : defaults.settings.limit60Hz,
          },
          stats: {
            arcadeBestScore: toNonNegativeInt(rawStats.arcadeBestScore),
            arcadeBestCombo: toNonNegativeInt(rawStats.arcadeBestCombo),
            arcadeGamesPlayed: toNonNegativeInt(rawStats.arcadeGamesPlayed),
            hardcoreBestScore: toNonNegativeInt(rawStats.hardcoreBestScore),
            hardcoreBestCombo: toNonNegativeInt(rawStats.hardcoreBestCombo),
            hardcoreGamesPlayed: toNonNegativeInt(rawStats.hardcoreGamesPlayed),
            zenBestCombo: toNonNegativeInt(rawStats.zenBestCombo),
            modes: sanitizeModeStatsMap(rawStats.modes),
          },
        };
      }

      // Migrazione morbida della vecchia chiave mute se presente
      const legacyMuted = window.localStorage.getItem(CONFIG.storage.legacyMutedKey);
      if (legacyMuted === '1') {
        defaults.settings.audioEnabled = false;
      } else if (legacyMuted === '0') {
        defaults.settings.audioEnabled = true;
      }
    } catch (_err) {
      // Storage non disponibile o JSON corrotto: si mantiene lo stato di default
    }

    return defaults;
  }

  function persist() {
    try {
      window.localStorage.setItem(CONFIG.storage.key, JSON.stringify(cache));
    } catch (_err) {
      // Ignorato volutamente (quota piena o modalità privata)
    }
  }

  function getSettings() {
    return { ...cache.settings };
  }

  function getStats() {
    const modesCopy = {};
    for (const [id, entry] of Object.entries(cache.stats.modes || {})) {
      modesCopy[id] = { ...entry };
    }
    return {
      ...cache.stats,
      modes: modesCopy,
    };
  }

  function getModeStats(modeId) {
    if (modeId === 'arcade') {
      return {
        bestScore: cache.stats.arcadeBestScore,
        bestCombo: cache.stats.arcadeBestCombo,
        bestChain: 0,
        gamesPlayed: cache.stats.arcadeGamesPlayed,
      };
    }
    if (modeId === 'hardcore') {
      return {
        bestScore: cache.stats.hardcoreBestScore,
        bestCombo: cache.stats.hardcoreBestCombo,
        bestChain: 0,
        gamesPlayed: cache.stats.hardcoreGamesPlayed,
      };
    }
    if (modeId === 'zen') {
      return {
        bestScore: 0,
        bestCombo: cache.stats.zenBestCombo,
        bestChain: 0,
        gamesPlayed: 0,
      };
    }
    const existing = cache.stats.modes?.[modeId];
    return existing
      ? { ...existing }
      : { bestScore: 0, bestCombo: 0, bestChain: 0, bestBoard: 0, gamesPlayed: 0 };
  }

  function updateSettings(partial) {
    const next = { ...cache.settings };

    if (typeof partial.audioEnabled === 'boolean') {
      next.audioEnabled = partial.audioEnabled;
    }
    if (partial.masterVolume !== undefined) {
      next.masterVolume = clampVolume(partial.masterVolume);
    }
    if (typeof partial.hapticsEnabled === 'boolean') {
      next.hapticsEnabled = partial.hapticsEnabled;
    }
    if (typeof partial.limit60Hz === 'boolean') {
      next.limit60Hz = partial.limit60Hz;
    }

    cache.settings = next;
    persist();
    return getSettings();
  }

  function recordArcadeResult({ score, maxCombo }) {
    const safeScore = toNonNegativeInt(score);
    const safeCombo = toNonNegativeInt(maxCombo);
    const isNewBest = safeScore > 0 && safeScore > cache.stats.arcadeBestScore;

    cache.stats.arcadeGamesPlayed += 1;
    if (safeScore > cache.stats.arcadeBestScore) {
      cache.stats.arcadeBestScore = safeScore;
    }
    if (safeCombo > cache.stats.arcadeBestCombo) {
      cache.stats.arcadeBestCombo = safeCombo;
    }

    persist();
    return {
      isNewBest,
      bestScore: cache.stats.arcadeBestScore,
      stats: getStats(),
    };
  }

  function recordHardcoreResult({ score, maxCombo }) {
    const safeScore = toNonNegativeInt(score);
    const safeCombo = toNonNegativeInt(maxCombo);
    const isNewBest = safeScore > 0 && safeScore > cache.stats.hardcoreBestScore;

    cache.stats.hardcoreGamesPlayed += 1;
    if (safeScore > cache.stats.hardcoreBestScore) {
      cache.stats.hardcoreBestScore = safeScore;
    }
    if (safeCombo > cache.stats.hardcoreBestCombo) {
      cache.stats.hardcoreBestCombo = safeCombo;
    }

    persist();
    return {
      isNewBest,
      bestScore: cache.stats.hardcoreBestScore,
      stats: getStats(),
    };
  }

  function recordZenCombo(maxCombo) {
    const safeCombo = toNonNegativeInt(maxCombo);
    if (safeCombo > cache.stats.zenBestCombo) {
      cache.stats.zenBestCombo = safeCombo;
      persist();
    }
    return getStats();
  }

  function recordModeResult(modeId, { score = 0, maxCombo = 0, bestChain = 0, boardLevel = 0 } = {}) {
    if (modeId === 'arcade') {
      return recordArcadeResult({ score, maxCombo });
    }
    if (modeId === 'hardcore') {
      return recordHardcoreResult({ score, maxCombo });
    }
    if (modeId === 'zen') {
      const stats = recordZenCombo(maxCombo);
      return { isNewBest: false, bestScore: 0, stats };
    }

    const safeScore = toNonNegativeInt(score);
    const safeCombo = toNonNegativeInt(maxCombo);
    const safeChain = toNonNegativeInt(bestChain);
    const safeBoard = toNonNegativeInt(boardLevel);
    const prev = cache.stats.modes[modeId] || {
      bestScore: 0,
      bestCombo: 0,
      bestChain: 0,
      bestBoard: 0,
      gamesPlayed: 0,
    };
    const isNewBest = safeScore > 0 && safeScore > prev.bestScore;

    cache.stats.modes[modeId] = {
      bestScore: Math.max(prev.bestScore, safeScore),
      bestCombo: Math.max(prev.bestCombo, safeCombo),
      bestChain: Math.max(prev.bestChain, safeChain),
      bestBoard: Math.max(prev.bestBoard || 0, safeBoard),
      gamesPlayed: prev.gamesPlayed + 1,
    };

    persist();
    return {
      isNewBest,
      bestScore: cache.stats.modes[modeId].bestScore,
      stats: getStats(),
    };
  }

  return {
    getSettings,
    getStats,
    getModeStats,
    updateSettings,
    recordArcadeResult,
    recordHardcoreResult,
    recordZenCombo,
    recordModeResult,
  };
}
