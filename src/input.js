/**
 * Gestione multi-touch reale tramite Pointer Events e pointerId.
 *
 * Coordinate:
 * Il renderer applica ctx.setTransform(dpr, 0, 0, dpr, 0, 0), quindi tutto il mondo
 * di gioco e il disegno lavorano in pixel CSS logici.
 * La conversione clientX/clientY -> (x, y) sottrae rect.left/rect.top senza moltiplicare
 * per dpr, mantenendo allineamento 1:1 con il canvas anche dopo resize o safe-area.
 */
export function createInput(canvas, { onPointerDown, onPointerMove, onPointerUp } = {}) {
  const activePointers = new Map();
  let rect = canvas.getBoundingClientRect();

  function updateBounds() {
    rect = canvas.getBoundingClientRect();
  }

  function toLogicalCoords(event) {
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  }

  function handlePointerDown(event) {
    // Evita scroll/zoom/selezione residua su browser mobile
    event.preventDefault();

    // Ignora click destro/centrale su desktop mantenendo il supporto a tutti i tocchi mobile
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return;
    }

    const { x, y } = toLogicalCoords(event);
    // Clock unico condiviso con game-loop per timing e tolleranza double-tap
    const time = performance.now();

    const pointer = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startX: x,
      startY: y,
      startTime: time,
      prevX: x,
      prevY: y,
      prevTime: time,
      x,
      y,
      time,
      dx: 0,
      dy: 0,
    };

    activePointers.set(event.pointerId, pointer);
    onPointerDown?.({ ...pointer });
  }

  function handlePointerMove(event) {
    const tracked = activePointers.get(event.pointerId);
    if (!tracked) {
      return;
    }

    event.preventDefault();

    const { x, y } = toLogicalCoords(event);
    const time = performance.now();

    const prevX = tracked.x;
    const prevY = tracked.y;
    const prevTime = tracked.time;

    tracked.prevX = prevX;
    tracked.prevY = prevY;
    tracked.prevTime = prevTime;
    tracked.x = x;
    tracked.y = y;
    tracked.time = time;
    tracked.dx = x - prevX;
    tracked.dy = y - prevY;

    onPointerMove?.({ ...tracked });
  }

  function handlePointerRelease(event) {
    const tracked = activePointers.get(event.pointerId);
    if (!tracked) {
      return;
    }

    const { x, y } = toLogicalCoords(event);
    const time = performance.now();
    const prevX = tracked.x;
    const prevY = tracked.y;
    const prevTime = tracked.time;
    activePointers.delete(event.pointerId);

    onPointerUp?.({
      ...tracked,
      prevX,
      prevY,
      prevTime,
      x,
      y,
      time,
      dx: x - prevX,
      dy: y - prevY,
    });
  }

  function preventContextMenu(event) {
    event.preventDefault();
  }

  canvas.addEventListener('pointerdown', handlePointerDown, { passive: false });
  window.addEventListener('pointermove', handlePointerMove, { passive: false });
  window.addEventListener('pointerup', handlePointerRelease);
  window.addEventListener('pointercancel', handlePointerRelease);
  canvas.addEventListener('contextmenu', preventContextMenu);

  return {
    updateBounds,
    getActivePointers() {
      return activePointers;
    },
    destroy() {
      canvas.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerRelease);
      window.removeEventListener('pointercancel', handlePointerRelease);
      canvas.removeEventListener('contextmenu', preventContextMenu);
      activePointers.clear();
    },
  };
}
