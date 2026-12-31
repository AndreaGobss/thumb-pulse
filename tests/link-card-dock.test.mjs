import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const importProject = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

const { resolveLinkConfig, LINK_CONFIG } = await importProject('src/games/link-clear/config.js');
const { createLinkClearEngine } = await importProject('src/games/link-clear/engine.js');
const { createLinkBoard } = await importProject('src/games/link-clear/board.js');
const {
  resolveChainSpecialEffects,
  computeChainReward,
  computeChainEscalationTier,
} = await importProject('src/games/link-clear/chain-rules.js');
const { createClassicEngine } = await importProject('src/games/classic/engine.js');
const { createEffects } = await importProject('src/core/effects.js');
const { createUI } = await importProject('src/core/ui.js');

function createStubAudio() {
  const calls = [];
  return {
    calls,
    playLinkStep(step, back, opts) { calls.push(['linkStep', step, back, opts ?? null]); },
    playLinkThreshold(tier, params) { calls.push(['linkThreshold', tier, params ?? null]); },
    playLinkClimax(payload) { calls.push(['linkClimax', payload?.tier, payload?.params ?? null]); },
    playUiTick(accent) { calls.push(['uiTick', accent]); },
    playBurstHit(p) { calls.push(['burstHit', p.chainIndex, p.isComplete, Boolean(p.skipCompleteChime)]); },
    playComboMilestone(p) { calls.push(['milestone', p.index]); },
    playLandTick(n) { calls.push(['landTick', n]); },
    playHit() {},
    playMiss() {},
    playArm() {},
    playSwipe() {},
    playDouble() {},
    playGameOver() {},
    resetTier() {},
    unlock() {},
  };
}

function createHarness({ modeId = 'linkFlow', overrides = null, width = 390, height = 844 } = {}) {
  const audio = createStubAudio();
  const effects = createEffects();
  const offers = [];
  const vibrations = [];
  let gameOverPayload = null;
  let nowMs = 0;

  const engine = createLinkClearEngine({
    audio,
    effects,
    initialModeId: modeId,
    initialOverrides: overrides,
    onCardOffer(cards, meta) {
      offers.push({ cards, meta });
    },
  });

  const metrics = { width, height, dpr: 2, safeAreaTop: 44 };
  engine.bindHost({
    vibrate(pattern) { vibrations.push(pattern); },
    wake() { return nowMs; },
    getMetrics() { return metrics; },
    triggerGameOver(gameNow, payload) {
      gameOverPayload = { gameNow, payload };
    },
  });

  engine.start(modeId, 0);

  function stepMs(totalMs, dtMs = 16) {
    const steps = Math.ceil(totalMs / dtMs);
    for (let i = 0; i < steps; i += 1) {
      nowMs += dtMs;
      engine.update(nowMs, dtMs / 1000);
    }
  }

  function cellCenter(node) {
    const layout = engine.renderer.getLayout(metrics);
    return engine.renderer.cellCenterPx(node.visualX ?? node.col, node.visualY, layout);
  }

  function findValidPair() {
    const grid = engine.getRenderState().grid;
    const rows = grid.length;
    const cols = grid[0].length;
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const a = grid[r][c];
        if (!a || a.popped) continue;
        for (const [dc, dr] of [[1, 0], [0, 1], [1, 1], [-1, 1]]) {
          const nc = c + dc;
          const nr = r + dr;
          if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
          const b = grid[nr][nc];
          if (!b || b.popped) continue;
          if (a.special || b.special || a.type === b.type) {
            return [a, b];
          }
        }
      }
    }
    return null;
  }

  function findValidChain(minLen = 2) {
    const grid = engine.getRenderState().grid;
    const rows = grid.length;
    const cols = grid[0].length;
    const visited = new Set();

    function dfs(chain) {
      if (chain.length >= minLen) return chain;
      const tail = chain[chain.length - 1];
      for (let dr = -1; dr <= 1; dr += 1) {
        for (let dc = -1; dc <= 1; dc += 1) {
          if (dc === 0 && dr === 0) continue;
          const nc = tail.col + dc;
          const nr = tail.row + dr;
          if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
          const next = grid[nr][nc];
          if (!next || next.popped || visited.has(next.id)) continue;
          const lastNormal = [...chain].reverse().find((n) => !n.special);
          const tailIsPrism = tail.special === 'prism';
          const compatible =
            next.special || tailIsPrism || !lastNormal || next.type === lastNormal.type;
          if (!compatible) continue;
          visited.add(next.id);
          const found = dfs([...chain, next]);
          if (found) return found;
          visited.delete(next.id);
        }
      }
      return null;
    }

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const start = grid[r][c];
        if (!start || start.popped) continue;
        visited.clear();
        visited.add(start.id);
        const found = dfs([start]);
        if (found) return found;
      }
    }
    return null;
  }

  function dragChain(nodes, { release = true, pointerId = 1 } = {}) {
    const p0 = cellCenter(nodes[0]);
    nowMs += 16;
    engine.handlePointerDown({ pointerId, x: p0.x, y: p0.y }, nowMs, metrics);
    for (let i = 1; i < nodes.length; i += 1) {
      const pi = cellCenter(nodes[i]);
      nowMs += 16;
      engine.handlePointerMove({ pointerId, x: pi.x, y: pi.y }, nowMs, metrics);
    }
    if (release) {
      const plast = cellCenter(nodes[nodes.length - 1]);
      nowMs += 16;
      engine.handlePointerUp({ pointerId, x: plast.x, y: plast.y }, nowMs, metrics, { isPlaying: true });
    }
  }

  return {
    engine,
    audio,
    offers,
    vibrations,
    metrics,
    stepMs,
    cellCenter,
    findValidPair,
    findValidChain,
    dragChain,
    getNow: () => nowMs,
    getGameOver: () => gameOverPayload,
  };
}

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS: ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.error(`FAIL: ${name}`);
    console.error(err);
  }
}

// 1. Config & layout separation
await test('Config reserves extra bottom space for linkFlow while keeping default bottomRatio for linkClear', () => {
  const flowCfg = resolveLinkConfig('linkFlow');
  const clearCfg = resolveLinkConfig('linkClear');
  assert.ok(flowCfg.grid.bottomRatio < clearCfg.grid.bottomRatio, 'Flow bottomRatio should be smaller than Clear');
  assert.equal(clearCfg.grid.bottomRatio, LINK_CONFIG.grid.bottomRatio);

  const hFlow = createHarness({ modeId: 'linkFlow', width: 360, height: 640 });
  const hClear = createHarness({ modeId: 'linkClear', width: 360, height: 640 });
  const lFlow = hFlow.engine.renderer.getLayout(hFlow.metrics);
  const lClear = hClear.engine.renderer.getLayout(hClear.metrics);
  const flowBottomSpace = 640 - (lFlow.boardY + lFlow.boardH);
  const clearBottomSpace = 640 - (lClear.boardY + lClear.boardH);
  assert.ok(flowBottomSpace >= 96, `Expected >=96px bottom reserve in Flow, got ${flowBottomSpace}`);
  assert.ok(flowBottomSpace > clearBottomSpace, 'Flow should reserve more bottom space than Clear');
});

// 2. Non-blocking grid play while cards are available
await test('Grid stays playable while cards are offered in dock', () => {
  const h = createHarness({ modeId: 'linkFlow' });
  h.stepMs(1000);

  h.engine.debugTriggerCardOffer();
  const lastOffer = h.offers[h.offers.length - 1];
  assert.equal(lastOffer.cards.length, 2);
  assert.equal(lastOffer.meta.urgent, false);
  assert.equal(lastOffer.meta.replaced, false);

  const movesBefore = h.engine.getSummaryState().movesLeft;
  const pair = h.findValidPair();
  assert.ok(pair, 'Board should have a valid pair');
  h.dragChain(pair);
  h.stepMs(1200);

  assert.equal(h.engine.getSummaryState().movesLeft, movesBefore - 1);
  assert.ok(h.engine.getSummaryState().score > 0);
  assert.equal(h.engine.getSummaryState().hasPendingCardChoices, true);
  assert.equal(h.getGameOver(), null);
});

// 3. Overwrite old cards on next recharge
await test('Next recharge overwrites unused cards with replaced feedback', () => {
  const h = createHarness({
    modeId: 'linkFlow',
    overrides: {
      moves: {
        initialMoves: 10,
        rechargeBase: 1,
        rechargeStep: 0,
        pairCharge: 2,
      },
    },
  });
  h.stepMs(1000);

  const pair1 = h.findValidPair();
  h.dragChain(pair1);
  h.stepMs(1200);
  const firstOffer = h.offers[h.offers.length - 1];
  assert.equal(firstOffer.cards.length, 2);
  assert.equal(firstOffer.meta.replaced, false);

  // Do NOT pick a card; play move 2 (triggers 2nd recharge -> unlocks 6th color + overwrites cards)
  const pair2 = h.findValidPair();
  h.dragChain(pair2);
  h.stepMs(1200);
  const secondOffer = h.offers[h.offers.length - 1];
  assert.equal(secondOffer.cards.length, 2);
  assert.equal(secondOffer.meta.replaced, true);
  assert.equal(h.engine.getRenderState().statusBanner?.text, '6° COLORE SBLOCCATO!');

  // Wait for unlock banner to expire, then trigger 3rd recharge -> shows CARTE AGGIORNATE banner
  h.stepMs(1500);
  const pair3 = h.findValidPair();
  h.dragChain(pair3);
  h.stepMs(1200);
  const thirdOffer = h.offers[h.offers.length - 1];
  assert.equal(thirdOffer.cards.length, 2);
  assert.equal(thirdOffer.meta.replaced, true);
  assert.equal(h.engine.getRenderState().statusBanner?.text, 'CARTE AGGIORNATE');
});

// 4A. 0 moves with pending cards -> NO Game Over, grid locked, urgent dock signal, unlocks after card pick
await test('0 moves with active cards: no Game Over, grid locked, urgent dock, unlocks after pick', () => {
  const h = createHarness({
    modeId: 'linkFlow',
    overrides: {
      moves: {
        initialMoves: 1,
        rechargeBase: 99,
      },
    },
  });
  h.stepMs(1000);

  h.engine.debugTriggerCardOffer();
  const initialOffer = h.offers[h.offers.length - 1];
  assert.equal(initialOffer.cards.length, 2);

  // Spend the last move
  const pair = h.findValidPair();
  h.dragChain(pair);
  h.stepMs(1500);

  assert.equal(h.engine.getSummaryState().movesLeft, 0);
  assert.equal(h.getGameOver(), null, 'Must NOT trigger Game Over when cards are available');
  const urgentOffer = h.offers[h.offers.length - 1];
  assert.equal(urgentOffer.meta.urgent, true, 'Dock should receive urgent=true signal');
  assert.equal(h.engine.getFramePolicy(h.getNow()), 'idle', 'Frame policy should sleep at 0 moves');

  // Attempt drag on grid while at 0 moves -> must be blocked and nudge dock
  const pairBlocked = h.findValidPair();
  const movesUsedBefore = h.engine.getTelemetry().movesMade;
  const offerCountBefore = h.offers.length;
  h.dragChain(pairBlocked);
  assert.equal(h.engine.getRenderState().activeChain.length, 0);
  assert.equal(h.engine.getTelemetry().movesMade, movesUsedBefore);
  assert.ok(h.offers.length > offerCountBefore);
  assert.equal(h.offers[h.offers.length - 1].meta.nudge, true);

  // Pick a card -> moves restored, dock cleared, grid unlocked
  const chosenId = urgentOffer.cards[0].id;
  assert.equal(h.engine.chooseCard(chosenId), true);
  assert.ok(h.engine.getSummaryState().movesLeft >= 2);
  assert.equal(h.offers[h.offers.length - 1].cards, null);

  h.stepMs(1000);
  const pairAfter = h.findValidPair();
  const movesBeforeAfter = h.engine.getSummaryState().movesLeft;
  h.dragChain(pairAfter);
  h.stepMs(1200);
  assert.equal(h.engine.getSummaryState().movesLeft, movesBeforeAfter - 1);
});

// 4B. 0 moves and NO pending cards -> triggers Game Over
await test('0 moves with no cards triggers Game Over', () => {
  const h = createHarness({
    modeId: 'linkFlow',
    overrides: {
      moves: {
        initialMoves: 1,
        rechargeBase: 99,
      },
    },
  });
  h.stepMs(1000);

  const pair = h.findValidPair();
  h.dragChain(pair);
  h.stepMs(1500);

  assert.notEqual(h.getGameOver(), null, 'Game Over must trigger at 0 moves without cards');
  assert.equal(h.engine.getSummaryState().movesLeft, 0);
});

// 4C. Last move fills recharge bar -> saves player with urgent cards, no Game Over
await test('Last move reaching recharge threshold offers urgent cards and prevents Game Over', () => {
  const h = createHarness({
    modeId: 'linkFlow',
    overrides: {
      moves: {
        initialMoves: 1,
        rechargeBase: 1,
        pairCharge: 2,
      },
    },
  });
  h.stepMs(1000);

  const pair = h.findValidPair();
  h.dragChain(pair);
  h.stepMs(1500);

  assert.equal(h.getGameOver(), null);
  assert.equal(h.engine.getSummaryState().movesLeft, 0);
  const lastOffer = h.offers[h.offers.length - 1];
  assert.equal(lastOffer.cards.length, 2);
  assert.equal(lastOffer.meta.urgent, true);
});

// 5. Tap card during active drag
await test('Activating card during active drag safely cancels drag and ignores stale pointerup', () => {
  const h = createHarness({ modeId: 'linkFlow' });
  h.stepMs(1000);

  h.engine.debugTriggerCardOffer();
  const offer = h.offers[h.offers.length - 1].cards;
  const specialCard = offer.find((c) => c.kind === 'special') || offer[0];

  const pair = h.findValidPair();
  const movesBefore = h.engine.getSummaryState().movesLeft;
  h.dragChain(pair, { release: false, pointerId: 7 });
  assert.equal(h.engine.getRenderState().activeChain.length, 2);

  assert.equal(h.engine.chooseCard(specialCard.id), true);
  assert.equal(h.engine.getRenderState().activeChain.length, 0);
  assert.equal(
    h.engine.getSummaryState().movesLeft,
    Math.min(LINK_CONFIG.moves.maxMovesCap, movesBefore + specialCard.moves)
  );

  // Stale pointerup from aborted drag must NOT commit chain or spend a move
  const plast = h.cellCenter(pair[1]);
  h.engine.handlePointerUp({ pointerId: 7, x: plast.x, y: plast.y }, h.getNow() + 16, h.metrics, {
    isPlaying: true,
  });
  assert.equal(h.engine.getTelemetry().movesMade, 0);
});

// 6. Tap special card during active cascade -> defers spawnSpecialNode cleanly until settle
await test('Activating special card during active cascade defers spawn safely until board settles', () => {
  const h = createHarness({
    modeId: 'linkFlow',
    overrides: {
      moves: { rechargeBase: 99 },
      animation: { cascadeStaggerMs: 60, cascadeEndHoldMs: 80 },
    },
  });
  h.stepMs(1000);

  let specialCard = null;
  for (let tries = 0; tries < 20 && !specialCard; tries += 1) {
    h.engine.debugTriggerCardOffer();
    const offer = h.offers[h.offers.length - 1].cards;
    specialCard = offer.find((c) => c.kind === 'special') || null;
  }
  assert.ok(specialCard, 'Draft should offer a special card');

  let chain = h.findValidChain(3);
  if (!chain) chain = h.findValidPair();
  const movesBefore = h.engine.getSummaryState().movesLeft;

  h.dragChain(chain); // starts pendingCascade immediately on pointerup
  const picked = h.engine.chooseCard(specialCard.id);
  assert.equal(picked, true);
  assert.equal(h.offers[h.offers.length - 1].cards, null);
  assert.equal(
    h.engine.getSummaryState().movesLeft,
    Math.min(LINK_CONFIG.moves.maxMovesCap, movesBefore - 1 + specialCard.moves)
  );

  const countMidCascade = h.engine
    .getRenderState()
    .grid.flat()
    .filter((n) => n && n.special === specialCard.special).length;
  assert.equal(countMidCascade, 0, 'Special spawn should be deferred until post-cascade settle');

  h.stepMs(1800);

  const specialsAfter = h.engine
    .getRenderState()
    .grid.flat()
    .filter((n) => n && n.special === specialCard.special);
  assert.equal(specialsAfter.length, 1, 'Deferred special node must spawn cleanly after settle');
  assert.equal(specialsAfter[0].popped, false);
  assert.equal(specialsAfter[0].falling, false);
});

// 6B. New 9-card active deck invariants & mechanics (Arco, Convergenza, Calamita, Surge, Impatto, Beam parity)
await test('9 active cards: zero passive perks, moves >= 1, Arco/Convergenza/Calamita/Surge/Impatto & Beam parity work', () => {
  const cfg = resolveLinkConfig('linkFlow');
  assert.equal(cfg.cards.deck.length, 9);
  assert.equal(cfg.cards.deck.some((c) => c.kind === 'perk'), false, 'Zero passive perks allowed');
  assert.equal(cfg.cards.deck.every((c) => c.moves >= 1), true, 'Every card must grant >= 1 move');

  // 1) Arco (spark): hits up to 5 nearest normal nodes of chain color
  const board = createLinkBoard(cfg);
  board.reset(cfg, 5);
  for (let i = 0; i < 40; i += 1) if (!board.updatePhysics(0.05, 0).anyMoving) break;
  const grid = board.getGrid();
  // Ensure plenty of type 0 nodes exist
  for (let r = 0; r < 4; r += 1) {
    for (let c = 0; c < 4; c += 1) {
      grid[r][c].type = 0;
      grid[r][c].special = null;
    }
  }
  const normalStart = grid[0][0];
  const sparkNode = grid[0][1];
  sparkNode.special = 'spark';
  sparkNode.type = -1;
  const sparkRes = resolveChainSpecialEffects([normalStart, sparkNode], board, cfg);
  assert.equal(sparkRes.sparkArcs.length, 5, 'Arco should hit 5 nearest same-color nodes');
  assert.equal(sparkRes.extraNodes.length, 5);

  // 2) Beam parity charge vs Nova blast charge
  const novaReward = computeChainReward({
    totalNodes: 7, rawChainLen: 2, indirectBlastCount: 5, beamIndirectCount: 0,
    isLoop: false, combo: 0, surgeActive: false, cfg,
  });
  const beamReward = computeChainReward({
    totalNodes: 7, rawChainLen: 2, indirectBlastCount: 5, beamIndirectCount: 5,
    isLoop: false, combo: 0, surgeActive: false, cfg,
  });
  assert.ok(beamReward.chargeGain > novaReward.chargeGain, 'Beam indirect charge should use 0.55 parity factor');

  // 3) Surge: x2 score + +50% charge capped at +6
  const baseRew = computeChainReward({
    totalNodes: 10, rawChainLen: 10, indirectBlastCount: 0,
    isLoop: false, combo: 0, surgeActive: false, cfg,
  });
  const surgeRew = computeChainReward({
    totalNodes: 10, rawChainLen: 10, indirectBlastCount: 0,
    isLoop: false, combo: 0, surgeActive: true, cfg,
  });
  assert.equal(surgeRew.scoreGain, baseRew.scoreGain * 2);
  assert.equal(Number((surgeRew.chargeGain - baseRew.chargeGain).toFixed(2)), 6, 'Surge bonus charge must cap at +6');

  // 4) Impatto: 3x3 on tail node only when chain >= 4
  const shortChain = [grid[1][0], grid[1][1], grid[1][2]];
  const longChain = [grid[1][0], grid[1][1], grid[1][2], grid[1][3]];
  const impactShort = resolveChainSpecialEffects(shortChain, board, cfg, { impactActive: true });
  assert.equal(impactShort.impactTriggered, false);
  const impactLong = resolveChainSpecialEffects(longChain, board, cfg, { impactActive: true });
  assert.equal(impactLong.impactTriggered, true);
  assert.equal(impactLong.impactCenter.id, longChain[3].id);
  assert.ok(impactLong.extraNodes.length >= 4, 'Impatto should blast 3x3 around tail node');

  // 5) Convergenza: converts up to 6 rarest normal nodes into dominant color, preserves specials
  const specialsBeforeConv = board.countSpecial();
  const conv = board.convergeColors(6, 100);
  assert.ok(conv.convertedNodes.length >= 1 && conv.convertedNodes.length <= 6);
  assert.equal(board.countSpecial(), specialsBeforeConv, 'Convergenza must preserve special nodes');
  assert.ok(conv.convertedNodes.every((n) => n.type === conv.targetType));

  // 6) Calamita: preserves exact color counts and specials untouched
  const countsBefore = new Map();
  for (const n of grid.flat()) {
    if (n && !n.special) countsBefore.set(n.type, (countsBefore.get(n.type) || 0) + 1);
  }
  const sparkPosBefore = { col: sparkNode.col, row: sparkNode.row, special: sparkNode.special };
  board.magnetizeColors({ clusterMin: 4, clusterMax: 6 }, 200);
  const countsAfter = new Map();
  for (const n of grid.flat()) {
    if (n && !n.special) countsAfter.set(n.type, (countsAfter.get(n.type) || 0) + 1);
  }
  assert.deepEqual(countsAfter, countsBefore, 'Calamita must preserve exact color counts');
  assert.equal(board.getNode(sparkPosBefore.col, sparkPosBefore.row).special, 'spark');
});

// 6C. Engine lifecycle for Surge and Impatto buffs (consumption & preservation on < 4)
await test('Engine Surge consumes on next chain; Impatto stays armed on <4 and triggers on 4+', () => {
  const h = createHarness({
    modeId: 'linkFlow',
    overrides: {
      moves: { rechargeBase: 99, initialMoves: 10 },
      cards: {
        deck: LINK_CONFIG.cards.deck.filter((c) => c.id === 'surge' || c.id === 'impact'),
      },
    },
  });
  h.stepMs(1000);

  // Trigger offer -> must contain surge & impact
  h.engine.debugTriggerCardOffer();
  const offer1 = h.offers[h.offers.length - 1].cards;
  assert.ok(offer1.some((c) => c.id === 'impact'));
  assert.equal(h.engine.chooseCard('impact'), true);
  assert.equal(h.engine.getRenderState().activeBuffs.impact, true);

  // Commit a 2-node pair -> Impatto MUST stay armed
  const pair = h.findValidPair();
  h.dragChain(pair);
  h.stepMs(1200);
  assert.equal(h.engine.getRenderState().activeBuffs.impact, true, 'Impatto must not waste on 2-node pair');

  // Force a 4-node chain -> Impatto detonates and is consumed
  const grid = h.engine.getRenderState().grid;
  for (let c = 0; c < 4; c += 1) {
    grid[3][c].type = 0;
    grid[3][c].special = null;
  }
  h.dragChain([grid[3][0], grid[3][1], grid[3][2], grid[3][3]]);
  assert.equal(h.engine.getRenderState().activeBuffs.impact, false, 'Impatto must consume on 4+ chain');
  h.stepMs(1400);

  // Arm Surge (+1 move) -> consumed on very next chain
  h.engine.debugTriggerCardOffer();
  const movesBeforeSurge = h.engine.getSummaryState().movesLeft;
  assert.equal(h.engine.chooseCard('surge'), true);
  assert.equal(h.engine.getSummaryState().movesLeft, movesBeforeSurge + 1);
  assert.equal(h.engine.getRenderState().activeBuffs.surge, true);
  const pair2 = h.findValidPair();
  h.dragChain(pair2);
  assert.equal(h.engine.getRenderState().activeBuffs.surge, false, 'Surge must consume on next chain');
});

// 7. Frame policy with cards in dock
await test('getFramePolicy sleeps when board is calm and keeps idle-ambient with live special nodes', () => {
  const h = createHarness({ modeId: 'linkFlow' });
  h.stepMs(2000);
  assert.equal(h.engine.getFramePolicy(h.getNow()), 'idle');

  h.engine.debugTriggerCardOffer();
  h.stepMs(1000);
  assert.equal(h.engine.getFramePolicy(h.getNow()), 'idle');

  h.engine.debugSpawnSpecial('nova');
  h.stepMs(1000);
  assert.equal(h.engine.getFramePolicy(h.getNow()), 'idle-ambient');
});

// 8. LinkClear & Classic regression checks
await test('linkClear and classic modes remain completely unaffected', () => {
  const hClear = createHarness({ modeId: 'linkClear' });
  hClear.stepMs(1000);
  const remBefore = hClear.engine.getSummaryState().remainingNodes;
  const pair = hClear.findValidPair();
  assert.ok(pair);
  hClear.dragChain(pair);
  hClear.stepMs(1500);
  assert.equal(hClear.engine.getSummaryState().remainingNodes, remBefore - 2);
  assert.equal(hClear.offers.filter((o) => o.cards !== null).length, 0);

  const classic = createClassicEngine({ audio: createStubAudio(), effects: createEffects() });
  classic.bindHost({
    vibrate() {},
    getMetrics: () => ({ width: 390, height: 844, dpr: 2, safeAreaTop: 0 }),
    triggerGameOver() {},
  });
  classic.start('arcade', 0);
  classic.update(500, 0.016);
  assert.equal(classic.getSummaryState().modeId ?? 'arcade', 'arcade');
});

// 9. UI #card-dock short-tap vs 260ms long-press state machine
await test('UI #card-dock: short tap activates; 260ms long-press shows tooltip & releases without activating', async () => {
  class FakeClassList {
    constructor() { this.set = new Set(); }
    add(...cls) { cls.forEach((c) => this.set.add(c)); }
    remove(...cls) { cls.forEach((c) => this.set.delete(c)); }
    toggle(c, force) {
      if (force === undefined) {
        if (this.set.has(c)) this.set.delete(c);
        else this.set.add(c);
      } else if (force) this.set.add(c);
      else this.set.delete(c);
    }
    contains(c) { return this.set.has(c); }
  }

  class FakeElement {
    constructor(tag = 'div', id = '') {
      this.tagName = tag.toUpperCase();
      this.id = id;
      this.hidden = false;
      this.textContent = '';
      this.dataset = {};
      this.attributes = {};
      this.classList = new FakeClassList();
      this.children = [];
      this.listeners = new Map();
      this.style = {
        props: {},
        setProperty(k, v) { this.props[k] = v; },
      };
      this._innerHTML = '';
      this.offsetWidth = 100;
      this.captured = new Set();
    }
    set innerHTML(val) {
      this._innerHTML = val;
      if (val === '') this.children = [];
    }
    get innerHTML() { return this._innerHTML; }
    setAttribute(k, v) { this.attributes[k] = String(v); }
    getAttribute(k) { return this.attributes[k]; }
    appendChild(child) { this.children.push(child); return child; }
    querySelector(sel) {
      if (sel === '.card-dock-moves') {
        if (!this._movesEl) this._movesEl = new FakeElement('span');
        return this._movesEl;
      }
      return null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatch(type, event = {}) {
      const ev = {
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        ...event,
      };
      for (const fn of this.listeners.get(type) || []) fn(ev);
      return ev;
    }
    setPointerCapture(id) { this.captured.add(id); }
    hasPointerCapture(id) { return this.captured.has(id); }
    releasePointerCapture(id) { this.captured.delete(id); }
  }

  const ids = [
    'pause-btn', 'countdown-overlay', 'countdown-value', 'menu-overlay',
    'menu-settings-btn', 'family-badge-classic', 'family-badge-link-clear',
    'mode-meta-zen', 'mode-meta-arcade', 'mode-meta-hardcore',
    'mode-meta-linkFlow', 'mode-meta-linkClear', 'play-btn',
    'pause-overlay', 'pause-title', 'pause-mode-pill', 'setting-audio',
    'volume-row', 'setting-volume', 'setting-volume-value', 'setting-haptics',
    'pause-actions', 'resume-btn', 'restart-btn', 'pause-menu-btn',
    'settings-close-actions', 'settings-close-btn', 'gameover-overlay',
    'card-dock', 'card-dock-tooltip', 'card-dock-tooltip-title',
    'card-dock-tooltip-badge', 'card-dock-tooltip-desc', 'card-dock-prompt',
    'card-dock-list', 'gameover-mode-pill', 'gameover-new-best', 'gameover-score',
    'gameover-stats-grid', 'gameover-best', 'gameover-combo', 'gameover-third-label',
    'gameover-wave', 'gameover-duration-box', 'gameover-duration', 'retry-btn',
    'gameover-menu-btn',
  ];
  const byId = new Map(ids.map((id) => [id, new FakeElement('div', id)]));

  const prevDocument = globalThis.document;
  globalThis.document = {
    documentElement: new FakeElement('html'),
    getElementById: (id) => byId.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => new FakeElement(tag),
  };

  try {
    const chosen = [];
    const ui = createUI({
      initialSettings: { audioEnabled: true, masterVolume: 0.85, hapticsEnabled: true },
      initialStats: { arcadeBestScore: 0, hardcoreBestScore: 0, zenBestCombo: 0, modes: {} },
      onChooseCard: (id) => chosen.push(id),
    });

    const novaCard = LINK_CONFIG.cards.deck.find((c) => c.id === 'nova');
    const reserveCard = LINK_CONFIG.cards.deck.find((c) => c.id === 'reserve');
    const sampleCards = [novaCard, reserveCard]; // nova (+2), reserve (+4)
    ui.syncPhase({ phase: 'playing', modeId: 'linkFlow', resuming: false, resumeStep: 0 });
    ui.showCardChoices(sampleCards, { urgent: false, replaced: false });

    const dock = byId.get('card-dock');
    const list = byId.get('card-dock-list');
    const tooltip = byId.get('card-dock-tooltip');
    const prompt = byId.get('card-dock-prompt');
    const pauseBtn = byId.get('pause-btn');

    assert.equal(dock.hidden, false);
    assert.equal(pauseBtn.hidden, false, 'Pause button must remain visible with non-blocking dock');
    assert.equal(prompt.hidden, true);
    assert.equal(list.children.length, 2);
    assert.equal(list.children[0]._movesEl.textContent, '+2');
    assert.equal(list.children[1]._movesEl.textContent, '+4');

    // Contextmenu blocked
    const ctxEv = list.children[0].dispatch('contextmenu');
    assert.equal(ctxEv.defaultPrevented, true);

    // Long press (>260ms): shows tooltip, release hides tooltip WITHOUT activating card
    list.children[0].dispatch('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 780 });
    assert.equal(tooltip.hidden, true);
    await new Promise((r) => setTimeout(r, 290));
    assert.equal(tooltip.hidden, false, 'Tooltip should open after ~260ms long-press');
    assert.equal(byId.get('card-dock-tooltip-title').textContent, sampleCards[0].title);
    assert.equal(byId.get('card-dock-tooltip-badge').textContent, sampleCards[0].badge);
    assert.equal(byId.get('card-dock-tooltip-desc').textContent, sampleCards[0].desc);

    list.children[0].dispatch('pointerup', { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 780 });
    assert.equal(tooltip.hidden, true, 'Tooltip must close on pointerup');
    assert.equal(chosen.length, 0, 'Releasing after long-press MUST NOT activate card');

    // Drag-off cancel: does NOT activate card
    list.children[1].dispatch('pointerdown', { pointerId: 2, pointerType: 'touch', clientX: 200, clientY: 780 });
    list.children[1].dispatch('pointermove', { pointerId: 2, pointerType: 'touch', clientX: 240, clientY: 780 });
    list.children[1].dispatch('pointerup', { pointerId: 2, pointerType: 'touch', clientX: 240, clientY: 780 });
    assert.equal(chosen.length, 0);

    // Short tap (<260ms): activates card immediately
    list.children[1].dispatch('pointerdown', { pointerId: 3, pointerType: 'touch', clientX: 200, clientY: 780 });
    await new Promise((r) => setTimeout(r, 60));
    list.children[1].dispatch('pointerup', { pointerId: 3, pointerType: 'touch', clientX: 202, clientY: 781 });
    assert.deepEqual(chosen, ['reserve']);

    // Urgent state shows prompt
    ui.showCardChoices(sampleCards, { urgent: true, replaced: false });
    assert.equal(dock.classList.contains('is-urgent'), true);
    assert.equal(prompt.hidden, false);

    // Pause hides dock cleanly
    ui.syncPhase({ phase: 'paused', modeId: 'linkFlow', resuming: false, resumeStep: 0 });
    assert.equal(dock.hidden, true);

    // All 9 cards render unique SVG icons and valid +N badges
    ui.syncPhase({ phase: 'playing', modeId: 'linkFlow', resuming: false, resumeStep: 0 });
    const iconSet = new Set();
    for (const card of LINK_CONFIG.cards.deck) {
      ui.showCardChoices([card], { urgent: false, replaced: true });
      assert.equal(list.children.length, 1);
      assert.equal(list.children[0]._movesEl.textContent, `+${card.moves}`);
      const svgMatch = list.children[0].innerHTML.match(/<svg[\s\S]*?<\/svg>/);
      assert.ok(svgMatch, `Card ${card.id} must render an SVG icon`);
      iconSet.add(svgMatch[0]);
    }
    assert.equal(iconSet.size, 9, 'All 9 active cards must have distinct SVG icons');
  } finally {
    globalThis.document = prevDocument;
  }
});

// 10. Static architecture & CSS performance invariants
await test('Static HTML/CSS/module invariants (no modal overlay, no backdrop-filter on dock, clean imports)', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  const lab = fs.readFileSync(path.join(ROOT, 'link-lab.html'), 'utf8');
  const uiSrc = fs.readFileSync(path.join(ROOT, 'src/core/ui.js'), 'utf8');

  assert.equal(html.includes('card-choice-overlay'), false, 'Old modal overlay must be removed from index.html');
  assert.equal(html.includes('id="card-dock"'), true);
  assert.equal(html.includes('0 mosse · scegli una carta'), true);

  const dockCssStart = css.indexOf('.card-dock {');
  const dockCssEnd = css.indexOf('/* ---------- Game Over ---------- */');
  const dockCss = css.slice(dockCssStart, dockCssEnd);
  assert.equal(dockCss.includes('backdrop-filter'), false, 'Dock CSS must NOT use backdrop-filter');
  assert.equal(dockCss.includes('pointer-events: none;'), true);
  assert.equal(dockCss.includes('pointer-events: auto;'), true);

  const labDockStart = lab.indexOf('.lab-card-dock {');
  const labDockEnd = lab.indexOf('.stage-actions {');
  const labDockCss = lab.slice(labDockStart, labDockEnd);
  assert.equal(labDockCss.includes('backdrop-filter'), false, 'Lab dock CSS must NOT use backdrop-filter');
  assert.equal(lab.includes('card-offer-banner'), false, 'Old blocking lab card modal must be removed');

  const imports = [...uiSrc.matchAll(/^import\s.+from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ['../config.js'], 'src/core/ui.js must only import ../config.js');

  const audioSrc = fs.readFileSync(path.join(ROOT, 'src/core/audio.js'), 'utf8');
  const effectsSrc = fs.readFileSync(path.join(ROOT, 'src/core/effects.js'), 'utf8');
  const audioImports = [...audioSrc.matchAll(/^import\s.+from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  const effectsImports = [...effectsSrc.matchAll(/^import\s.+from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  assert.deepEqual(audioImports, ['../config.js'], 'src/core/audio.js must only import ../config.js');
  assert.deepEqual(effectsImports, ['../config.js'], 'src/core/effects.js must only import ../config.js');
});

// 11. Chain escalation 2-tier system (live drag + backtracking + climax release + configurable haptics)
await test('Chain escalation: config thresholds (Flow 6/10, Clear 6/9), live drag, backtrack & climax release', () => {
  const flowCfg = resolveLinkConfig('linkFlow');
  const clearCfg = resolveLinkConfig('linkClear');
  assert.equal(flowCfg.chainEscalation.tier1.minManualChain, 6);
  assert.equal(flowCfg.chainEscalation.tier1.minTotalNodes, 9);
  assert.equal(flowCfg.chainEscalation.tier2.minManualChain, 10);
  assert.equal(flowCfg.chainEscalation.tier2.minTotalNodes, 14);
  assert.equal(clearCfg.chainEscalation.tier2.minManualChain, 9);
  assert.equal(clearCfg.chainEscalation.tier2.minTotalNodes, 14);

  // Pure tier evaluation (hybrid max of manual vs total)
  assert.equal(computeChainEscalationTier({ manualLen: 5, totalNodes: 5, cfg: flowCfg }), 0);
  assert.equal(computeChainEscalationTier({ manualLen: 6, totalNodes: 6, cfg: flowCfg }), 1);
  assert.equal(computeChainEscalationTier({ manualLen: 3, totalNodes: 9, cfg: flowCfg }), 1);
  assert.equal(computeChainEscalationTier({ manualLen: 10, totalNodes: 10, cfg: flowCfg }), 2);
  assert.equal(computeChainEscalationTier({ manualLen: 4, totalNodes: 14, cfg: flowCfg }), 2);
  assert.equal(computeChainEscalationTier({ manualLen: 9, totalNodes: 9, cfg: clearCfg }), 2);
  assert.equal(
    computeChainEscalationTier({
      manualLen: 12,
      totalNodes: 20,
      cfg: resolveLinkConfig('linkFlow', { chainEscalation: { enabled: false } }),
    }),
    0
  );

  // Gameplay balance invariant: reward is identical with escalation enabled vs disabled
  const disabledCfg = resolveLinkConfig('linkFlow', { chainEscalation: { enabled: false } });
  const rOn = computeChainReward({
    totalNodes: 14, rawChainLen: 10, indirectBlastCount: 4, isLoop: false, combo: 2, surgeActive: false, cfg: flowCfg,
  });
  const rOff = computeChainReward({
    totalNodes: 14, rawChainLen: 10, indirectBlastCount: 4, isLoop: false, combo: 2, surgeActive: false, cfg: disabledCfg,
  });
  assert.deepEqual(rOn, rOff);

  // Live drag escalation, backtrack, re-cross & Tier 2 climax release with custom haptics config
  const customHaptics = {
    thresholdUpTier1: [11, 22, 33],
    thresholdUpTier2: [12, 24, 36],
    releaseTier1: [13, 26],
    releaseTier2: [14, 28, 42],
  };
  const h = createHarness({
    modeId: 'linkFlow',
    overrides: {
      moves: { rechargeBase: 999 },
      chainEscalation: { hapticsParams: customHaptics },
    },
  });
  h.stepMs(1000);

  // Paint a snake of 10 same-color normal nodes across rows 0..1
  const grid = h.engine.getRenderState().grid;
  const snake = [
    grid[0][0], grid[0][1], grid[0][2], grid[0][3], grid[0][4], grid[0][5],
    grid[1][5], grid[1][4], grid[1][3], grid[1][2],
  ];
  for (const n of snake) {
    n.type = 0;
    n.special = null;
  }

  // Drag first 5 nodes -> still tier 0
  h.dragChain(snake.slice(0, 5), { release: false, pointerId: 3 });
  assert.equal(h.engine.getRenderState().liveEscalationTier, 0);

  // Step onto 6th node -> crosses Tier 1
  const p5 = h.cellCenter(snake[5]);
  h.stepMs(16);
  h.engine.handlePointerMove({ pointerId: 3, x: p5.x, y: p5.y }, h.getNow(), h.metrics);
  assert.equal(h.engine.getRenderState().liveEscalationTier, 1);
  assert.equal(h.engine.getRenderState().thresholdPulse?.tier, 1);
  assert.ok(h.audio.calls.some((c) => c[0] === 'linkThreshold' && c[1] === 1));
  assert.deepEqual(h.vibrations[h.vibrations.length - 1], customHaptics.thresholdUpTier1);

  // Backtrack onto 5th node -> drops cleanly back to tier 0
  const p4 = h.cellCenter(snake[4]);
  h.stepMs(16);
  h.engine.handlePointerMove({ pointerId: 3, x: p4.x, y: p4.y }, h.getNow(), h.metrics);
  assert.equal(h.engine.getRenderState().liveEscalationTier, 0);

  // Re-enter 6th through 10th node -> crosses Tier 1 again and then Tier 2
  for (let i = 5; i < snake.length; i += 1) {
    const pi = h.cellCenter(snake[i]);
    h.stepMs(16);
    h.engine.handlePointerMove({ pointerId: 3, x: pi.x, y: pi.y }, h.getNow(), h.metrics);
  }
  assert.equal(h.engine.getRenderState().liveEscalationTier, 2);
  assert.equal(h.engine.getRenderState().thresholdPulse?.tier, 2);
  assert.ok(h.audio.calls.some((c) => c[0] === 'linkThreshold' && c[1] === 2));
  assert.deepEqual(h.vibrations[h.vibrations.length - 1], customHaptics.thresholdUpTier2);

  // Release -> run cascade (10 nodes * 30ms stagger = 270ms) and verify Tier 2 climax release
  const plast = h.cellCenter(snake[snake.length - 1]);
  h.stepMs(16);
  h.engine.handlePointerUp({ pointerId: 3, x: plast.x, y: plast.y }, h.getNow(), h.metrics, {
    isPlaying: true,
  });
  h.stepMs(320);

  const st = h.engine.getRenderState();
  assert.equal(st.boardFlash?.tier, 2, 'Tier 2 release should trigger boardFlash tier 2');
  assert.equal(st.milestone?.bumpDurationMs, 0, 'Tier 2 outer pulse should not bump HUD right counter');
  assert.ok(st.effects.some((fx) => fx.kind === 'shockwave'), 'Should spawn shockwave effect');
  assert.ok(st.effects.some((fx) => fx.kind === 'polyWave'), 'Should spawn polyWave effect');
  assert.ok(st.effects.some((fx) => fx.kind === 'glintSparks'), 'Should spawn glintSparks effect');
  assert.ok(h.audio.calls.some((c) => c[0] === 'linkClimax' && c[1] === 2));
  assert.ok(
    h.audio.calls.some((c) => c[0] === 'burstHit' && c[2] === true && c[3] === true),
    'Last burstHit should set skipCompleteChime=true when escalation audio handles climax'
  );
  assert.ok(
    h.vibrations.some((v) => JSON.stringify(v) === JSON.stringify(customHaptics.releaseTier2)),
    'Release should use configured hapticsParams.releaseTier2'
  );

  // Let all transient effects expire -> engine returns cleanly to idle
  h.stepMs(2500);
  assert.equal(h.engine.getRenderState().boardFlash, null);
  assert.equal(h.engine.getRenderState().thresholdPulse, null);
  assert.equal(h.engine.getFramePolicy(h.getNow()), 'idle');
});

// 12. Nova & Beam 6+ Overcharge (13-cell star & +/x cross laser)
await test('Nova & Beam 6+ Overcharge: base below 6, 13-cell star & +/x cross at 6+', () => {
  const cfg = resolveLinkConfig('linkFlow');
  const board = createLinkBoard(cfg);
  board.reset(cfg, 5);
  for (let i = 0; i < 40; i += 1) if (!board.updatePhysics(0.05, 0).anyMoving) break;
  const grid = board.getGrid();

  // Clear all specials and normalize grid
  for (let r = 0; r < grid.length; r += 1) {
    for (let c = 0; c < grid[r].length; c += 1) {
      grid[r][c].type = 0;
      grid[r][c].special = null;
    }
  }

  // Place Nova at center (3, 3) and test 5-node chain vs 6-node chain
  const nova = grid[3][3];
  nova.special = 'nova';
  nova.type = -1;
  const chain5Nova = [grid[0][0], grid[1][0], grid[2][0], grid[2][1], grid[2][2]];
  // Put Nova at the end of a 5-node and 6-node contiguous chain
  const chain5WithNova = [grid[1][1], grid[1][2], grid[2][2], grid[2][3], nova];
  const resNova5 = resolveChainSpecialEffects(chain5WithNova, board, cfg);
  assert.equal(resNova5.novaOvercharged, false, '5-node chain must NOT overcharge Nova');
  assert.equal(resNova5.blastNodeIds.has(grid[3][5].id), false, '5-node Nova must not hit radius-2 tip (5,3)');
  assert.equal(resNova5.blastNodeIds.has(grid[5][3].id), false, '5-node Nova must not hit radius-2 tip (3,5)');

  const chain6WithNova = [grid[0][1], ...chain5WithNova];
  const resNova6 = resolveChainSpecialEffects(chain6WithNova, board, cfg);
  assert.equal(resNova6.novaOvercharged, true, '6-node chain must overcharge Nova');
  // All 4 cardinal tips (3,1), (3,5), (1,3), (5,3) must be blasted
  assert.equal(resNova6.blastNodeIds.has(grid[1][3].id), true, 'Overcharged Nova must hit North tip');
  assert.equal(resNova6.blastNodeIds.has(grid[5][3].id), true, 'Overcharged Nova must hit South tip');
  assert.equal(resNova6.blastNodeIds.has(grid[3][1].id), true, 'Overcharged Nova must hit West tip');
  assert.equal(resNova6.blastNodeIds.has(grid[3][5].id), true, 'Overcharged Nova must hit East tip');

  // Impatto buff on a 6-node chain without Nova must stay 3x3 (not expanded to 13 cells)
  nova.special = null;
  nova.type = 0;
  const resImpact6 = resolveChainSpecialEffects(chain6WithNova, board, cfg, { impactActive: true });
  assert.equal(resImpact6.impactTriggered, true);
  assert.equal(resImpact6.blastNodeIds.has(grid[5][3].id), false, 'Impatto must stay 3x3');

  // Place Beam at center (3, 3): orthogonal entry (from (2,3) -> horizontal dc=1, dr=0)
  const beam = grid[3][3];
  beam.special = 'beam';
  beam.type = -1;
  const chain5BeamOrtho = [grid[1][0], grid[2][0], grid[3][0], grid[3][1], grid[3][2]];
  // Make it length 5 ending on beam:
  const c5Ortho = [grid[2][0], grid[3][0], grid[3][1], grid[3][2], beam];
  const resBeam5 = resolveChainSpecialEffects(c5Ortho, board, cfg);
  assert.equal(resBeam5.beamOvercharged, false, '5-node chain must NOT overcharge Beam');
  assert.equal(resBeam5.beamRays.length, 1, '5-node Beam fires single ray');
  assert.equal(resBeam5.blastNodeIds.has(grid[3][6].id), true, 'Horizontal ray hits row 3');
  assert.equal(resBeam5.blastNodeIds.has(grid[7][3].id), false, 'Single horizontal ray must not hit col 3');

  const c6Ortho = [grid[1][0], ...c5Ortho];
  const resBeam6Ortho = resolveChainSpecialEffects(c6Ortho, board, cfg);
  assert.equal(resBeam6Ortho.beamOvercharged, true, '6-node chain must overcharge Beam');
  assert.equal(resBeam6Ortho.beamRays.length, 2, 'Overcharged orthogonal Beam fires + cross (2 rays)');
  assert.equal(resBeam6Ortho.blastNodeIds.has(grid[3][6].id), true, 'Cross + hits row 3');
  assert.equal(resBeam6Ortho.blastNodeIds.has(grid[7][3].id), true, 'Cross + hits col 3');
  assert.equal(resBeam6Ortho.blastNodeIds.has(grid[0][3].id), true, 'Cross + hits top of col 3');

  // Diagonal entry into Beam at (3,3) from (2,2) -> (dc=1, dr=1), perpendicular (-1, 1) forms ×
  const c6Diag = [grid[0][0], grid[0][1], grid[1][1], grid[1][2], grid[2][2], beam];
  const resBeam6Diag = resolveChainSpecialEffects(c6Diag, board, cfg);
  assert.equal(resBeam6Diag.beamOvercharged, true);
  assert.equal(resBeam6Diag.beamRays.length, 2, 'Overcharged diagonal Beam fires × cross (2 rays)');
  assert.equal(resBeam6Diag.blastNodeIds.has(grid[6][6].id), true, 'Cross × hits main diagonal \\');
  assert.equal(resBeam6Diag.blastNodeIds.has(grid[0][6].id), true, 'Cross × hits anti-diagonal /');
  assert.equal(resBeam6Diag.blastNodeIds.has(grid[6][0].id), true, 'Cross × hits lower anti-diagonal /');
});

const failed = results.filter((r) => !r.ok);
console.log(`\nSummary: ${results.length - failed.length}/${results.length} passed`);
if (failed.length > 0) {
  process.exit(1);
}
