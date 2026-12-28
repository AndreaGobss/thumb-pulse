import { createAudio } from './audio.js';
import { CONFIG } from './config.js';
import { createEffects } from './effects.js';
import { createGameLoop } from './game-loop.js';
import { createHud } from './hud.js';
import { createInput } from './input.js';
import { createPatternGenerator } from './patterns.js';
import { createRenderer } from './renderer.js';
import { createStorage } from './storage.js';
import { createUI } from './ui.js';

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
  const renderer = createRenderer(canvas, { effects, hud });
  const patternGenerator = createPatternGenerator(initialSettings.lastMode);
  const audio = createAudio(initialSettings);

  let ui = null;

  const gameLoop = createGameLoop({
    renderer,
    patternGenerator,
    audio,
    effects,
    initialModeId: initialSettings.lastMode,
    initialHapticsEnabled: initialSettings.hapticsEnabled,
    onPhaseChange(snapshot) {
      ui?.syncPhase(snapshot);
    },
    onGameOver({ modeId, score, maxCombo, wave, rampProgress, isAtCap, elapsedMs }) {
      const isHardcore = modeId === 'hardcore';
      const { isNewBest, stats } = isHardcore
        ? storage.recordHardcoreResult({ score, maxCombo })
        : storage.recordArcadeResult({ score, maxCombo });
      ui?.syncStats(stats);
      ui?.showGameOver({
        modeId,
        score,
        maxCombo,
        wave,
        rampProgress,
        isAtCap,
        elapsedMs,
        bestScore: isHardcore ? stats.hardcoreBestScore : stats.arcadeBestScore,
        isNewBest,
      });
    },
    onZenSessionEnd({ maxCombo }) {
      const stats = storage.recordZenCombo(maxCombo);
      ui?.syncStats(stats);
    },
  });

  ui = createUI({
    initialSettings,
    initialStats,
    onSelectMode(modeId) {
      const next = storage.updateSettings({ lastMode: modeId });
      gameLoop.setMode(next.lastMode);
    },
    onPlay(modeId) {
      audio.unlock();
      storage.updateSettings({ lastMode: modeId });
      gameLoop.startGame(modeId);
    },
    onPause() {
      gameLoop.pause();
    },
    onResume() {
      audio.unlock();
      gameLoop.resume();
    },
    onRestart() {
      audio.unlock();
      gameLoop.restart();
    },
    onMenu() {
      gameLoop.returnToMenu();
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
        gameLoop.setHapticsEnabled(next.hapticsEnabled);
        if (next.hapticsEnabled && navigator.vibrate) {
          navigator.vibrate(CONFIG.haptics.hitDurationMs);
        }
      }
    },
    onVolumePreview() {
      audio.unlock();
      audio.playUiTick(false);
    },
  });

  const input = createInput(canvas, {
    onPointerDown(pointer) {
      gameLoop.handlePointerDown(pointer);
    },
    onPointerMove(pointer) {
      gameLoop.handlePointerMove(pointer);
    },
    onPointerUp(pointer) {
      gameLoop.handlePointerUp(pointer);
    },
  });

  function handleResize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const safeAreaTop = readSafeAreaTopPx();

    renderer.resize(rect.width, rect.height, dpr, safeAreaTop);
    input.updateBounds();
    gameLoop.renderCurrentFrame();
  }

  handleResize();

  window.addEventListener('resize', handleResize);
  window.addEventListener('orientationchange', handleResize);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', handleResize);
  }

  // Auto-pausa su cambio tab/app o perdita focus durante il gioco
  if (CONFIG.loop.autoPauseOnBackground) {
    const autoPause = () => {
      const snap = gameLoop.getSnapshot();
      if (snap.phase === 'playing' || (snap.phase === 'paused' && snap.resuming)) {
        gameLoop.pause();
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
    const snap = gameLoop.getSnapshot();
    if (snap.phase === 'playing') {
      gameLoop.pause();
    } else if (snap.phase === 'paused' && !snap.resuming) {
      gameLoop.resume();
    } else if (snap.phase === 'menu' && ui.isMenuSettingsOpen()) {
      ui.closeMenuSettings();
    }
  });

  ui.syncPhase(gameLoop.getSnapshot());
}

bootstrap();
