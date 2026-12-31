import { CONFIG, MODES } from '../config.js';

/**
 * Shell di sessione condivisa tra tutti i giochi/modalità:
 * - macchina a stati (menu | playing | paused | gameover);
 * - clock virtuale basato su `clockOffsetMs` con clamp di `dt`, pausa congelata e countdown al Resume;
 * - gestione centralizzata del loop requestAnimationFrame, haptics e routing degli eventi pointer
 *   verso il game engine registrato per la modalità corrente.
 */
export function createSession({
  stage,
  audio,
  games,
  initialModeId = CONFIG.storage.defaultMode,
  initialHapticsEnabled = CONFIG.haptics.enabled,
  initialLimit60Hz = Boolean(CONFIG.render.limit60HzDefault),
  onPhaseChange,
  onGameOver,
  onSessionEnd,
  onHighRefreshDetected,
}) {
  const initialMode = Object.prototype.hasOwnProperty.call(MODES, initialModeId)
    ? initialModeId
    : CONFIG.storage.defaultMode;

  const sessionState = {
    phase: 'menu', // 'menu' | 'playing' | 'paused' | 'gameover'
    modeId: initialMode,
    resuming: false,
    resumeStep: 0,
  };

  let hapticsEnabled = Boolean(initialHapticsEnabled);
  let limit60Hz = Boolean(initialLimit60Hz);
  let rafId = null;
  let idleTimerId = null;
  let forceNextFrame = false;
  let wokeFromScheduledIdle = false;

  // Rilevamento automatico display ad alto refresh (>75Hz) sui primi frame continui per DPR adattivo
  let refreshSamplesCount = 0;
  let refreshFastCount = 0;
  let highRefreshDetected = false;
  let lastRawRafWallMs = 0;

  const AMBIENT_IDLE_INTERVAL_MS = CONFIG.loop.ambientIdleIntervalMs ?? 72; // ~14 fps per pulsazioni idle
  const DRAG_HOLD_INTERVAL_MS = CONFIG.loop.dragHoldIntervalMs ?? 28; // ~35 fps con dito fermo in drag
  const CAP_60HZ_MIN_INTERVAL_MS = CONFIG.loop.cap60HzMinIntervalMs ?? 13.5; // salta 1 frame su 120Hz -> 60.0 fps exact

  /**
   * Clock di gioco virtuale (gameTimeMs = performance.now() - clockOffsetMs):
   * - parte da 0 all'inizio di ogni partita;
   * - i lag spike clampati sommano lo scarto a clockOffsetMs;
   * - in pausa il tempo è congelato a frozenGameTime e al Resume sommiamo l'intera durata
   *   della pausa (incluso l'eventuale countdown) a clockOffsetMs.
   * input.js resta invariato (timbra con performance.now()) e ogni evento viene convertito
   * con toGameTime(pointer.time) senza mai mutare i timestamp del mondo di gioco.
   */
  let clockOffsetMs = 0;
  let lastFrameWallMs = 0;
  let pauseStartedWallMs = null;
  let frozenGameTime = 0;
  let countdownStartedWallMs = 0;

  function getModeConfig(modeId = sessionState.modeId) {
    return MODES[modeId] || MODES[CONFIG.storage.defaultMode];
  }

  function getActiveGame(modeId = sessionState.modeId) {
    const mode = getModeConfig(modeId);
    const gameId = mode?.game || 'classic';
    return games[gameId] || Object.values(games)[0];
  }

  function toGameTime(wallMs) {
    return Math.max(0, wallMs - clockOffsetMs);
  }

  function cancelRaf() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (idleTimerId !== null) {
      clearTimeout(idleTimerId);
      idleTimerId = null;
    }
  }

  /**
   * Risveglia immediatamente il loop rAF se l'engine attivo era in idle sleep o throttle ambient.
   * Riallinea lastFrameWallMs così il primo frame al risveglio ha dt pulito e toGameTime resta coerente.
   */
  function wake(wallNow = performance.now()) {
    if (sessionState.phase !== 'playing') {
      return frozenGameTime;
    }
    if (rafId === null) {
      if (idleTimerId !== null) {
        clearTimeout(idleTimerId);
        idleTimerId = null;
      }
      lastFrameWallMs = wallNow;
      lastRawRafWallMs = 0;
      forceNextFrame = true;
      rafId = requestAnimationFrame(tick);
    }
    return toGameTime(wallNow);
  }

  function vibrate(durationMs) {
    // Feature-check: iOS Safari non espone navigator.vibrate
    if (!hapticsEnabled || !navigator.vibrate) {
      return;
    }
    navigator.vibrate(durationMs);
  }

  function buildRenderState() {
    const game = getActiveGame();
    const gameState = game.getRenderState();
    return {
      ...gameState,
      phase: sessionState.phase,
      modeId: sessionState.modeId,
      resuming: sessionState.resuming,
      resumeStep: sessionState.resumeStep,
    };
  }

  function getSnapshot() {
    const game = getActiveGame();
    const summary = game.getSummaryState();
    return {
      ...summary,
      phase: sessionState.phase,
      modeId: sessionState.modeId,
      resuming: sessionState.resuming,
      resumeStep: sessionState.resumeStep,
    };
  }

  function emitPhaseChange() {
    onPhaseChange?.(getSnapshot());
  }

  function flushSessionEndIfNeeded() {
    if (sessionState.phase === 'menu' || sessionState.phase === 'gameover') {
      return;
    }
    const game = getActiveGame();
    const endPayload = game.getSessionEndPayload?.();
    if (endPayload) {
      onSessionEnd?.({
        modeId: sessionState.modeId,
        ...endPayload,
      });
    }
  }

  function triggerGameOver(gameNow, result = {}) {
    if (sessionState.phase !== 'playing') {
      return;
    }

    const game = getActiveGame();
    cancelRaf();
    game.onPause?.();
    frozenGameTime = gameNow;
    pauseStartedWallMs = null;
    sessionState.phase = 'gameover';
    sessionState.resuming = false;
    sessionState.resumeStep = 0;

    audio.playGameOver();
    vibrate(CONFIG.haptics.gameOverDurationMs);

    stage.render(buildRenderState(), frozenGameTime, 0, game.renderer);
    onGameOver?.({
      modeId: sessionState.modeId,
      ...result,
      elapsedMs: gameNow,
    });
    emitPhaseChange();
  }

  const hostContext = {
    vibrate,
    wake,
    getMetrics() {
      return stage.getMetrics();
    },
    triggerGameOver,
  };

  // Collega la hostContext a tutti gli engine registrati
  for (const game of Object.values(games)) {
    game.bindHost?.(hostContext);
  }

  // ---------- loop e countdown ----------

  function tick() {
    rafId = null;
    if (sessionState.phase !== 'playing') {
      return;
    }

    const wallNow = performance.now();

    // Campionamento iniziale del refresh reale dello schermo (su max 16 frame continui, costo O(1))
    if (!highRefreshDetected && refreshSamplesCount < 16) {
      if (lastRawRafWallMs > 0) {
        const rawRafDelta = wallNow - lastRawRafWallMs;
        if (rawRafDelta >= 4 && rawRafDelta <= 25) {
          refreshSamplesCount += 1;
          if (rawRafDelta < 13.0) {
            refreshFastCount += 1;
          }
          if (refreshSamplesCount >= 10 && refreshFastCount >= 7) {
            highRefreshDetected = true;
            onHighRefreshDetected?.(true);
          }
        }
      }
      lastRawRafWallMs = wallNow;
    }

    // Cap opzionale a 60 Hz: su display 120Hz salta un tick alterno senza toccare clockOffsetMs né l'input
    const elapsedSinceLastRenderMs = wallNow - lastFrameWallMs;
    if (limit60Hz && !forceNextFrame && elapsedSinceLastRenderMs < CAP_60HZ_MIN_INTERVAL_MS) {
      rafId = requestAnimationFrame(tick);
      return;
    }
    forceNextFrame = false;

    const rawDtSeconds = elapsedSinceLastRenderMs / 1000;
    const clampedDtSeconds = Math.min(Math.max(rawDtSeconds, 0), CONFIG.loop.maxDtSeconds);
    lastFrameWallMs = wallNow;

    // Se il frame ha subito una pausa/lag spike reale (non un nostro idle-ambient intenzionale),
    // sposta l'offset del clock dello scarto soppresso
    if (!wokeFromScheduledIdle && rawDtSeconds > CONFIG.loop.maxDtSeconds) {
      const skippedMs = (rawDtSeconds - clampedDtSeconds) * 1000;
      clockOffsetMs += skippedMs;
    }
    wokeFromScheduledIdle = false;

    const gameNow = toGameTime(wallNow);
    const game = getActiveGame();
    game.update(gameNow, clampedDtSeconds);

    if (sessionState.phase !== 'playing') {
      return;
    }

    stage.render(buildRenderState(), gameNow, clampedDtSeconds, game.renderer);

    // Policy di risparmio energetico opzionale (es. LinkClear fermo o dito in pausa durante un drag)
    const framePolicy = game.getFramePolicy ? game.getFramePolicy(gameNow) : 'continuous';
    if (framePolicy === 'idle') {
      lastRawRafWallMs = 0;
      return;
    }
    if (framePolicy === 'idle-ambient' || framePolicy === 'drag-hold') {
      lastRawRafWallMs = 0;
      const delayMs =
        framePolicy === 'drag-hold' ? DRAG_HOLD_INTERVAL_MS : AMBIENT_IDLE_INTERVAL_MS;
      idleTimerId = setTimeout(() => {
        idleTimerId = null;
        if (sessionState.phase === 'playing' && rafId === null) {
          forceNextFrame = true;
          wokeFromScheduledIdle = true;
          rafId = requestAnimationFrame(tick);
        }
      }, delayMs);
      return;
    }

    rafId = requestAnimationFrame(tick);
  }

  function completeResume(wallNow) {
    cancelRaf();

    // Compensa l'intero intervallo trascorso tra pausa e fine countdown: gameNow riparte esatto
    if (pauseStartedWallMs !== null) {
      clockOffsetMs += wallNow - pauseStartedWallMs;
      pauseStartedWallMs = null;
    }

    lastFrameWallMs = wallNow;
    sessionState.resuming = false;
    sessionState.resumeStep = 0;
    sessionState.phase = 'playing';
    audio.resume();
    emitPhaseChange();

    rafId = requestAnimationFrame(tick);
  }

  function tickCountdown() {
    if (sessionState.phase !== 'paused' || !sessionState.resuming) {
      return;
    }

    const wallNow = performance.now();
    const elapsed = wallNow - countdownStartedWallMs;
    const totalMs = CONFIG.loop.resumeCountdownMs;
    const steps = Math.max(1, CONFIG.loop.resumeCountdownSteps || 3);

    if (elapsed >= totalMs) {
      completeResume(wallNow);
      return;
    }

    const remainingRatio = (totalMs - elapsed) / totalMs;
    const nextStep = Math.min(steps, Math.max(1, Math.ceil(remainingRatio * steps)));

    if (nextStep !== sessionState.resumeStep) {
      sessionState.resumeStep = nextStep;
      audio.playUiTick(nextStep === 1);
      emitPhaseChange();
    }

    rafId = requestAnimationFrame(tickCountdown);
  }

  // ---------- routing input ----------

  function handlePointerDown(pointer) {
    audio.unlock();
    if (sessionState.phase !== 'playing') {
      return;
    }
    const eventTime = wake(pointer.time);
    const game = getActiveGame();
    game.handlePointerDown(pointer, eventTime, stage.getMetrics());
  }

  function handlePointerMove(pointer) {
    if (sessionState.phase !== 'playing') {
      return;
    }
    const eventTime = wake(pointer.time);
    const game = getActiveGame();
    game.handlePointerMove(pointer, eventTime, stage.getMetrics());
  }

  function handlePointerUp(pointer) {
    const game = getActiveGame();
    const isPlaying = sessionState.phase === 'playing';
    const eventTime = isPlaying ? wake(pointer.time) : frozenGameTime;
    game.handlePointerUp(pointer, eventTime, stage.getMetrics(), { isPlaying });
  }

  // ---------- transizioni della macchina a stati ----------

  function startGame(nextModeId = sessionState.modeId) {
    flushSessionEndIfNeeded();
    cancelRaf();

    const resolvedModeId = Object.prototype.hasOwnProperty.call(MODES, nextModeId)
      ? nextModeId
      : CONFIG.storage.defaultMode;

    // Pulisce eventuale gioco precedente se si sta cambiando famiglia
    const prevGame = getActiveGame(sessionState.modeId);
    const nextGame = getActiveGame(resolvedModeId);
    if (prevGame !== nextGame) {
      prevGame.resetToMenu?.();
    }

    sessionState.phase = 'playing';
    sessionState.modeId = resolvedModeId;
    sessionState.resuming = false;
    sessionState.resumeStep = 0;

    stage.resetVisuals();
    audio.resetTier();
    audio.resume();

    const wallNow = performance.now();
    clockOffsetMs = wallNow;
    lastFrameWallMs = wallNow;
    pauseStartedWallMs = null;
    frozenGameTime = 0;

    nextGame.start(resolvedModeId, 0);

    stage.render(buildRenderState(), 0, 0, nextGame.renderer);
    emitPhaseChange();
    rafId = requestAnimationFrame(tick);
  }

  function pause() {
    const game = getActiveGame();

    // Se il giocatore era nel micro-countdown al Resume, lo interrompiamo restando congelati in pausa
    if (sessionState.phase === 'paused' && sessionState.resuming) {
      cancelRaf();
      sessionState.resuming = false;
      sessionState.resumeStep = 0;
      audio.suspend();
      stage.render(buildRenderState(), frozenGameTime, 0, game.renderer);
      emitPhaseChange();
      return;
    }

    if (sessionState.phase !== 'playing') {
      return;
    }

    cancelRaf();
    const wallNow = performance.now();
    pauseStartedWallMs = wallNow;
    frozenGameTime = toGameTime(wallNow);

    game.onPause?.();
    sessionState.phase = 'paused';
    sessionState.resuming = false;
    sessionState.resumeStep = 0;

    audio.suspend();
    stage.render(buildRenderState(), frozenGameTime, 0, game.renderer);
    emitPhaseChange();
  }

  function resume() {
    if (sessionState.phase !== 'paused' || sessionState.resuming) {
      return;
    }

    const mode = getModeConfig();
    const useCountdown = mode?.resumeCountdown !== false;
    const countdownMs = useCountdown ? Math.max(0, Number(CONFIG.loop.resumeCountdownMs) || 0) : 0;
    const steps = Math.max(1, Number(CONFIG.loop.resumeCountdownSteps) || 3);

    if (countdownMs <= 0) {
      completeResume(performance.now());
      return;
    }

    audio.resume();
    sessionState.resuming = true;
    sessionState.resumeStep = steps;
    countdownStartedWallMs = performance.now();
    emitPhaseChange();
    audio.playUiTick(false);

    rafId = requestAnimationFrame(tickCountdown);
  }

  function restart() {
    startGame(sessionState.modeId);
  }

  function returnToMenu() {
    flushSessionEndIfNeeded();
    cancelRaf();

    const game = getActiveGame();
    game.resetToMenu?.();

    sessionState.phase = 'menu';
    sessionState.resuming = false;
    sessionState.resumeStep = 0;
    pauseStartedWallMs = null;
    frozenGameTime = 0;

    audio.resetTier();
    audio.resume();
    stage.resetVisuals();
    stage.render(buildRenderState(), 0, 0, game.renderer);
    emitPhaseChange();
  }

  function setMode(nextModeId) {
    if (!Object.prototype.hasOwnProperty.call(MODES, nextModeId)) {
      return;
    }
    sessionState.modeId = nextModeId;
    if (sessionState.phase === 'menu') {
      const game = getActiveGame();
      stage.render(buildRenderState(), 0, 0, game.renderer);
    }
  }

  function setHapticsEnabled(value) {
    hapticsEnabled = Boolean(value);
  }

  function setLimit60Hz(value) {
    limit60Hz = Boolean(value);
  }

  function isHighRefreshDisplay() {
    return highRefreshDetected;
  }

  /** Ridisegna il frame corrente (utile su resize in menu, pausa o game over). */
  function renderCurrentFrame() {
    const now = sessionState.phase === 'playing' ? toGameTime(performance.now()) : frozenGameTime;
    const game = getActiveGame();
    stage.render(buildRenderState(), now, 0, game.renderer);
  }

  return {
    startGame,
    pause,
    resume,
    restart,
    returnToMenu,
    setMode,
    setHapticsEnabled,
    setLimit60Hz,
    isHighRefreshDisplay,
    renderCurrentFrame,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    getState: buildRenderState,
    getSnapshot,
  };
}
