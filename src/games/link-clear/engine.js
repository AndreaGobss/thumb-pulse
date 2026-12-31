import { CONFIG } from '../../config.js';
import { createLinkBoard } from './board.js';
import { createLinkCards } from './cards.js';
import {
  buildLivePreview,
  canCloseLoop,
  canLinkNode,
  computeChainEscalationTier,
  computeChainReward,
  expandCommittedChain,
} from './chain-rules.js';
import { resolveLinkConfig } from './config.js';
import { createLinkModes } from './modes.js';
import { createLinkRenderer } from './renderer.js';

/**
 * Engine di gameplay di LinkClear (non time-based, 8 direzioni di default):
 * - coordina input ibrido (tap-tap, drag continuo con backtracking, multi-touch due pollici),
 *   animazioni di cascata, fisica board, effetti e ciclo vita verso `core/session.js`;
 * - delega regole di catena/speciali/reward a `chain-rules.js`, carte tattiche a `cards.js`
 *   e progressione/settle/HUD di Flow & Clear a `modes.js`.
 */
export function createLinkClearEngine({
  audio,
  effects,
  initialModeId = 'linkFlow',
  initialOverrides = null,
  onCardOffer = null,
}) {
  let modeId = initialModeId;
  let labOverrides = initialOverrides;
  let cfg = resolveLinkConfig(modeId, labOverrides);

  const board = createLinkBoard(cfg);
  const renderer = createLinkRenderer(() => cfg);

  let host = {
    vibrate() {},
    getMetrics() {
      return { width: 390, height: 844, dpr: 2, safeAreaTop: 0 };
    },
    triggerGameOver() {},
  };

  const state = {
    modeId,
    score: 0,
    combo: 0,
    maxCombo: 0,
    bestChain: 0,
    movesLeft: cfg.moves.initialMoves,
    movesUsed: 0,
    recharges: 0,
    rechargeProgress: 0,
    rechargeThreshold: cfg.moves.rechargeBase,
    activeColorCount: cfg.rules.colorCount,
    // Buff temporanei armati dalle carte tattiche in Flow (prossima mossa)
    activeBuffs: { surge: false, impact: false },
    pendingCardChoices: null, // array di 2 carte in attesa di scelta o null
    // Stato specifico modalità Clear
    boardLevel: 1,
    totalCells: cfg.grid.cols * cfg.grid.rows,
    remainingNodes: cfg.grid.cols * cfg.grid.rows,
    maxRemainingToPass: cfg.clear.maxRemainingByBoard[0] ?? 6,
    perfectClears: 0,
    // Stato interazione corrente
    armedNodeId: null,
    activeChain: [],
    isLoopClosed: false,
    loopTargetType: -1,
    loopPreviewCount: 0,
    specialPreview: null,
    dragPointerPx: null,
    lastShuffleAt: null,
    statusBanner: null,
    beamFlashes: [],
    sparkFlashes: [],
    // Escalation live & release su catene lunghe / grandi esplosioni
    liveEscalationTier: 0,
    liveEscalationTotal: 0,
    thresholdPulse: null,
    boardFlash: null,
    // Effetti condivisi con core/stage.js
    effects: [],
    shake: null,
    hitstop: null,
    milestone: null,
    lastComboAt: null,
    lastDamageAt: null,
  };

  let dragPointerId = null;
  let dragStartedFromArmed = false;
  let dragMovedOutOfStart = false;
  let lastDragMoveAt = 0;
  let pendingCascade = null;
  let awaitingSettleCheck = false;
  let lastGameNow = 0;
  let activeUntilGameNow = 0;
  const dragPointerBuf = { x: 0, y: 0 };

  const IDLE_COOLDOWN_MS = 420; // mantiene rAF attivo abbastanza per completare l'easing della barra HUD
  const DRAG_HOLD_DELAY_MS = 220; // dopo 220ms col dito fermo in drag scende a cadenza di mantenimento

  function compactExpiredInPlace(list, now) {
    let writeIdx = 0;
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (now - item.createdAt < item.durationMs) {
        if (writeIdx !== i) {
          list[writeIdx] = item;
        }
        writeIdx += 1;
      }
    }
    if (writeIdx !== list.length) {
      list.length = writeIdx;
    }
  }

  const telemetry = {
    movesMade: 0,
    totalNodesBroken: 0,
    chainsCount: 0,
    loopsCount: 0,
    specialsTriggered: 0,
    cardsPicked: 0,
    shufflesCount: 0,
    rechargesCount: 0,
    boardsCleared: 0,
    bestChain: 0,
  };

  function resetTelemetry() {
    telemetry.movesMade = 0;
    telemetry.totalNodesBroken = 0;
    telemetry.chainsCount = 0;
    telemetry.loopsCount = 0;
    telemetry.specialsTriggered = 0;
    telemetry.cardsPicked = 0;
    telemetry.shufflesCount = 0;
    telemetry.rechargesCount = 0;
    telemetry.boardsCleared = 0;
    telemetry.bestChain = 0;
  }

  function clearInteraction() {
    dragPointerId = null;
    dragStartedFromArmed = false;
    dragMovedOutOfStart = false;
    state.activeChain = [];
    state.isLoopClosed = false;
    state.loopTargetType = -1;
    state.loopPreviewCount = 0;
    state.specialPreview = null;
    state.dragPointerPx = null;
    state.liveEscalationTier = 0;
    state.liveEscalationTotal = 0;
  }

  function hexToRgbTriplet(hex) {
    const clean = String(hex || '#facc15').replace('#', '');
    const full =
      clean.length === 3
        ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
        : clean;
    const n = parseInt(full, 16);
    if (Number.isNaN(n)) return '250, 204, 21';
    return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
  }

  function resolveActiveChainAccent(chain, isLoopClosed) {
    if (state.activeBuffs?.surge) return cfg.juice.surgeColor || '#fb7185';
    if (isLoopClosed) return cfg.juice.loopGlow || '#fef08a';
    if (!chain || chain.length === 0) return CONFIG.colors.uiAccent;
    const lastNormal = [...chain].reverse().find((n) => !n.special);
    if (lastNormal) return renderer.getTypeSpec(lastNormal.type).stroke;
    return renderer.getTypeSpec(0, chain[chain.length - 1].special).stroke;
  }

  function syncLiveEscalation(eventTime, { allowTriggerCue = true } = {}) {
    const manualLen = state.isLoopClosed
      ? Math.max(0, state.activeChain.length - 1)
      : state.activeChain.length;
    const totalNodes = Math.max(manualLen, state.liveEscalationTotal || 0);
    const prevTier = state.liveEscalationTier;
    const nextTier = computeChainEscalationTier({ manualLen, totalNodes, cfg });
    state.liveEscalationTier = nextTier;

    const crossedUp = allowTriggerCue && nextTier > prevTier;
    if (crossedUp) {
      const esc = cfg.chainEscalation;
      if (esc?.enabled && esc.liveVisual) {
        const lCfg = esc.live || {};
        state.thresholdPulse = {
          tier: nextTier,
          startedAt: eventTime,
          durationMs: Math.max(lCfg.thresholdPulseDurationMs ?? 320, lCfg.pillBumpDurationMs ?? 220),
          color: resolveActiveChainAccent(state.activeChain, state.isLoopClosed),
        };
      }
      if (esc?.enabled && esc.audio) {
        audio.playLinkThreshold?.(nextTier, esc.audioParams);
      }
    }

    return { tier: nextTier, crossedUp };
  }

  function playLiveStepFeedback(stepIndex, tier, crossedUp) {
    const esc = cfg.chainEscalation;
    const escAudio = Boolean(esc?.enabled && esc.audio && tier >= 1);
    const aCfg = esc?.audioParams || {};
    const stepOpts = escAudio
      ? {
          tier,
          harmonicGain:
            tier >= 2 ? (aCfg.liveStepHarmonicGainTier2 ?? 0.13) : (aCfg.liveStepHarmonicGainTier1 ?? 0.08),
          delaySend: tier >= 2 ? (aCfg.liveStepDelaySendTier2 ?? 0.14) : 0,
        }
      : null;

    audio.playLinkStep?.(stepIndex, false, stepOpts);

    const hCfg = esc?.hapticsParams || {};
    if (esc?.enabled && esc.haptics) {
      if (crossedUp) {
        host.vibrate(
          tier >= 2
            ? (hCfg.thresholdUpTier2 ?? CONFIG.haptics.doubleHitDurationMs)
            : (hCfg.thresholdUpTier1 ?? CONFIG.haptics.doubleHitDurationMs)
        );
        return;
      }
      if (tier >= 1) {
        host.vibrate(
          tier >= 2
            ? (hCfg.stepTier2Ms ?? CONFIG.haptics.burstNodeDurationMs)
            : (hCfg.stepTier1Ms ?? CONFIG.haptics.burstNodeDurationMs)
        );
        return;
      }
    }
    host.vibrate(CONFIG.haptics.burstNodeDurationMs);
  }

  const cards = createLinkCards({
    getConfig: () => cfg,
    board,
    renderer,
    effects,
    audio,
    getHost: () => host,
    state,
    telemetry,
    onCardOffer,
  });

  const modes = createLinkModes({
    getConfig: () => cfg,
    board,
    cards,
    effects,
    audio,
    getHost: () => host,
    state,
    telemetry,
    onClearInteraction: clearInteraction,
  });

  function refreshLivePreview() {
    const preview = buildLivePreview(state.activeChain, state.isLoopClosed, board, cfg, {
      impactActive: Boolean(state.activeBuffs.impact),
    });
    state.specialPreview = preview.specialPreview;
    state.loopTargetType = preview.loopTargetType;
    state.loopPreviewCount = preview.loopPreviewCount;
    state.liveEscalationTotal = preview.totalPreviewCount ?? state.activeChain.length;
  }

  function findNodeAtPoint(px, py, metrics, radiusRatio) {
    const layout = renderer.getLayout(metrics);
    const { cols, rows } = board.getDimensions();

    const relX = px - layout.gridX;
    const relY = py - layout.gridY;
    const col = Math.floor(relX / layout.cellSize);
    const row = Math.floor(relY / layout.cellSize);

    if (col < 0 || col >= cols || row < 0 || row >= rows) {
      return null;
    }

    const node = board.getNode(col, row);
    if (!node || node.popped || node.falling || node.sliding) {
      return null;
    }

    const center = renderer.cellCenterPx(node.visualX ?? node.col, node.visualY, layout);
    const maxDist = layout.cellSize * radiusRatio;
    const dx = px - center.x;
    const dy = py - center.y;
    if (dx * dx + dy * dy > maxDist * maxDist) {
      return null;
    }

    return node;
  }

  function commitChain(chainNodes, isLoop, eventTime) {
    if (!chainNodes || chainNodes.length < cfg.rules.minChainLength) {
      clearInteraction();
      return;
    }

    const surgeActive = Boolean(state.activeBuffs.surge);
    const impactActive = Boolean(state.activeBuffs.impact);

    const {
      orderedNodes,
      uniqueIds,
      specialResult,
      indirectBlastCount,
      beamIndirectCount,
      impactTriggered,
      primaryType,
      usedPrism,
      triggeredSpecials,
    } = expandCommittedChain(chainNodes, isLoop, board, cfg, { impactActive });

    // Consuma i buff utilizzati: Surge su ogni catena, Impatto quando detona (catena >= 4)
    if (surgeActive) {
      state.activeBuffs.surge = false;
    }
    if (impactTriggered) {
      state.activeBuffs.impact = false;
    }

    for (const node of orderedNodes) {
      node.popped = true;
    }

    // Lancia i flash laser dei Beam attivati
    if (specialResult.beamRays.length > 0) {
      const rayDur = cfg.animation.beamRayDurationMs ?? 280;
      for (const ray of specialResult.beamRays) {
        state.beamFlashes.push({
          ...ray,
          createdAt: eventTime,
          durationMs: rayDur,
        });
      }
    }

    // Lancia le scariche elettriche degli Arco attivati
    if (specialResult.sparkArcs.length > 0) {
      const arcDur = cfg.animation.sparkArcDurationMs ?? 290;
      for (const arc of specialResult.sparkArcs) {
        state.sparkFlashes.push({
          ...arc,
          createdAt: eventTime,
          durationMs: arcDur,
        });
      }
    }

    const rawChainLen = chainNodes.length;
    const totalCount = orderedNodes.length;

    const { scoreGain, chargeGain, monsterBonusMove } = computeChainReward({
      totalNodes: totalCount,
      rawChainLen,
      indirectBlastCount,
      beamIndirectCount,
      isLoop,
      combo: state.combo,
      surgeActive,
      cfg,
    });

    const minStreakLen = cfg.rules.comboMinChainLength ?? 4;
    const prevCombo = state.combo;
    if (rawChainLen >= minStreakLen || isLoop || triggeredSpecials > 0) {
      state.combo += 1;
      state.lastComboAt = eventTime;
      if (state.combo > state.maxCombo) {
        state.maxCombo = state.combo;
      }
    } else if (state.combo > 0) {
      state.combo = Math.max(0, state.combo - 1);
    }

    const mCfg = CONFIG.juice.milestones;
    if (mCfg?.enabled && Array.isArray(mCfg.thresholds)) {
      const milestoneIndex = mCfg.thresholds.findIndex(
        (th) => prevCombo < th && state.combo >= th
      );
      if (milestoneIndex !== -1) {
        state.milestone = {
          threshold: mCfg.thresholds[milestoneIndex],
          index: milestoneIndex,
          startedAt: eventTime,
          borderDurationMs: mCfg.borderPulseDurationMs,
          bumpDurationMs: mCfg.comboBumpDurationMs,
          modeId: state.modeId,
        };
        audio.playComboMilestone?.({ index: milestoneIndex, modeId: state.modeId });
      }
    }

    state.movesUsed += 1;
    if (!cfg.noRefill) {
      state.movesLeft = Math.max(0, state.movesLeft - 1);
    }

    if (totalCount > state.bestChain) {
      state.bestChain = totalCount;
    }

    telemetry.movesMade += 1;
    telemetry.chainsCount += 1;
    telemetry.totalNodesBroken += totalCount;
    if (isLoop) telemetry.loopsCount += 1;
    telemetry.specialsTriggered += triggeredSpecials;
    if (totalCount > telemetry.bestChain) telemetry.bestChain = totalCount;

    const spec =
      primaryType >= 0
        ? renderer.getTypeSpec(primaryType)
        : renderer.getTypeSpec(0, chainNodes[0].special);
    const hasExtraBurst = totalCount > rawChainLen;
    const staggerMs = hasExtraBurst
      ? Math.max(12, cfg.animation.loopExtraStaggerMs ?? 16)
      : Math.max(14, cfg.animation.cascadeStaggerMs ?? 30);
    const escalationTier = computeChainEscalationTier({
      manualLen: rawChainLen,
      totalNodes: totalCount,
      cfg,
    });

    pendingCascade = {
      queue: orderedNodes,
      rawChainLen,
      index: 0,
      nextPopAt: eventTime,
      staggerMs,
      endHoldMs: Math.max(0, cfg.animation.cascadeEndHoldMs ?? 50),
      finishedAt: null,
      removedIds: uniqueIds,
      prevNormPos: null,
      arcPoints: chainNodes.map((n) =>
        renderer.cellToNormalized(n.visualX ?? n.col, n.visualY, host.getMetrics())
      ),
      isLoop,
      usedPrism,
      triggeredSpecials,
      surgeActive,
      impactTriggered,
      usedSpark: specialResult.sparkArcs.length > 0,
      escalationTier,
      scoreGain,
      chargeGain,
      monsterBonusMove,
      spec,
    };

    state.armedNodeId = null;
    clearInteraction();

    stepCascade(eventTime);
  }

  function applyEndOfCascadeRewards(cascade, now, lastPos) {
    state.score += cascade.scoreGain;

    let labelText = `+${cascade.scoreGain}`;
    let labelColor = cascade.spec.stroke;
    if (cascade.surgeActive) {
      labelText = `SURGE ×2! +${cascade.scoreGain}`;
      labelColor = cfg.juice.surgeColor || '#fb7185';
    } else if (cascade.isLoop) {
      labelText = `LOOP! +${cascade.scoreGain}`;
      labelColor = cfg.juice.loopGlow;
    } else if (cascade.impactTriggered) {
      labelText = `IMPATTO! +${cascade.scoreGain}`;
      labelColor = cfg.juice.impactColor || '#facc15';
    } else if (cascade.usedSpark) {
      labelText = `ARCO! +${cascade.scoreGain}`;
      labelColor = cfg.juice.sparkColor || '#a3e635';
    } else if (cascade.triggeredSpecials > 0) {
      labelText = `PULSE! +${cascade.scoreGain}`;
      labelColor = cfg.juice.loopGlow;
    } else if (
      cascade.escalationTier >= 2 &&
      cfg.chainEscalation?.enabled &&
      cfg.chainEscalation.releaseVisual
    ) {
      labelColor = cfg.chainEscalation.release?.climaxLabelColor || cfg.juice.loopGlow;
    }

    const scoreLabel = effects.createJudgmentLabel(
      lastPos.nx,
      lastPos.ny,
      labelText,
      labelColor,
      now,
      cascade.isLoop ||
        cascade.surgeActive ||
        cascade.triggeredSpecials > 0 ||
        cascade.escalationTier >= 1 ||
        cascade.queue.length >= 5
        ? 'perfect'
        : 'good'
    );
    if (scoreLabel) {
      state.effects.push(scoreLabel);
    }

    modes.applyCascadeModeRewards(cascade, now);
  }

  function stepCascade(now) {
    if (!pendingCascade) return;

    const c = pendingCascade;
    const metrics = host.getMetrics();
    const layout = renderer.getLayout(metrics);

    while (c.index < c.queue.length && now >= c.nextPopAt) {
      const node = c.queue[c.index];
      const pos = renderer.cellToNormalized(node.visualX ?? node.col, node.visualY, metrics);
      const isLast = c.index === c.queue.length - 1;
      const isBig = c.isLoop || c.triggeredSpecials > 0 || c.queue.length >= 5;
      const grade = isLast && isBig ? 'perfect' : c.index % 2 === 0 ? 'perfect' : 'good';
      const nodeSpec = renderer.getTypeSpec(node.type, node.special);

      const popTarget = { nx: pos.nx, ny: pos.ny, type: 'link', side: 'left' };
      const hitFx = effects.createHitEffects(popTarget, grade, now, { withLabel: false });
      for (const fx of hitFx) {
        if (fx.kind === 'pop') {
          fx.snapshot = {
            fill: nodeSpec.fill,
            stroke: nodeSpec.stroke,
            radius: layout.nodeRadius,
          };
        } else if (fx.kind === 'ring' || fx.kind === 'particles' || fx.kind === 'flash') {
          fx.color = c.isLoop && isLast ? cfg.juice.loopGlow : nodeSpec.stroke;
        }
      }
      state.effects.push(...hitFx);

      if (c.prevNormPos && c.index < c.rawChainLen) {
        state.effects.push({
          kind: 'burstLink',
          nx1: c.prevNormPos.nx,
          ny1: c.prevNormPos.ny,
          nx2: pos.nx,
          ny2: pos.ny,
          color: c.isLoop ? cfg.juice.loopGlow : nodeSpec.stroke,
          coreColor: '#ffffff',
          createdAt: now,
          durationMs: 220,
        });
      }

      if (isLast && c.arcPoints.length >= 2) {
        state.effects.push({
          kind: 'burstComplete',
          points: c.arcPoints,
          color: c.isLoop || c.triggeredSpecials > 0 ? cfg.juice.loopGlow : '#ffffff',
          accentColor: c.spec.stroke,
          createdAt: now,
          durationMs: 320,
        });
      }

      const esc = cfg.chainEscalation;
      const escTier = esc?.enabled ? c.escalationTier || 0 : 0;
      const useEscAudio = Boolean(isLast && escTier >= 1 && esc.audio);

      audio.playBurstHit({
        chainIndex: c.index,
        chainTotal: c.queue.length,
        grade,
        combo: Math.max(1, state.combo),
        isComplete: isLast,
        skipCompleteChime: useEscAudio,
        modeId: 'arcade',
      });

      if (isLast) {
        if (useEscAudio) {
          audio.playLinkClimax?.({ tier: escTier, params: esc.audioParams });
        }

        const useEscVisual = Boolean(escTier >= 1 && esc.releaseVisual);
        const rCfg = esc?.release || {};

        if (useEscVisual) {
          const accentColor = c.spec.stroke;
          const climaxColor = c.isLoop
            ? cfg.juice.loopGlow
            : rCfg.climaxLabelColor || cfg.juice.loopGlow;

          if (escTier >= 2) {
            const waveDur = rCfg.shockwaveDurationMsTier2 ?? 460;
            const waveMul = rCfg.shockwaveRadiusMulTier2 ?? 4.1;
            const secDelay = rCfg.secondaryWaveDelayMs ?? 55;

            if (effects.createShockwave) {
              state.effects.push(
                effects.createShockwave(pos.nx, pos.ny, climaxColor, now, {
                  coreColor: '#ffffff',
                  startRadiusMul: 0.9,
                  endRadiusMul: waveMul,
                  lineWidth: 4.4,
                  alpha: 0.95,
                  durationMs: waveDur,
                }),
                effects.createShockwave(pos.nx, pos.ny, accentColor, now, {
                  coreColor: climaxColor,
                  startRadiusMul: 0.85,
                  endRadiusMul: waveMul * 0.76,
                  lineWidth: 2.8,
                  alpha: 0.85,
                  delayMs: secDelay,
                  durationMs: Math.round(waveDur * 0.85),
                })
              );
            }

            if (effects.createPolyWave) {
              state.effects.push(
                effects.createPolyWave(pos.nx, pos.ny, accentColor, now, {
                  coreColor: climaxColor,
                  sides: rCfg.polygonSidesTier2 ?? 6,
                  startRadiusMul: 0.95,
                  endRadiusMul: waveMul * 0.85,
                  lineWidth: 2.6,
                  alpha: 0.9,
                  durationMs: rCfg.polygonDurationMs ?? 420,
                })
              );
            }

            if (effects.createGlintSparks) {
              state.effects.push(
                effects.createGlintSparks(pos.nx, pos.ny, accentColor, now, {
                  accentColor: climaxColor,
                  count: rCfg.glintCountTier2 ?? 12,
                  distancePx: layout.nodeRadius * (rCfg.glintDistanceMul ?? 3.1),
                  lengthPx: Math.max(9, layout.nodeRadius * 0.62),
                  lineWidth: 2.2,
                  durationMs: rCfg.glintDurationMs ?? 420,
                })
              );
            }

            state.boardFlash = {
              tier: 2,
              startedAt: now,
              durationMs: rCfg.boardFlashDurationMsTier2 ?? 420,
              alpha: rCfg.boardFlashAlphaTier2 ?? 0.85,
              innerWashAlpha: rCfg.boardInnerWashAlphaTier2 ?? 0.1,
              innerWashDurationMs: rCfg.boardInnerWashDurationMs ?? 185,
              color: climaxColor,
            };

            if (rCfg.outerPulseEnabledTier2 && !state.milestone) {
              state.milestone = {
                threshold: 0,
                index: 1,
                startedAt: now,
                borderDurationMs: rCfg.outerPulseDurationMs ?? 420,
                bumpDurationMs: 0,
                modeId: state.modeId,
                rgb: hexToRgbTriplet(accentColor),
                intensity: 0.92,
              };
            }
          } else {
            const waveDur = rCfg.shockwaveDurationMsTier1 ?? 360;
            const waveMul = rCfg.shockwaveRadiusMulTier1 ?? 2.8;

            if (effects.createShockwave) {
              state.effects.push(
                effects.createShockwave(pos.nx, pos.ny, accentColor, now, {
                  coreColor: '#ffffff',
                  startRadiusMul: 0.9,
                  endRadiusMul: waveMul,
                  lineWidth: 3.6,
                  alpha: 0.9,
                  durationMs: waveDur,
                })
              );
            }

            const spokes = rCfg.spokesTier1 ?? 8;
            if (spokes > 0) {
              state.effects.push({
                kind: 'burst',
                nx: pos.nx,
                ny: pos.ny,
                color: '#ffffff',
                accentColor,
                spokes,
                lengthRatio: 1.05,
                angleOffset: Math.PI / spokes,
                createdAt: now,
                durationMs: 250,
              });
            }

            state.boardFlash = {
              tier: 1,
              startedAt: now,
              durationMs: rCfg.boardFlashDurationMsTier1 ?? 280,
              alpha: rCfg.boardFlashAlphaTier1 ?? 0.55,
              innerWashAlpha: 0,
              innerWashDurationMs: 0,
              color: accentColor,
            };
          }

          const shakeScale =
            escTier >= 2 ? (rCfg.shakeScaleTier2 ?? 1.15) : (rCfg.shakeScaleTier1 ?? 0.82);
          if (shakeScale > 0) {
            const shake = effects.createShake(now, { modeId: 'arcade' });
            if (shake) {
              shake.intensityPx *= shakeScale;
              state.shake = shake;
            }
          }

          const hitstopMs =
            escTier >= 2 ? (rCfg.hitstopMsTier2 ?? 34) : (rCfg.hitstopMsTier1 ?? 22);
          if (hitstopMs > 0 && CONFIG.juice.hitstop?.enabled) {
            state.hitstop = {
              startedAt: now,
              durationMs: hitstopMs,
              recoverMs: Math.max(0, rCfg.hitstopRecoverMs ?? CONFIG.juice.hitstop.recoverMs ?? 40),
            };
          }
        } else {
          if (c.isLoop || c.triggeredSpecials > 0 || c.queue.length >= cfg.juice.shakeMinChain) {
            const shake = effects.createShake(now, { modeId: 'arcade' });
            if (shake) {
              shake.intensityPx *= c.isLoop || c.triggeredSpecials > 0 ? 1.0 : 0.65;
              state.shake = shake;
            }
          }
          if (c.isLoop || c.triggeredSpecials > 0 || c.queue.length >= cfg.juice.hitstopMinChain) {
            const hitstop = effects.createVisualHitstop(now, {
              modeId: 'arcade',
              isDouble: true,
              grade: 'perfect',
            });
            if (hitstop) {
              state.hitstop = hitstop;
            }
          }
        }

        if (escTier >= 1 && esc.haptics) {
          const hCfg = esc.hapticsParams || {};
          host.vibrate(
            escTier >= 2
              ? (hCfg.releaseTier2 ?? CONFIG.haptics.burstCompleteDurationMs)
              : (hCfg.releaseTier1 ?? CONFIG.haptics.burstCompleteDurationMs)
          );
        } else {
          host.vibrate(
            isBig ? CONFIG.haptics.burstCompleteDurationMs : CONFIG.haptics.hitDurationMs
          );
        }
        applyEndOfCascadeRewards(c, now, pos);
        c.finishedAt = now;
      } else {
        host.vibrate(CONFIG.haptics.burstNodeDurationMs);
      }

      c.prevNormPos = pos;
      c.index += 1;
      c.nextPopAt += c.staggerMs;
    }

    if (c.finishedAt !== null && now - c.finishedAt >= c.endHoldMs) {
      modes.applyPostCascadeBoardRemoval(c.removedIds);
      pendingCascade = null;
      awaitingSettleCheck = true;
    }
  }

  function isOutOfMovesLock() {
    return !cfg.noRefill && state.movesLeft <= 0;
  }

  // ---------- Gestione Input Ibrido (Tap-Tap + Drag + Multi-Touch) ----------

  function handlePointerDown(pointer, eventTime, metrics) {
    if (pendingCascade || modes.isTransitionPending()) {
      return;
    }
    if (isOutOfMovesLock()) {
      state.armedNodeId = null;
      if (cards.hasPendingOffer()) {
        audio.playUiTick?.(false);
        cards.notifyCardOffer(state.pendingCardChoices, {
          replaced: false,
          urgent: true,
          nudge: true,
        });
      }
      return;
    }

    const node = findNodeAtPoint(pointer.x, pointer.y, metrics, cfg.grid.tapHitRadiusRatio);
    if (!node) {
      state.armedNodeId = null;
      return;
    }

    // Chiusura simultanea multi-touch con due pollici su nodi adiacenti compatibili
    if (
      dragPointerId !== null &&
      dragPointerId !== pointer.pointerId &&
      state.activeChain.length === 1
    ) {
      const held = state.activeChain[0];
      if (canLinkNode([held], node) && board.areAdjacent(held, node, cfg.rules.allowDiagonals)) {
        node.selectedAt = eventTime;
        commitChain([held, node], false, eventTime);
        return;
      }
      return;
    }

    if (dragPointerId !== null) {
      return;
    }

    const armedNode = state.armedNodeId !== null ? board.getNodeById(state.armedNodeId) : null;

    if (
      armedNode &&
      !armedNode.popped &&
      !armedNode.falling &&
      !armedNode.sliding &&
      armedNode.id !== node.id &&
      canLinkNode([armedNode], node) &&
      board.areAdjacent(armedNode, node, cfg.rules.allowDiagonals)
    ) {
      dragPointerId = pointer.pointerId;
      dragStartedFromArmed = true;
      dragMovedOutOfStart = false;
      lastDragMoveAt = eventTime;
      node.selectedAt = eventTime;
      state.activeChain = [armedNode, node];
      state.isLoopClosed = false;
      dragPointerBuf.x = pointer.x;
      dragPointerBuf.y = pointer.y;
      state.dragPointerPx = dragPointerBuf;
      refreshLivePreview();
      const { tier, crossedUp } = syncLiveEscalation(eventTime);
      playLiveStepFeedback(1, tier, crossedUp);
      return;
    }

    dragPointerId = pointer.pointerId;
    dragStartedFromArmed = armedNode !== null && armedNode.id === node.id;
    dragMovedOutOfStart = false;
    lastDragMoveAt = eventTime;
    node.selectedAt = eventTime;
    state.activeChain = [node];
    state.isLoopClosed = false;
    state.specialPreview = null;
    dragPointerBuf.x = pointer.x;
    dragPointerBuf.y = pointer.y;
    state.dragPointerPx = dragPointerBuf;
    audio.playLinkStep?.(0, false);
  }

  function handlePointerMove(pointer, eventTime, metrics) {
    if (dragPointerId !== pointer.pointerId || state.activeChain.length === 0) {
      return;
    }

    const movedEnough =
      Math.abs(pointer.x - dragPointerBuf.x) > 0.5 || Math.abs(pointer.y - dragPointerBuf.y) > 0.5;
    dragPointerBuf.x = pointer.x;
    dragPointerBuf.y = pointer.y;
    state.dragPointerPx = dragPointerBuf;
    if (movedEnough) {
      lastDragMoveAt = eventTime;
    }

    const hovered = findNodeAtPoint(pointer.x, pointer.y, metrics, cfg.grid.dragHitRadiusRatio);
    if (!hovered) {
      return;
    }

    const chain = state.activeChain;
    const tail = chain[chain.length - 1];
    if (hovered.id === tail.id) {
      return;
    }

    // 1. Backtracking (riapre anche un Loop o fa ruotare il Beam se rientri da un'altra direzione)
    if (chain.length >= 2 && hovered.id === chain[chain.length - 2].id) {
      chain.pop();
      state.isLoopClosed = false;
      refreshLivePreview();
      syncLiveEscalation(eventTime, { allowTriggerCue: false });
      audio.playLinkStep?.(chain.length - 1, true);
      return;
    }

    if (state.isLoopClosed) {
      return;
    }

    if (!board.areAdjacent(tail, hovered, cfg.rules.allowDiagonals)) {
      return;
    }

    // 2. Controllo chiusura Loop (6 nodi in 8 direzioni, 4 in ortogonale)
    const alreadyIndex = chain.findIndex((n) => n.id === hovered.id);
    if (alreadyIndex !== -1) {
      if (canCloseLoop(chain, hovered, cfg)) {
        state.isLoopClosed = true;
        chain.push(hovered);
        refreshLivePreview();
        const { tier, crossedUp } = syncLiveEscalation(eventTime);
        const esc = cfg.chainEscalation;
        if (!(crossedUp && esc?.enabled && esc.audio)) {
          audio.playUiTick?.(true);
        }
        if (crossedUp && esc?.enabled && esc.haptics) {
          const hCfg = esc.hapticsParams || {};
          host.vibrate(
            tier >= 2
              ? (hCfg.thresholdUpTier2 ?? CONFIG.haptics.doubleHitDurationMs)
              : (hCfg.thresholdUpTier1 ?? CONFIG.haptics.doubleHitDurationMs)
          );
        } else {
          host.vibrate(CONFIG.haptics.doubleHitDurationMs);
        }
      }
      return;
    }

    // 3. Controllo compatibilità colore / Prism / Nova / Beam
    if (!canLinkNode(chain, hovered)) {
      return;
    }

    dragMovedOutOfStart = true;
    hovered.selectedAt = eventTime;
    chain.push(hovered);
    refreshLivePreview();
    const { tier, crossedUp } = syncLiveEscalation(eventTime);
    playLiveStepFeedback(chain.length - 1, tier, crossedUp);
  }

  function handlePointerUp(pointer, eventTime, _metrics, { isPlaying = true } = {}) {
    if (dragPointerId !== pointer.pointerId) {
      return;
    }

    const chain = [...state.activeChain];
    const isLoop = state.isLoopClosed;
    const startedFromSameArmed = dragStartedFromArmed && !dragMovedOutOfStart;

    clearInteraction();

    if (!isPlaying || chain.length === 0) {
      return;
    }

    const uniqueChain = [];
    const seen = new Set();
    for (const node of chain) {
      if (!seen.has(node.id)) {
        seen.add(node.id);
        uniqueChain.push(node);
      }
    }

    if (uniqueChain.length >= cfg.rules.minChainLength) {
      commitChain(uniqueChain, isLoop, eventTime);
      return;
    }

    const tapped = uniqueChain[0];
    if (startedFromSameArmed && state.armedNodeId === tapped.id) {
      state.armedNodeId = null;
    } else {
      state.armedNodeId = tapped.id;
      tapped.selectedAt = eventTime;
    }
  }

  // ---------- Loop di aggiornamento ----------

  function update(gameNow, dtSeconds = 0.016) {
    lastGameNow = gameNow;

    modes.stepTransition(gameNow);

    if (pendingCascade) {
      stepCascade(gameNow);
    }

    const { anyMoving, landedCount } = board.updatePhysics(dtSeconds, gameNow);
    if (landedCount > 0 && cfg.animation.landingTickEnabled) {
      audio.playLandTick?.(landedCount);
    }

    if (
      awaitingSettleCheck &&
      !pendingCascade &&
      !anyMoving &&
      !modes.isTransitionPending()
    ) {
      awaitingSettleCheck = false;
      modes.evaluateBoardSettle(gameNow);
    }

    compactExpiredInPlace(state.effects, gameNow);
    compactExpiredInPlace(state.beamFlashes, gameNow);
    compactExpiredInPlace(state.sparkFlashes, gameNow);

    if (state.shake && gameNow - state.shake.startedAt >= state.shake.durationMs) {
      state.shake = null;
    }
    if (
      state.hitstop &&
      gameNow - state.hitstop.startedAt >= state.hitstop.durationMs + state.hitstop.recoverMs
    ) {
      state.hitstop = null;
    }
    if (
      state.milestone &&
      gameNow - state.milestone.startedAt >=
        Math.max(state.milestone.borderDurationMs, state.milestone.bumpDurationMs)
    ) {
      state.milestone = null;
    }
    if (
      state.statusBanner &&
      gameNow - state.statusBanner.startedAt >= state.statusBanner.durationMs
    ) {
      state.statusBanner = null;
    }
    if (
      state.thresholdPulse &&
      gameNow - state.thresholdPulse.startedAt >= state.thresholdPulse.durationMs
    ) {
      state.thresholdPulse = null;
    }
    if (
      state.boardFlash &&
      gameNow - state.boardFlash.startedAt >= state.boardFlash.durationMs
    ) {
      state.boardFlash = null;
    }
  }

  function start(nextModeId = modeId, gameNow = 0) {
    modeId = nextModeId;
    cfg = resolveLinkConfig(modeId, labOverrides);

    state.modeId = modeId;
    state.score = 0;
    state.combo = 0;
    state.maxCombo = 0;
    state.bestChain = 0;
    state.armedNodeId = null;
    state.lastShuffleAt = null;
    state.statusBanner = null;
    state.beamFlashes = [];
    state.sparkFlashes = [];
    state.thresholdPulse = null;
    state.boardFlash = null;
    state.liveEscalationTier = 0;
    state.liveEscalationTotal = 0;
    state.effects = [];
    state.shake = null;
    state.hitstop = null;
    state.milestone = null;
    state.lastComboAt = null;
    state.lastDamageAt = null;

    modes.resetForStart();

    pendingCascade = null;
    awaitingSettleCheck = false;
    lastGameNow = gameNow;
    activeUntilGameNow = gameNow + IDLE_COOLDOWN_MS;
    clearInteraction();
    cards.notifyCardOffer(null);
    resetTelemetry();

    board.reset(cfg, state.activeColorCount);
    modes.syncBoardCounts();
  }

  function resetToMenu() {
    clearInteraction();
    cards.notifyCardOffer(null);
    pendingCascade = null;
    awaitingSettleCheck = false;
    activeUntilGameNow = 0;
    modes.resetTransient();
    state.armedNodeId = null;
    state.activeBuffs = { surge: false, impact: false };
    state.statusBanner = null;
    state.beamFlashes = [];
    state.sparkFlashes = [];
    state.thresholdPulse = null;
    state.boardFlash = null;
    state.liveEscalationTier = 0;
    state.liveEscalationTotal = 0;
    state.effects = [];
    state.shake = null;
    state.hitstop = null;
    state.milestone = null;
  }

  function wakeNow(explicitNow = null) {
    const now = explicitNow !== null ? explicitNow : host.wake ? host.wake() : lastGameNow;
    lastGameNow = now;
    activeUntilGameNow = Math.max(activeUntilGameNow, now + IDLE_COOLDOWN_MS);
    return now;
  }

  function chooseCard(cardId) {
    if (!cards.hasPendingOffer()) return false;
    const now = wakeNow();

    // Annulla pulitamente eventuali drag/arm attivi per evitare conflitti con spawnSpecialNode o shuffle
    if (dragPointerId !== null || state.activeChain.length > 0 || state.armedNodeId !== null) {
      clearInteraction();
      state.armedNodeId = null;
    }

    // Se cascata o caduta nodi sono in corso, deferisce le mutazioni griglia (`special`/`action`) a fine assestamento
    const selectedCard = state.pendingCardChoices?.find((c) => c.id === cardId);
    const mutatesBoard = selectedCard?.kind === 'special' || selectedCard?.kind === 'action';
    const deferBoardMutation =
      mutatesBoard && (pendingCascade !== null || awaitingSettleCheck || board.hasMovingNodes());
    if (deferBoardMutation) {
      awaitingSettleCheck = true;
    }

    const applied = cards.chooseCard(cardId, now, { deferBoardMutation });
    if (
      applied &&
      !deferBoardMutation &&
      !cfg.noRefill &&
      cfg.hasGameOver &&
      state.movesLeft <= 0 &&
      !cards.hasPendingOffer()
    ) {
      modes.evaluateBoardSettle(now);
    }
    return applied;
  }

  /**
   * Policy di scheduling per `core/session.js`:
   * - `'active'`: piena fluidità (drag in movimento, cascate, caduta nodi, effetti o easing HUD);
   * - `'drag-hold'`: ~35 fps quando tieni il dito fermo a pensare su una catena >= 2 (risveglio istantaneo al primo move);
   * - `'idle-ambient'`: ~14 fps quando la griglia è ferma ma pulsa un nodo speciale o armato;
   * - `'idle'`: 0 fps (rAF spento) a griglia ferma o bloccata a 0 mosse in attesa di carta; risveglio al tocco.
   */
  function getFramePolicy(gameNow = lastGameNow) {
    const hasTransientWork =
      pendingCascade !== null ||
      awaitingSettleCheck ||
      cards.hasQueuedActions() ||
      modes.isTransitionPending() ||
      state.effects.length > 0 ||
      state.beamFlashes.length > 0 ||
      state.sparkFlashes.length > 0 ||
      state.shake !== null ||
      state.hitstop !== null ||
      state.milestone !== null ||
      state.statusBanner !== null ||
      state.thresholdPulse !== null ||
      state.boardFlash !== null ||
      (state.lastShuffleAt !== null && gameNow - state.lastShuffleAt < 950) ||
      board.hasActiveAnimations(gameNow);

    if (hasTransientWork) {
      activeUntilGameNow = Math.max(activeUntilGameNow, gameNow + IDLE_COOLDOWN_MS);
      return 'active';
    }

    if (dragPointerId !== null || state.activeChain.length > 0) {
      const sinceMove = gameNow - lastDragMoveAt;
      if (sinceMove < DRAG_HOLD_DELAY_MS) {
        return 'active';
      }
      // Dito fermo durante drag: catena >= 2 mantiene l'impulso luminoso fluido a ~35fps;
      // dito fermo su 1 solo nodo non ha impulsi da animare -> idle-ambient o idle puro
      if (state.activeChain.length >= 2) {
        return 'drag-hold';
      }
      return state.armedNodeId !== null || board.countSpecial() > 0 ? 'idle-ambient' : 'idle';
    }

    if (gameNow < activeUntilGameNow) {
      return 'active';
    }

    if (isOutOfMovesLock() && cards.hasPendingOffer()) {
      return 'idle';
    }

    if (state.armedNodeId !== null || board.countSpecial() > 0) {
      return 'idle-ambient';
    }

    return 'idle';
  }

  // ---------- Helpers per Link Lab ----------

  function applyLabOverrides(nextOverrides, { resetBoard = false } = {}) {
    labOverrides = nextOverrides;
    cfg = resolveLinkConfig(modeId, labOverrides);
    board.setConfig(cfg);
    modes.syncRechargeThreshold();
    if (resetBoard) {
      start(modeId, 0);
    }
    host.wake?.();
  }

  function forceShuffle(now = null) {
    if (pendingCascade || modes.isTransitionPending()) return;
    const eventNow = wakeNow(now);
    clearInteraction();
    state.armedNodeId = null;
    board.shufflePreservingCounts(eventNow);
    state.lastShuffleAt = eventNow;
    telemetry.shufflesCount += 1;
    audio.playUiTick?.(false);
  }

  function debugSpawnSpecial(kind) {
    if (pendingCascade || modes.isTransitionPending()) return null;
    const eventNow = wakeNow();
    const spawned = board.spawnSpecialNode(kind, eventNow);
    if (spawned) {
      cards.applySpecialSpawnVisual(spawned, eventNow);
      audio.playUiTick?.(true);
    }
    return spawned;
  }

  function debugTriggerCardOffer() {
    if (cfg.noRefill || pendingCascade) return;
    const eventNow = wakeNow();
    const hadPending = cards.hasPendingOffer();
    const offer = cards.drawCardOffer();
    if (offer.length > 0) {
      if (hadPending) {
        audio.playUiTick?.(false);
        state.statusBanner = {
          text: 'CARTE AGGIORNATE',
          color: CONFIG.colors.uiAccent,
          startedAt: eventNow,
          durationMs: 1150,
        };
      } else {
        audio.playUiTick?.(true);
      }
      cards.notifyCardOffer(offer, {
        replaced: hadPending,
        urgent: state.movesLeft <= 0,
      });
    }
  }

  return {
    id: 'link-clear',
    renderer,
    bindHost(nextHost) {
      host = nextHost;
    },
    start,
    update,
    getFramePolicy,
    onPause: clearInteraction,
    resetToMenu,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    chooseCard,
    applyLabOverrides,
    forceShuffle,
    debugSpawnSpecial,
    debugTriggerCardOffer,
    getConfig() {
      return cfg;
    },
    getTelemetry() {
      return {
        ...telemetry,
        avgChain:
          telemetry.chainsCount > 0
            ? Number((telemetry.totalNodesBroken / telemetry.chainsCount).toFixed(2))
            : 0,
        activeColorCount: state.activeColorCount,
        movesLeft: state.movesLeft,
        boardLevel: state.boardLevel,
        remainingNodes: state.remainingNodes,
        rechargeThreshold: state.rechargeThreshold,
      };
    },
    getSessionEndPayload() {
      return null;
    },
    getRenderState() {
      return {
        ...state,
        grid: board.getGrid(),
        hud: modes.buildHudDescriptor(),
        canEarnClearPrism: modes.canEarnClearPrism(),
      };
    },
    getSummaryState() {
      return {
        score: state.score,
        combo: state.combo,
        maxCombo: state.maxCombo,
        bestChain: state.bestChain,
        movesLeft: state.movesLeft,
        recharges: state.recharges,
        boardLevel: state.boardLevel,
        remainingNodes: state.remainingNodes,
        hasPendingCardChoices: state.pendingCardChoices !== null,
      };
    },
  };
}
