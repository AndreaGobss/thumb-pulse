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
  onChooseCard,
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
    linkActiveModeBadge: document.getElementById('family-badge-link-clear'),
    modeButtons: Array.from(document.querySelectorAll('.mode-card[data-mode]')),
    modeMetaZen: document.getElementById('mode-meta-zen'),
    modeMetaArcade: document.getElementById('mode-meta-arcade'),
    modeMetaHardcore: document.getElementById('mode-meta-hardcore'),
    modeMetaLinkFlow: document.getElementById('mode-meta-linkFlow'),
    modeMetaLinkClear: document.getElementById('mode-meta-linkClear'),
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
    cardChoiceOverlay: document.getElementById('card-choice-overlay'),
    cardChoiceList: document.getElementById('card-choice-list'),
    gameoverModePill: document.getElementById('gameover-mode-pill'),
    gameoverNewBest: document.getElementById('gameover-new-best'),
    gameoverScore: document.getElementById('gameover-score'),
    gameoverStatsGrid: document.getElementById('gameover-stats-grid'),
    gameoverBest: document.getElementById('gameover-best'),
    gameoverSecondLabel: document.querySelector('#gameover-combo')?.previousElementSibling || null,
    gameoverCombo: document.getElementById('gameover-combo'),
    gameoverThirdLabel: document.getElementById('gameover-third-label'),
    gameoverWave: document.getElementById('gameover-wave'),
    gameoverDurationBox: document.getElementById('gameover-duration-box'),
    gameoverFourthLabel: document.querySelector('#gameover-duration')?.previousElementSibling || null,
    gameoverDuration: document.getElementById('gameover-duration'),
    retryBtn: document.getElementById('retry-btn'),
    gameoverMenuBtn: document.getElementById('gameover-menu-btn'),
  };

  let settings = { ...initialSettings };
  let stats = { ...initialStats };
  let selectedMode = CONFIG.storage.defaultMode;
  // All'avvio entrambe le famiglie partono chiuse e pulite (nessun ripristino da storage)
  let expandedFamily = null;
  let menuSettingsOpen = false;
  let pendingCards = null;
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

    if (el.linkActiveModeBadge) {
      const mode = MODES[selectedMode];
      if (mode && mode.game === 'link-clear') {
        el.linkActiveModeBadge.textContent = mode.label;
        el.linkActiveModeBadge.dataset.mode = mode.id;
        el.linkActiveModeBadge.hidden = false;
      } else {
        el.linkActiveModeBadge.hidden = true;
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

    const linkFlowStats = stats.modes?.linkFlow;
    if (el.modeMetaLinkFlow) {
      if (linkFlowStats && linkFlowStats.bestScore > 0) {
        el.modeMetaLinkFlow.textContent = `Best: ${formatNumber(linkFlowStats.bestScore)}`;
        el.modeMetaLinkFlow.hidden = false;
      } else {
        el.modeMetaLinkFlow.hidden = true;
      }
    }

    const linkClearStats = stats.modes?.linkClear;
    if (el.modeMetaLinkClear) {
      if (linkClearStats && linkClearStats.bestScore > 0) {
        const boardSuffix = linkClearStats.bestBoard > 1 ? ` · B${linkClearStats.bestBoard}` : '';
        el.modeMetaLinkClear.textContent = `Best: ${formatNumber(linkClearStats.bestScore)}${boardSuffix}`;
        el.modeMetaLinkClear.hidden = false;
      } else {
        el.modeMetaLinkClear.hidden = true;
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

  function getCardIconSvg(card) {
    if (card.special === 'nova') {
      return '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.2 2.2M16.9 16.9l2.2 2.2M19.1 4.9l-2.2 2.2M7.1 16.9l-2.2 2.2"/></svg>';
    }
    if (card.special === 'prism') {
      return '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><polygon points="12 2 20 7 20 17 12 22 4 17 4 7"/><polygon points="12 7 16 12 12 17 8 12" fill="currentColor" fill-opacity="0.35"/></svg>';
    }
    if (card.special === 'beam') {
      return '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="12" x2="21" y2="12"/><polyline points="16 7 21 12 16 17"/><polyline points="8 7 3 12 8 17"/></svg>';
    }
    if (card.perk === 'overclock') {
      return '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>';
    }
    if (card.perk === 'resonance') {
      return '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="7" stroke-dasharray="3 3"/><circle cx="12" cy="12" r="10" stroke-opacity="0.5"/></svg>';
    }
    // Riserva (+4 Mosse)
    return '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>';
  }

  function renderCardChoices() {
    if (!el.cardChoiceList) return;
    el.cardChoiceList.innerHTML = '';
    if (!Array.isArray(pendingCards) || pendingCards.length === 0) {
      return;
    }

    for (const card of pendingCards) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tactical-card';
      if (card.accent) {
        btn.style.setProperty('--card-accent', card.accent);
      }
      btn.innerHTML = `
        <span class="tactical-card-icon" aria-hidden="true">${getCardIconSvg(card)}</span>
        <span class="tactical-card-copy">
          <span class="tactical-card-top">
            <span class="tactical-card-title"></span>
            <span class="tactical-card-badge"></span>
          </span>
          <span class="tactical-card-desc"></span>
        </span>
      `;
      btn.querySelector('.tactical-card-title').textContent = card.title;
      btn.querySelector('.tactical-card-badge').textContent = card.badge || `+${card.moves} Mosse`;
      btn.querySelector('.tactical-card-desc').textContent = card.desc;
      btn.addEventListener('click', () => {
        onChooseCard?.(card.id);
      });
      el.cardChoiceList.appendChild(btn);
    }
  }

  function renderOverlays() {
    const { phase, modeId, resuming, resumeStep } = lastSnapshot;
    const isMenu = phase === 'menu';
    const isPlaying = phase === 'playing';
    const isPaused = phase === 'paused';
    const isGameOver = phase === 'gameover';
    const showCards = isPlaying && Array.isArray(pendingCards) && pendingCards.length > 0;

    if (el.pauseBtn) {
      el.pauseBtn.hidden = !isPlaying || showCards;
    }

    if (el.cardChoiceOverlay) {
      el.cardChoiceOverlay.hidden = !showCards;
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
      renderSettingsControls();
    },

    showGameOver({
      modeId = 'arcade',
      score,
      maxCombo,
      bestChain = 0,
      recharges = 0,
      boardLevel = 1,
      remainingNodes = 0,
      movesUsed = 0,
      wave,
      rampProgress = 0,
      isAtCap = false,
      elapsedMs = 0,
      bestScore,
      isNewBest,
    }) {
      const mode = MODES[modeId];
      const isHardcore = modeId === 'hardcore';
      const isLinkClearMode = modeId === 'linkClear';
      const isLinkFamily = mode?.game === 'link-clear';

      if (el.gameoverModePill) {
        el.gameoverModePill.textContent = isLinkFamily
          ? `LinkClear · ${mode.label}`
          : mode
            ? mode.label
            : modeId;
        el.gameoverModePill.dataset.mode = modeId;
      }
      if (el.gameoverScore) el.gameoverScore.textContent = formatNumber(score);
      if (el.gameoverBest) el.gameoverBest.textContent = formatNumber(bestScore);

      if (isLinkClearMode) {
        if (el.gameoverSecondLabel) el.gameoverSecondLabel.textContent = 'Board';
        if (el.gameoverCombo) el.gameoverCombo.textContent = String(boardLevel);
        if (el.gameoverThirdLabel) el.gameoverThirdLabel.textContent = 'Rimasti';
        if (el.gameoverWave) el.gameoverWave.textContent = String(remainingNodes);
        if (el.gameoverFourthLabel) el.gameoverFourthLabel.textContent = 'Catena Max';
        if (el.gameoverDuration) el.gameoverDuration.textContent = String(bestChain);
        if (el.gameoverDurationBox) el.gameoverDurationBox.hidden = false;
        el.gameoverStatsGrid?.classList.add('stats-grid-four');
      } else if (isLinkFamily) {
        if (el.gameoverSecondLabel) el.gameoverSecondLabel.textContent = 'Catena Max';
        if (el.gameoverCombo) el.gameoverCombo.textContent = `${bestChain}`;
        if (el.gameoverThirdLabel) el.gameoverThirdLabel.textContent = 'Ricariche';
        if (el.gameoverWave) el.gameoverWave.textContent = String(recharges);
        if (el.gameoverFourthLabel) el.gameoverFourthLabel.textContent = 'Mosse';
        if (el.gameoverDuration) el.gameoverDuration.textContent = String(movesUsed);
        if (el.gameoverDurationBox) el.gameoverDurationBox.hidden = false;
        el.gameoverStatsGrid?.classList.add('stats-grid-four');
      } else if (isHardcore) {
        const pct = Math.min(99, Math.round(Math.max(0, Math.min(1, rampProgress)) * 100));
        if (el.gameoverSecondLabel) el.gameoverSecondLabel.textContent = 'Max Combo';
        if (el.gameoverCombo) el.gameoverCombo.textContent = `${maxCombo}x`;
        if (el.gameoverThirdLabel) el.gameoverThirdLabel.textContent = 'Intensità';
        if (el.gameoverWave) el.gameoverWave.textContent = isAtCap ? 'MAX' : `${pct}%`;
        if (el.gameoverFourthLabel) el.gameoverFourthLabel.textContent = 'Durata';
        if (el.gameoverDuration) el.gameoverDuration.textContent = formatDuration(elapsedMs);
        if (el.gameoverDurationBox) el.gameoverDurationBox.hidden = false;
        el.gameoverStatsGrid?.classList.add('stats-grid-four');
      } else {
        if (el.gameoverSecondLabel) el.gameoverSecondLabel.textContent = 'Max Combo';
        if (el.gameoverCombo) el.gameoverCombo.textContent = `${maxCombo}x`;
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

    showCardChoices(cards) {
      pendingCards = Array.isArray(cards) && cards.length > 0 ? cards : null;
      renderCardChoices();
      renderOverlays();
    },

    closeMenuSettings() {
      if (!menuSettingsOpen) return;
      menuSettingsOpen = false;
      renderOverlays();
    },
  };
}
