import { createAudio } from './audio.js';
import { CONFIG } from './config.js';
import { createGameLoop } from './game-loop.js';
import { createInput } from './input.js';
import { createPatternGenerator } from './patterns.js';
import { createRenderer } from './renderer.js';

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

  const renderer = createRenderer(canvas);
  const patternGenerator = createPatternGenerator();
  const audio = createAudio();
  const gameLoop = createGameLoop({ renderer, patternGenerator, audio });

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
  }

  handleResize();

  window.addEventListener('resize', handleResize);
  window.addEventListener('orientationchange', handleResize);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', handleResize);
  }

  setupMuteButton(audio);

  gameLoop.start();
}

/**
 * Bottone mute: elemento DOM fuori dal canvas, quindi non interferisce con il multi-touch del gioco.
 * Il click è un gesto utente valido, quindi sblocca anche l'AudioContext.
 */
function setupMuteButton(audio) {
  const button = document.getElementById('mute-btn');
  if (!button || !CONFIG.audio.enabled || !CONFIG.audio.showMuteButton) {
    return;
  }

  button.style.setProperty('--mute-bg', CONFIG.colors.muteButtonBg);
  button.style.setProperty('--mute-icon', CONFIG.colors.muteButtonIcon);
  button.style.setProperty('--mute-icon-muted', CONFIG.colors.muteButtonIconMuted);

  const refresh = () => {
    const muted = audio.isMuted();
    button.setAttribute('aria-pressed', String(muted));
    button.setAttribute('aria-label', muted ? 'Attiva audio' : 'Silenzia audio');
  };

  button.addEventListener('click', () => {
    audio.unlock();
    audio.toggleMuted();
    refresh();
  });

  refresh();
  button.hidden = false;
}

bootstrap();
