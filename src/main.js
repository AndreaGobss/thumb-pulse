import { CONFIG } from './config.js';
import { createAudio } from './core/audio.js';
import { createEffects } from './core/effects.js';
import { createHud } from './core/hud.js';
import { createInput } from './core/input.js';
import { createSession } from './core/session.js';
import { createStage } from './core/stage.js';
import { createStorage } from './core/storage.js';
import { createUI } from './core/ui.js';
import { createClassicEngine } from './games/classic/engine.js';
import { createLinkClearEngine } from './games/link-clear/engine.js';

/**
 * Legge il valore effettivo di safe-area-inset-top esposto in styles.css (--safe-top)
 * per evitare che l'HUD su canvas finisca sotto notch o Dynamic Island.
 */
function readSafeAreaTopPx() {
  const probe = document.createElement('div');
  probe.style.position = 'fixed';
  probe.style.top = '0';
  probe.style.height = 'var(--safe-top)';
  probe.style.pointerEvents = 'none';
  probe.style.visibility = 'hidden';
  document.body.appendChild(probe);

  const height = probe.getBoundingClientRect().height || 0;
  probe.remove();
  return height;
}

function bootstrap() {
  const canvas = document.getElementById('game-canvas');
  if (!canvas) {
    throw new Error('Elemento #game-canvas non trovato nel DOM.');
  }

  const storage = createStorage();
  const initialSettings = storage.getSettings();
  const initialStats = storage.getStats();

  const effects = createEffects();
  const hud = createHud();
  const stage = createStage(canvas, { effects, hud });
  const audio = createAudio(initialSettings);

  let ui = null;
  let limit60HzEnabled = Boolean(initialSettings.limit60Hz);
  let highRefreshDetected = false;
  let resizeFn = null;

  // Registro dei game engine disponibili (Classic + LinkClear)
  const games = {
    classic: createClassicEngine({
      audio,
      effects,
      initialModeId: 'zen',
    }),
    'link-clear': createLinkClearEngine({
      audio,
      effects,
      initialModeId: 'linkFlow',
      onCardOffer(cards, meta) {
        ui?.showCardChoices(cards, meta);
      },
    }),
  };

  const session = createSession({
    stage,
    audio,
    games,
    initialModeId: CONFIG.storage.defaultMode,
    initialHapticsEnabled: initialSettings.hapticsEnabled,
    initialLimit60Hz: limit60HzEnabled,
    onHighRefreshDetected(isHighRefresh) {
      if (highRefreshDetected === isHighRefresh) return;
      highRefreshDetected = isHighRefresh;
      // Su display >75Hz non limitati a 60Hz applica automaticamente highRefreshMaxDpr
      if (!limit60HzEnabled) {
        resizeFn?.();
      }
    },
    onPhaseChange(snapshot) {
      if (snapshot.modeId === 'linkFlow') {
        syncLinkBoardBottom();
      }
      ui?.syncPhase(snapshot);
    },
    onGameOver({
      modeId,
      score,
      maxCombo,
      bestChain = 0,
      recharges = 0,
      boardLevel = 1,
      remainingNodes = 0,
      movesUsed = 0,
      wave = 1,
      rampProgress = 0,
      isAtCap = false,
      elapsedMs = 0,
    }) {
      const { isNewBest, bestScore, stats } = storage.recordModeResult(modeId, {
        score,
        maxCombo,
        bestChain,
        boardLevel,
      });
      ui?.syncStats(stats);
      ui?.showGameOver({
        modeId,
        score,
        maxCombo,
        bestChain,
        recharges,
        boardLevel,
        remainingNodes,
        movesUsed,
        wave,
        rampProgress,
        isAtCap,
        elapsedMs,
        bestScore,
        isNewBest,
      });
    },
    onSessionEnd({ modeId, maxCombo = 0 }) {
      if (modeId === 'zen' && maxCombo > 0) {
        const stats = storage.recordZenCombo(maxCombo);
        ui?.syncStats(stats);
      }
    },
  });

  ui = createUI({
    initialSettings,
    initialStats,
    onSelectMode(modeId) {
      session.setMode(modeId);
    },
    onPlay(modeId) {
      audio.unlock();
      session.startGame(modeId);
    },
    onPause() {
      session.pause();
    },
    onResume() {
      audio.unlock();
      session.resume();
    },
    onRestart() {
      audio.unlock();
      session.restart();
    },
    onMenu() {
      session.returnToMenu();
    },
    onChooseCard(cardId) {
      audio.unlock();
      games['link-clear'].chooseCard(cardId);
    },
    onSettingsChange(partial) {
      audio.unlock();
      const next = storage.updateSettings(partial);
      if (partial.audioEnabled !== undefined) {
        audio.setEnabled(next.audioEnabled);
      }
      if (partial.masterVolume !== undefined) {
        audio.setMasterVolume(next.masterVolume);
      }
      if (partial.hapticsEnabled !== undefined) {
        session.setHapticsEnabled(next.hapticsEnabled);
        if (next.hapticsEnabled && navigator.vibrate) {
          navigator.vibrate(CONFIG.haptics.hitDurationMs);
        }
      }
      if (partial.limit60Hz !== undefined) {
        limit60HzEnabled = Boolean(next.limit60Hz);
        session.setLimit60Hz(limit60HzEnabled);
        resizeFn?.();
      }
    },
    onVolumePreview() {
      audio.unlock();
      audio.playUiTick(false);
    },
    onUiFeedback(accent = false) {
      audio.unlock();
      audio.playUiTick(Boolean(accent));
      if (storage.getSettings().hapticsEnabled && navigator.vibrate) {
        navigator.vibrate(CONFIG.haptics.burstNodeDurationMs);
      }
    },
  });

  const input = createInput(canvas, {
    onPointerDown(pointer) {
      session.handlePointerDown(pointer);
    },
    onPointerMove(pointer) {
      session.handlePointerMove(pointer);
    },
    onPointerUp(pointer) {
      session.handlePointerUp(pointer);
    },
  });

  /** Espone il bordo inferiore effettivo della griglia LinkClear per centrare il #card-dock sotto di essa. */
  function syncLinkBoardBottom() {
    const layout = games['link-clear'].renderer.getLayout(stage.getMetrics());
    const bottomPx = Math.round(layout.boardY + layout.boardH);
    document.documentElement.style.setProperty('--link-board-bottom', `${bottomPx}px`);
  }

  function resolveMaxDpr() {
    if (!limit60HzEnabled && highRefreshDetected) {
      return CONFIG.render.highRefreshMaxDpr || CONFIG.render.maxDpr;
    }
    return CONFIG.render.maxDpr;
  }

  function handleResize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const safeAreaTop = readSafeAreaTopPx();

    stage.resize(rect.width, rect.height, dpr, safeAreaTop, resolveMaxDpr());
    syncLinkBoardBottom();
    input.updateBounds();
    session.renderCurrentFrame();
  }

  resizeFn = handleResize;
  handleResize();

  window.addEventListener('resize', handleResize);
  window.addEventListener('orientationchange', handleResize);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', handleResize);
  }

  // Auto-pausa su cambio tab/app o perdita focus durante il gioco
  if (CONFIG.loop.autoPauseOnBackground) {
    const autoPause = () => {
      const snap = session.getSnapshot();
      if (snap.phase === 'playing' || (snap.phase === 'paused' && snap.resuming)) {
        session.pause();
      }
    };

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        autoPause();
      }
    });
    window.addEventListener('blur', autoPause);
  }

  // Comodità desktop: tasto Escape per pausa/riprendi o chiusura impostazioni
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const snap = session.getSnapshot();
    if (snap.phase === 'playing') {
      session.pause();
    } else if (snap.phase === 'paused' && !snap.resuming) {
      session.resume();
    } else if (snap.phase === 'menu' && ui.isMenuSettingsOpen()) {
      ui.closeMenuSettings();
    }
  });

  ui.syncPhase(session.getSnapshot());
}

bootstrap();
