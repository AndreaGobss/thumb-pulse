import { createAudio } from './audio.js';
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

  gameLoop.start();
}

bootstrap();
