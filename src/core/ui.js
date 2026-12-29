import { CONFIG, MODES } from '../config.js';

/**
 * Gestione centralizzata degli overlay HTML/CSS sopra al canvas:
 * Menu iniziale (card espandibili per famiglia di gioco), bottone Pausa,
 * micro-countdown al Resume, Pausa/Impostazioni e Game Over.
 */
export function createUI({
  initialSettings,
  initialStats,
  onSelectMode,
  onPlay,
  onPause,
  onResume,
  onRestart,
  onMenu,
  onSettingsChange,
  onVolumePreview,
}) {
  const el = {
    pauseBtn: document.getElementById('pause-btn'),
    countdownOverlay: document.getElementById('countdown-overlay'),
    countdownValue: document.getElementById('countdown-value'),

    menuOverlay: document.getElementById('menu-overlay'),
    menuSettingsBtn: document.getElementById('menu-settings-btn'),
    familyCards: Array.from(document.querySelectorAll('.family-card[data-family]')),
    familyToggles: Array.from(document.querySelectorAll('[data-family-toggle]')),
    classicActiveModeBadge: document.getElementById('family-badge-classic'),
    modeButtons: Array.from(document.querySelectorAll('.mode-card[data-mode]')),
    modeMetaZen: document.getElementById('mode-meta-zen'),
    modeMetaArcade: document.getElementById('mode-meta-arcade'),
    modeMetaHardcore: document.getElementById('mode-meta-hardcore'),
    playBtn: document.getElementById('play-btn'),

    pauseOverlay: document.getElementById('pause-overlay'),
    pauseTitle: document.getElementById('pause-title'),
    pauseModePill: document.getElementById('pause-mode-pill'),
    settingAudio: document.getElementById('setting-audio'),
    volumeRow: document.getElementById('volume-row'),
    settingVolume: document.getElementById('setting-volume'),
    settingVolumeValue: document.getElementById('setting-volume-value'),
    settingHaptics: document.getElementById('setting-haptics'),
    pauseActions: document.getElementById('pause-actions'),
    resumeBtn: document.getElementById('resume-btn'),
    restartBtn: document.getElementById('restart-btn'),
    pauseMenuBtn: document.getElementById('pause-menu-btn'),
    settingsCloseActions: document.getElementById('settings-close-actions'),
    settingsCloseBtn: document.getElementById('settings-close-btn'),

    gameoverOverlay: document.getElementById('gameover-overlay'),
    gameoverModePill: document.getElementById('gameover-mode-pill'),
    gameoverNewBest: document.getElementById('gameover-new-best'),
    gameoverScore: document.getElementById('gameover-score'),
    gameoverStatsGrid: document.getElementById('gameover-stats-grid'),
    gameoverBest: document.getElementById('gameover-best'),
    gameoverCombo: document.getElementById('gameover-combo'),
    gameoverThirdLabel: document.getElementById('gameover-third-label'),
    gameoverWave: document.getElementById('gameover-wave'),
    gameoverDurationBox: document.getElementById('gameover-duration-box'),
    gameoverDuration: document.getElementById('gameover-duration'),
    retryBtn: document.getElementById('retry-btn'),
    gameoverMenuBtn: document.getElementById('gameover-menu-btn'),
  };

  let settings = { ...initialSettings };
  let stats = { ...initialStats };
  let selectedMode = settings.lastMode || CONFIG.storage.defaultMode;
  let expandedFamily = MODES[selectedMode]?.game || 'classic';
  let menuSettingsOpen = false;
  let lastSnapshot = { phase: 'menu', modeId: selectedMode, resuming: false, resumeStep: 0 };
  let lastCountdownStep = 0;

  function applyThemeTokens() {
    const root = document.documentElement;
    const c = CONFIG.colors;
    root.style.setProperty('--bg-color', c.background);
    root.style.setProperty('--ui-surface', c.uiSurface);
    root.style.setProperty('--ui-scrim', c.uiScrim);
    root.style.setProperty('--ui-border', c.uiBorder);
    root.style.setProperty('--ui-accent', c.uiAccent);
    root.style.setProperty('--ui-accent-secondary', c.uiAccentSecondary);
    root.style.setProperty('--ui-danger', c.uiDanger);
    root.style.setProperty('--ui-success', c.uiSuccess);
    root.style.setProperty('--ui-gold', c.uiGold);
    root.style.setProperty('--pause-bg', c.pauseButtonBg);
    root.style.setProperty('--pause-icon', c.pauseButtonIcon);
  }

  function hydrateModeCopy() {
    for (const [id, mode] of Object.entries(MODES)) {
      const labelEl = document.querySelector(`[data-mode-label="${id}"]`);
      const subtitleEl = document.querySelector(`[data-mode-subtitle="${id}"]`);
      if (labelEl) labelEl.textContent = mode.label;
      if (subtitleEl) subtitleEl.textContent = mode.subtitle;
    }
  }

  function formatNumber(n) {
    return Number(n || 0).toLocaleString('it-IT');
  }

  function formatDuration(ms) {
    const totalSec = Math.max(0, Math.floor(Number(ms || 0) / 1000));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${mins}:${String(secs).padStart(2, '0')}`;
  }

  function getActiveFamily() {
    return MODES[selectedMode]?.game || 'classic';
  }

  function renderFamilyAccordion() {
    const activeFamily = getActiveFamily();

    for (const card of el.familyCards) {
      const familyId = card.dataset.family;
      const isExpanded = familyId === expandedFamily;
      const isActive = familyId === activeFamily;
      card.classList.toggle('is-expanded', isExpanded);
      card.classList.toggle('is-active', isActive);

      const toggleBtn = card.querySelector('[data-family-toggle]');
      if (toggleBtn) {
        toggleBtn.setAttribute('aria-expanded', String(isExpanded));
      }
      const body = card.querySelector('.family-body');
      if (body) {
        body.hidden = !isExpanded;
      }
    }

    if (el.classicActiveModeBadge) {
      const mode = MODES[selectedMode];
      if (mode && mode.game === 'classic') {
        el.classicActiveModeBadge.textContent = mode.label;
        el.classicActiveModeBadge.dataset.mode = mode.id;
        el.classicActiveModeBadge.hidden = false;
      } else {
        el.classicActiveModeBadge.hidden = true;
      }
    }
  }

  function renderModeSelection() {
    for (const btn of el.modeButtons) {
      const isSelected = btn.dataset.mode === selectedMode;
      btn.setAttribute('aria-checked', String(isSelected));
    }
    renderFamilyAccordion();
  }

  function renderMenuStats() {
    if (el.modeMetaArcade) {
      if (stats.arcadeBestScore > 0) {
        el.modeMetaArcade.textContent = `Best: ${formatNumber(stats.arcadeBestScore)}`;
        el.modeMetaArcade.hidden = false;
      } else {
        el.modeMetaArcade.hidden = true;
      }
    }

    if (el.modeMetaHardcore) {
      if (stats.hardcoreBestScore > 0) {
        el.modeMetaHardcore.textContent = `Best: ${formatNumber(stats.hardcoreBestScore)}`;
        el.modeMetaHardcore.hidden = false;
      } else {
        el.modeMetaHardcore.hidden = true;
      }
    }

    if (el.modeMetaZen) {
      if (stats.zenBestCombo > 0) {
        el.modeMetaZen.textContent = `Max combo: ${stats.zenBestCombo}x`;
        el.modeMetaZen.hidden = false;
      } else {
        el.modeMetaZen.hidden = true;
      }
    }
  }

  function renderSettingsControls() {
    const volPct = Math.round(settings.masterVolume * 100);
    el.settingAudio?.setAttribute('aria-checked', String(Boolean(settings.audioEnabled)));
    el.settingHaptics?.setAttribute('aria-checked', String(Boolean(settings.hapticsEnabled)));

    if (el.settingVolume) {
      el.settingVolume.value = String(volPct);
      el.settingVolume.disabled = !settings.audioEnabled;
    }
    if (el.settingVolumeValue) {
      el.settingVolumeValue.textContent = `${volPct}%`;
    }
    el.volumeRow?.classList.toggle('is-disabled', !settings.audioEnabled);
  }

  function renderCountdown(step) {
    if (!el.countdownValue) return;
    el.countdownValue.textContent = String(step);
    if (step !== lastCountdownStep) {
      // Riavvia la micro-animazione pop a ogni cifra del countdown
      el.countdownValue.style.animation = 'none';
      void el.countdownValue.offsetWidth;
      el.countdownValue.style.animation = '';
      lastCountdownStep = step;
    }
  }

  function renderOverlays() {
    const { phase, modeId, resuming, resumeStep } = lastSnapshot;
    const isMenu = phase === 'menu';
    const isPlaying = phase === 'playing';
    const isPaused = phase === 'paused';
    const isGameOver = phase === 'gameover';

    if (el.pauseBtn) {
      el.pauseBtn.hidden = !isPlaying;
    }

    if (el.countdownOverlay) {
      const showCountdown = isPaused && resuming && resumeStep > 0;
      el.countdownOverlay.hidden = !showCountdown;
      if (showCountdown) {
        renderCountdown(resumeStep);
      } else {
        lastCountdownStep = 0;
      }
    }

    if (el.menuOverlay) {
      el.menuOverlay.hidden = !isMenu || menuSettingsOpen;
    }

    const showPauseModal = (isPaused && !resuming) || (isMenu && menuSettingsOpen);
    if (el.pauseOverlay) {
      el.pauseOverlay.hidden = !showPauseModal;
    }

    if (showPauseModal) {
      const fromMenu = isMenu && menuSettingsOpen;
      if (el.pauseTitle) {
        el.pauseTitle.textContent = fromMenu ? 'Impostazioni' : 'Pausa';
      }
      if (el.pauseModePill) {
        const mode = MODES[modeId];
        el.pauseModePill.textContent = mode ? mode.label : modeId;
        el.pauseModePill.dataset.mode = modeId;
        el.pauseModePill.hidden = fromMenu;
      }
      if (el.pauseActions) {
        el.pauseActions.hidden = fromMenu;
      }
      if (el.settingsCloseActions) {
        el.settingsCloseActions.hidden = !fromMenu;
      }
    }

    if (el.gameoverOverlay) {
      el.gameoverOverlay.hidden = !isGameOver;
    }
  }

  // ---------- binding eventi ----------

  for (const toggleBtn of el.familyToggles) {
    toggleBtn.addEventListener('click', () => {
      if (toggleBtn.disabled) return;
      const familyId = toggleBtn.dataset.familyToggle;
      if (!familyId) return;

      // Se la famiglia ha modalità registrate e non è quella attiva, attiva la prima (o mantiene l'ultima scelta)
      const familyModes = Object.values(MODES).filter((m) => (m.game || 'classic') === familyId);
      if (familyModes.length === 0) return;

      if (getActiveFamily() !== familyId) {
        selectedMode = familyModes[0].id;
        expandedFamily = familyId;
        renderModeSelection();
        onSelectMode?.(selectedMode);
        return;
      }

      // Toggle espansione/chiusura della card famiglia corrente
      expandedFamily = expandedFamily === familyId ? null : familyId;
      renderFamilyAccordion();
    });
  }

  for (const btn of el.modeButtons) {
    btn.addEventListener('click', () => {
      const nextMode = btn.dataset.mode;
      if (!nextMode || !MODES[nextMode]) return;
      selectedMode = nextMode;
      expandedFamily = MODES[nextMode].game || 'classic';
      renderModeSelection();
      onSelectMode?.(nextMode);
    });
  }

  el.playBtn?.addEventListener('click', () => {
    menuSettingsOpen = false;
    onPlay?.(selectedMode);
  });

  el.menuSettingsBtn?.addEventListener('click', () => {
    menuSettingsOpen = true;
    renderOverlays();
  });

  el.settingsCloseBtn?.addEventListener('click', () => {
    menuSettingsOpen = false;
    renderOverlays();
  });

  el.pauseBtn?.addEventListener('click', () => {
    onPause?.();
  });

  el.resumeBtn?.addEventListener('click', () => {
    onResume?.();
  });

  el.restartBtn?.addEventListener('click', () => {
    onRestart?.();
  });

  el.pauseMenuBtn?.addEventListener('click', () => {
    menuSettingsOpen = false;
    onMenu?.();
  });

  el.retryBtn?.addEventListener('click', () => {
    onRestart?.();
  });

  el.gameoverMenuBtn?.addEventListener('click', () => {
    menuSettingsOpen = false;
    onMenu?.();
  });

  el.settingAudio?.addEventListener('click', () => {
    settings = { ...settings, audioEnabled: !settings.audioEnabled };
    renderSettingsControls();
    onSettingsChange?.({ audioEnabled: settings.audioEnabled });
    if (settings.audioEnabled) {
      onVolumePreview?.();
    }
  });

  el.settingVolume?.addEventListener('input', () => {
    const nextVol = Math.max(0, Math.min(1, Number(el.settingVolume.value) / 100));
    settings = { ...settings, masterVolume: nextVol };
    if (el.settingVolumeValue) {
      el.settingVolumeValue.textContent = `${Math.round(nextVol * 100)}%`;
    }
    onSettingsChange?.({ masterVolume: nextVol });
  });

  el.settingVolume?.addEventListener('change', () => {
    onVolumePreview?.();
  });

  el.settingHaptics?.addEventListener('click', () => {
    settings = { ...settings, hapticsEnabled: !settings.hapticsEnabled };
    renderSettingsControls();
    onSettingsChange?.({ hapticsEnabled: settings.hapticsEnabled });
  });

  // ---------- inizializzazione ----------

  applyThemeTokens();
  hydrateModeCopy();
  renderModeSelection();
  renderMenuStats();
  renderSettingsControls();
  renderOverlays();

  return {
    syncPhase(snapshot) {
      lastSnapshot = snapshot;
      if (snapshot.phase !== 'menu') {
        menuSettingsOpen = false;
      }
      renderOverlays();
    },

    syncStats(nextStats) {
      stats = { ...nextStats };
      renderMenuStats();
    },

    syncSettings(nextSettings) {
      settings = { ...nextSettings };
      if (nextSettings.lastMode && MODES[nextSettings.lastMode]) {
        selectedMode = nextSettings.lastMode;
        expandedFamily = MODES[selectedMode].game || 'classic';
        renderModeSelection();
      }
      renderSettingsControls();
    },

    showGameOver({
      modeId = 'arcade',
      score,
      maxCombo,
      wave,
      rampProgress = 0,
      isAtCap = false,
      elapsedMs = 0,
      bestScore,
      isNewBest,
    }) {
      const mode = MODES[modeId];
      const isHardcore = modeId === 'hardcore';

      if (el.gameoverModePill) {
        el.gameoverModePill.textContent = mode ? mode.label : modeId;
        el.gameoverModePill.dataset.mode = modeId;
      }
      if (el.gameoverScore) el.gameoverScore.textContent = formatNumber(score);
      if (el.gameoverBest) el.gameoverBest.textContent = formatNumber(bestScore);
      if (el.gameoverCombo) el.gameoverCombo.textContent = `${maxCombo}x`;

      if (isHardcore) {
        const pct = Math.min(99, Math.round(Math.max(0, Math.min(1, rampProgress)) * 100));
        if (el.gameoverThirdLabel) el.gameoverThirdLabel.textContent = 'Intensità';
        if (el.gameoverWave) el.gameoverWave.textContent = isAtCap ? 'MAX' : `${pct}%`;
        if (el.gameoverDuration) el.gameoverDuration.textContent = formatDuration(elapsedMs);
        if (el.gameoverDurationBox) el.gameoverDurationBox.hidden = false;
        el.gameoverStatsGrid?.classList.add('stats-grid-four');
      } else {
        if (el.gameoverThirdLabel) el.gameoverThirdLabel.textContent = 'Onda';
        if (el.gameoverWave) el.gameoverWave.textContent = String(wave);
        if (el.gameoverDurationBox) el.gameoverDurationBox.hidden = true;
        el.gameoverStatsGrid?.classList.remove('stats-grid-four');
      }

      if (el.gameoverNewBest) el.gameoverNewBest.hidden = !isNewBest;
    },

    isMenuSettingsOpen() {
      return menuSettingsOpen;
    },

    closeMenuSettings() {
      if (!menuSettingsOpen) return;
      menuSettingsOpen = false;
      renderOverlays();
    },
  };
}
