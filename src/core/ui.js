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
    cardDock: document.getElementById('card-dock'),
    cardDockTooltip: document.getElementById('card-dock-tooltip'),
    cardDockTooltipTitle: document.getElementById('card-dock-tooltip-title'),
    cardDockTooltipBadge: document.getElementById('card-dock-tooltip-badge'),
    cardDockTooltipDesc: document.getElementById('card-dock-tooltip-desc'),
    cardDockPrompt: document.getElementById('card-dock-prompt'),
    cardDockList: document.getElementById('card-dock-list'),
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
  let cardOfferMeta = { urgent: false, replaced: false, nudge: false };
  let activeDockPress = null;
  let lastSnapshot = { phase: 'menu', modeId: selectedMode, resuming: false, resumeStep: 0 };
  let lastCountdownStep = 0;

  const CARD_LONG_PRESS_MS = 260;
  const CARD_PRESS_MOVE_TOLERANCE_PX = 18;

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
      return '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="3.8" fill="currentColor" fill-opacity="0.22"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1"/></svg>';
    }
    if (card.special === 'prism') {
      return '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><polygon points="12 2.5 20 7.2 20 16.8 12 21.5 4 16.8 4 7.2"/><polygon points="12 7.2 16 12 12 16.8 8 12" fill="currentColor" fill-opacity="0.32"/></svg>';
    }
    if (card.special === 'beam') {
      return '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="12" x2="21" y2="12"/><polyline points="16.5 7.5 21 12 16.5 16.5"/><polyline points="7.5 7.5 3 12 7.5 16.5"/></svg>';
    }
    if (card.special === 'spark') {
      return '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="13.5 2.5 4.5 13.5 11.2 13.5 10.5 21.5 19.5 10.5 12.8 10.5 13.5 2.5" fill="currentColor" fill-opacity="0.22"/></svg>';
    }
    if (card.action === 'converge') {
      return '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2.8" fill="currentColor"/><path d="M4 4l4.8 4.8M8.8 5.4v3.4H5.4M20 4l-4.8 4.8M15.2 5.4v3.4h3.4M4 20l4.8-4.8M8.8 18.6v-3.4H5.4M20 20l-4.8-4.8M15.2 18.6v-3.4h3.4"/></svg>';
    }
    if (card.action === 'magnet') {
      return '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M6 5v7a6 6 0 0 0 12 0V5"/><path d="M9.5 5v7a2.5 2.5 0 0 0 5 0V5"/><line x1="6" y1="5" x2="9.5" y2="5"/><line x1="14.5" y1="5" x2="18" y2="5"/><line x1="6" y1="8.5" x2="9.5" y2="8.5"/><line x1="14.5" y1="8.5" x2="18" y2="8.5"/></svg>';
    }
    if (card.buff === 'surge') {
      return '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="5.5 17.5 12 11 18.5 17.5"/><polyline points="5.5 11.5 12 5 18.5 11.5"/></svg>';
    }
    if (card.buff === 'impact') {
      return '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="2" fill="currentColor"/><line x1="12" y1="2.5" x2="12" y2="5.5"/><line x1="12" y1="18.5" x2="12" y2="21.5"/><line x1="2.5" y1="12" x2="5.5" y2="12"/><line x1="18.5" y1="12" x2="21.5" y2="12"/></svg>';
    }
    // Riserva (+4 Mosse)
    return '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="8.5" fill="currentColor" fill-opacity="0.14"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>';
  }

  function formatCardMovesBadge(card) {
    if (typeof card.moves === 'number' && card.moves > 0) {
      return `+${card.moves}`;
    }
    return card.badge || '';
  }

  function hideCardTooltip() {
    if (el.cardDockTooltip) {
      el.cardDockTooltip.hidden = true;
    }
  }

  function showCardTooltip(card) {
    if (!el.cardDockTooltip || !card) return;
    if (card.accent) {
      el.cardDockTooltip.style.setProperty('--card-accent', card.accent);
    }
    if (el.cardDockTooltipTitle) {
      el.cardDockTooltipTitle.textContent = card.title || '';
    }
    if (el.cardDockTooltipBadge) {
      el.cardDockTooltipBadge.textContent = card.badge || formatCardMovesBadge(card);
    }
    if (el.cardDockTooltipDesc) {
      el.cardDockTooltipDesc.textContent = card.desc || '';
    }
    el.cardDockTooltip.hidden = false;
  }

  function cancelDockPress() {
    if (activeDockPress) {
      clearTimeout(activeDockPress.timerId);
      activeDockPress.btn.classList.remove('is-pressing', 'is-inspecting');
      activeDockPress = null;
    }
    hideCardTooltip();
  }

  function restartCssAnimation(node, className) {
    if (!node) return;
    node.classList.remove(className);
    void node.offsetWidth;
    node.classList.add(className);
  }

  function bindDockCardInteraction(btn, card) {
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });

    btn.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      cancelDockPress();

      try {
        btn.setPointerCapture?.(e.pointerId);
      } catch (_err) {
        // Ignora eventuali browser che non supportano capture su pointer sintetici
      }

      btn.classList.add('is-pressing');
      const press = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        card,
        btn,
        longPressTriggered: false,
        movedAway: false,
        timerId: null,
      };

      // Pressione prolungata (~260ms): mostra anteprima dettagliata senza attivare la carta al rilascio
      press.timerId = setTimeout(() => {
        if (activeDockPress !== press || press.movedAway) return;
        press.longPressTriggered = true;
        press.btn.classList.add('is-inspecting');
        showCardTooltip(press.card);
      }, CARD_LONG_PRESS_MS);

      activeDockPress = press;
    });

    btn.addEventListener('pointermove', (e) => {
      if (!activeDockPress || activeDockPress.pointerId !== e.pointerId) return;
      if (activeDockPress.longPressTriggered || activeDockPress.movedAway) return;

      const dist = Math.hypot(
        e.clientX - activeDockPress.startX,
        e.clientY - activeDockPress.startY
      );
      if (dist > CARD_PRESS_MOVE_TOLERANCE_PX) {
        activeDockPress.movedAway = true;
        clearTimeout(activeDockPress.timerId);
        activeDockPress.btn.classList.remove('is-pressing');
      }
    });

    btn.addEventListener('pointerup', (e) => {
      if (!activeDockPress || activeDockPress.pointerId !== e.pointerId) return;
      const press = activeDockPress;
      try {
        if (btn.hasPointerCapture?.(e.pointerId)) {
          btn.releasePointerCapture(e.pointerId);
        }
      } catch (_err) {
        // Safe fallback
      }

      cancelDockPress();

      // Tap breve pulito -> attiva subito; rilascio dopo long-press -> chiude solo il tooltip
      if (!press.longPressTriggered && !press.movedAway) {
        onChooseCard?.(press.card.id);
      }
    });

    const abortPress = (e) => {
      if (activeDockPress && activeDockPress.pointerId === e.pointerId) {
        cancelDockPress();
      }
    };
    btn.addEventListener('pointercancel', abortPress);
    btn.addEventListener('lostpointercapture', abortPress);

    // Accessibilità tastiera (Enter/Space genera click con detail === 0)
    btn.addEventListener('click', (e) => {
      if (e.detail === 0) {
        onChooseCard?.(card.id);
      }
    });
  }

  function renderCardDock({ rebuildButtons = true } = {}) {
    if (!el.cardDock || !el.cardDockList) return;

    const hasCards = Array.isArray(pendingCards) && pendingCards.length > 0;
    const isUrgent = Boolean(hasCards && cardOfferMeta.urgent);

    el.cardDock.classList.toggle('is-urgent', isUrgent);
    if (el.cardDockPrompt) {
      el.cardDockPrompt.hidden = !isUrgent;
    }

    if (!hasCards) {
      cancelDockPress();
      el.cardDockList.innerHTML = '';
      el.cardDockList.classList.remove('is-refreshed');
      el.cardDock.classList.remove('is-nudged');
      return;
    }

    if (rebuildButtons) {
      cancelDockPress();
      el.cardDockList.innerHTML = '';

      for (const card of pendingCards) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'card-dock-btn';
        btn.dataset.cardId = card.id;
        if (card.accent) {
          btn.style.setProperty('--card-accent', card.accent);
        }
        const movesShort = formatCardMovesBadge(card);
        btn.setAttribute(
          'aria-label',
          `${card.title} (${card.badge || movesShort}) · tieni premuto per dettagli`
        );
        btn.innerHTML = `
          <span class="card-dock-icon" aria-hidden="true">${getCardIconSvg(card)}</span>
          <span class="card-dock-moves" aria-hidden="true"></span>
        `;
        const movesEl = btn.querySelector('.card-dock-moves');
        if (movesEl) {
          movesEl.textContent = movesShort;
          movesEl.hidden = !movesShort;
        }
        bindDockCardInteraction(btn, card);
        el.cardDockList.appendChild(btn);
      }

      if (cardOfferMeta.replaced) {
        restartCssAnimation(el.cardDockList, 'is-refreshed');
      } else {
        el.cardDockList.classList.remove('is-refreshed');
      }
    }

    if (cardOfferMeta.nudge) {
      restartCssAnimation(el.cardDock, 'is-nudged');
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
      el.pauseBtn.hidden = !isPlaying;
    }

    if (el.cardDock) {
      el.cardDock.hidden = !showCards;
      if (!showCards) {
        cancelDockPress();
      }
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

  el.cardDock?.addEventListener('contextmenu', (e) => {
    e.preventDefault();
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

    showCardChoices(cards, meta = null) {
      const nextCards = Array.isArray(cards) && cards.length > 0 ? cards : null;
      const prevSig = pendingCards ? pendingCards.map((c) => c.id).join('|') : '';
      const nextSig = nextCards ? nextCards.map((c) => c.id).join('|') : '';
      const replaced = Boolean(meta?.replaced);
      const rebuildButtons = replaced || prevSig !== nextSig;

      pendingCards = nextCards;
      cardOfferMeta = {
        urgent: Boolean(meta?.urgent),
        replaced,
        nudge: Boolean(meta?.nudge),
      };

      renderCardDock({ rebuildButtons });
      renderOverlays();
    },

    closeMenuSettings() {
      if (!menuSettingsOpen) return;
      menuSettingsOpen = false;
      renderOverlays();
    },
  };
}
