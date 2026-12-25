/**
 * Gestione multi-touch reale tramite Pointer Events e pointerId.
 *
 * Coordinate:
 * Il renderer applica ctx.setTransform(dpr, 0, 0, dpr, 0, 0), quindi tutto il mondo
 * di gioco e il disegno lavorano in pixel CSS logici.
 * La conversione clientX/clientY -> (x, y) sottrae rect.left/rect.top senza moltiplicare
 * per dpr, mantenendo allineamento 1:1 con il canvas anche dopo resize o safe-area.
 */
export function createInput(canvas, { onPointerDown, onPointerUp } = {}) {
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
      x,
      y,
      time,
    };

    activePointers.set(event.pointerId, pointer);
    onPointerDown?.(pointer);
  }

  function handlePointerRelease(event) {
    if (!activePointers.has(event.pointerId)) {
      return;
    }

    const { x, y } = toLogicalCoords(event);
    const time = performance.now();
    activePointers.delete(event.pointerId);

    onPointerUp?.({
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      x,
      y,
      time,
    });
  }

  function preventContextMenu(event) {
    event.preventDefault();
  }

  canvas.addEventListener('pointerdown', handlePointerDown, { passive: false });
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
      window.removeEventListener('pointerup', handlePointerRelease);
      window.removeEventListener('pointercancel', handlePointerRelease);
      canvas.removeEventListener('contextmenu', preventContextMenu);
      activePointers.clear();
    },
  };
}
