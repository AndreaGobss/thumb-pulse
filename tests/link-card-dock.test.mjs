import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const importProject = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

const { resolveLinkConfig, LINK_CONFIG } = await importProject('src/games/link-clear/config.js');
const { createLinkClearEngine } = await importProject('src/games/link-clear/engine.js');
const { createClassicEngine } = await importProject('src/games/classic/engine.js');
const { createEffects } = await importProject('src/core/effects.js');
const { createUI } = await importProject('src/core/ui.js');

function createStubAudio() {
  const calls = [];
  return {
    calls,
    playLinkStep(step, back) { calls.push(['linkStep', step, back]); },
    playUiTick(accent) { calls.push(['uiTick', accent]); },
    playBurstHit(p) { calls.push(['burstHit', p.chainIndex, p.isComplete]); },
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
    vibrate() {},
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
await test('Config reserves bottomRatio 0.85 for linkFlow and keeps 0.90 for linkClear', () => {
  const flowCfg = resolveLinkConfig('linkFlow');
  const clearCfg = resolveLinkConfig('linkClear');
  assert.equal(flowCfg.grid.bottomRatio, 0.85);
  assert.equal(clearCfg.grid.bottomRatio, 0.90);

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

  h.engine.debugTriggerCardOffer();
  const offer = h.offers[h.offers.length - 1].cards;
  const specialCard = offer.find((c) => c.kind === 'special');
  assert.ok(specialCard, 'Slot 1 should offer a special card on clean board');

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

    const sampleCards = [LINK_CONFIG.cards.deck[0], LINK_CONFIG.cards.deck[3]]; // nova (+2), reserve (+4)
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
});

const failed = results.filter((r) => !r.ok);
console.log(`\nSummary: ${results.length - failed.length}/${results.length} passed`);
if (failed.length > 0) {
  process.exit(1);
}
