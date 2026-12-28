import { CONFIG, MODES } from './config.js';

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

function sanitizeMode(modeId) {
  return Object.prototype.hasOwnProperty.call(MODES, modeId)
    ? modeId
    : CONFIG.storage.defaultMode;
}

function getDefaultData() {
  return {
    settings: {
      audioEnabled: Boolean(CONFIG.audio.enabled && !CONFIG.audio.startMuted),
      masterVolume: clampVolume(CONFIG.audio.masterVolume),
      hapticsEnabled: Boolean(CONFIG.haptics.enabled),
      lastMode: sanitizeMode(CONFIG.storage.defaultMode),
    },
    stats: {
      arcadeBestScore: 0,
      arcadeBestCombo: 0,
      arcadeGamesPlayed: 0,
      hardcoreBestScore: 0,
      hardcoreBestCombo: 0,
      hardcoreGamesPlayed: 0,
      zenBestCombo: 0,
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
            lastMode: sanitizeMode(rawSettings.lastMode),
          },
          stats: {
            arcadeBestScore: toNonNegativeInt(rawStats.arcadeBestScore),
            arcadeBestCombo: toNonNegativeInt(rawStats.arcadeBestCombo),
            arcadeGamesPlayed: toNonNegativeInt(rawStats.arcadeGamesPlayed),
            hardcoreBestScore: toNonNegativeInt(rawStats.hardcoreBestScore),
            hardcoreBestCombo: toNonNegativeInt(rawStats.hardcoreBestCombo),
            hardcoreGamesPlayed: toNonNegativeInt(rawStats.hardcoreGamesPlayed),
            zenBestCombo: toNonNegativeInt(rawStats.zenBestCombo),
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
    return { ...cache.stats };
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
    if (partial.lastMode !== undefined) {
      next.lastMode = sanitizeMode(partial.lastMode);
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

  return {
    getSettings,
    getStats,
    updateSettings,
    recordArcadeResult,
    recordHardcoreResult,
    recordZenCombo,
  };
}
