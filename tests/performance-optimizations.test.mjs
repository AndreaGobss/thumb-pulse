import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const importProject = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

const { CONFIG } = await importProject('src/config.js');
const { createStorage } = await importProject('src/core/storage.js');
const { createSession } = await importProject('src/core/session.js');
const { createHud } = await importProject('src/core/hud.js');
const { createEffects } = await importProject('src/core/effects.js');
const { createUI } = await importProject('src/core/ui.js');
const { createLinkClearEngine } = await importProject('src/games/link-clear/engine.js');
const { createClassicEngine } = await importProject('src/games/classic/engine.js');

function createMockCtx() {
  const counts = {
    clip: 0,
    rect: 0,
    arcTo: 0,
    createLinearGradient: 0,
    createRadialGradient: 0,
    fillText: 0,
  };
  const dummyGrad = { addColorStop() {} };
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: '',
    shadowBlur: 0,
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    setTransform() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    arcTo() { counts.arcTo += 1; },
    rect() { counts.rect += 1; },
    clip() { counts.clip += 1; },
    fill() {},
    stroke() {},
    setLineDash() {},
    drawImage() {},
    fillText() { counts.fillText += 1; },
    measureText(text) { return { width: String(text || '').length * 8 }; },
    createLinearGradient() { counts.createLinearGradient += 1; return dummyGrad; },
    createRadialGradient() { counts.createRadialGradient += 1; return dummyGrad; },
    counts,
  };
  return ctx;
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

// 1. Storage persistence & backward compatibility for limit60Hz
await test('Storage persists limit60Hz and defaults cleanly for legacy payloads', () => {
  const store = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
    },
  };

  try {
    // Legacy payload without limit60Hz
    store.set(
      CONFIG.storage.key,
      JSON.stringify({
        settings: { audioEnabled: false, masterVolume: 0.5, hapticsEnabled: false },
        stats: { arcadeBestScore: 1234 },
      })
    );

    const s1 = createStorage();
    assert.equal(s1.getSettings().limit60Hz, false);
    assert.equal(s1.getSettings().audioEnabled, false);
    assert.equal(s1.getStats().arcadeBestScore, 1234);

    const updated = s1.updateSettings({ limit60Hz: true });
    assert.equal(updated.limit60Hz, true);

    const s2 = createStorage();
    assert.equal(s2.getSettings().limit60Hz, true);
  } finally {
    globalThis.window = prevWindow;
  }
});

// 2. Session 60Hz limiter & high-refresh detection on simulated 120Hz & 60Hz rAF
await test('Session 60Hz limiter halves 120Hz to exact 60Hz, preserves 60Hz, and detects >75Hz displays', () => {
  const prevPerf = globalThis.performance;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;

  let wallNow = 1000;
  let nextRafId = 1;
  const rafQueue = new Map();

  globalThis.performance = { now: () => wallNow };
  globalThis.requestAnimationFrame = (cb) => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    rafQueue.delete(id);
  };

  function flushNextRaf(stepMs) {
    wallNow += stepMs;
    const first = rafQueue.entries().next().value;
    if (!first) return false;
    const [id, cb] = first;
    rafQueue.delete(id);
    cb(wallNow);
    return true;
  }

  try {
    let updateCount = 0;
    let renderCount = 0;
    let lastGameNow = 0;
    let detectedHighRefresh = false;

    const fakeGame = {
      renderer: { renderWorld() {} },
      bindHost() {},
      start() {},
      update(gameNow) {
        updateCount += 1;
        lastGameNow = gameNow;
      },
      getRenderState: () => ({}),
      getSummaryState: () => ({}),
      getFramePolicy: () => 'continuous',
    };

    const fakeStage = {
      resetVisuals() {},
      getMetrics: () => ({ width: 390, height: 844, dpr: 2, safeAreaTop: 0 }),
      render() { renderCount += 1; },
    };

    const fakeAudio = {
      resetTier() {},
      resume() {},
      suspend() {},
      unlock() {},
      playGameOver() {},
      playUiTick() {},
    };

    const session = createSession({
      stage: fakeStage,
      audio: fakeAudio,
      games: { classic: fakeGame },
      initialModeId: 'zen',
      initialLimit60Hz: true,
      onHighRefreshDetected(v) { detectedHighRefresh = v; },
    });

    session.startGame('zen');
    const rendersAtStart = renderCount;

    // 20 ticks at 120Hz (8.333ms each -> 166.67ms elapsed): must render 10 times (60Hz exact!)
    for (let i = 0; i < 20; i += 1) {
      flushNextRaf(1000 / 120);
    }
    assert.equal(updateCount, 10, `Expected 10 updates over 20 120Hz ticks, got ${updateCount}`);
    assert.equal(renderCount - rendersAtStart, 10);
    assert.equal(detectedHighRefresh, true, 'Should detect 120Hz display');
    assert.ok(
      Math.abs(lastGameNow - (20 * 1000) / 120) < 0.5,
      `Virtual clock must match real elapsed time (~166.7ms), got ${lastGameNow}`
    );

    // 10 ticks at 60Hz (16.667ms each): must render ALL 10 times (0 skipped frames)
    const updatesBefore60 = updateCount;
    for (let i = 0; i < 10; i += 1) {
      flushNextRaf(1000 / 60);
    }
    assert.equal(updateCount - updatesBefore60, 10, '60Hz display must skip 0 frames when limit60Hz is ON');

    // Disabling limit60Hz restores full 120Hz rendering
    session.setLimit60Hz(false);
    const updatesBefore120 = updateCount;
    for (let i = 0; i < 6; i += 1) {
      flushNextRaf(1000 / 120);
    }
    assert.equal(updateCount - updatesBefore120, 6, 'Unlocked 120Hz must render every tick');

    session.returnToMenu();
  } finally {
    globalThis.performance = prevPerf;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
  }
});

// 3. LinkClear drag-hold frame policy drops to low rate while stationary and wakes immediately on move
await test('LinkClear transitions to drag-hold when stationary mid-drag and returns to active on move', () => {
  const audio = {
    playLinkStep() {},
    playLinkThreshold() {},
    playLinkClimax() {},
    playUiTick() {},
    playBurstHit() {},
    playLandTick() {},
  };
  const engine = createLinkClearEngine({ audio, effects: createEffects(), initialModeId: 'linkFlow' });
  const metrics = { width: 390, height: 844, dpr: 2, safeAreaTop: 44 };
  let now = 0;
  engine.bindHost({
    vibrate() {},
    wake: () => now,
    getMetrics: () => metrics,
    triggerGameOver() {},
  });
  engine.start('linkFlow', 0);

  // Settle initial fall
  for (let i = 0; i < 60; i += 1) {
    now += 20;
    engine.update(now, 0.02);
  }
  assert.equal(engine.getFramePolicy(now), 'idle');

  // Force a 2-node same-color pair at (0,0) and (1,0)
  const grid = engine.getRenderState().grid;
  grid[0][0].type = 0;
  grid[0][0].special = null;
  grid[0][1].type = 0;
  grid[0][1].special = null;

  const layout = engine.renderer.getLayout(metrics);
  const p0 = engine.renderer.cellCenterPx(0, 0, layout);
  const p1 = engine.renderer.cellCenterPx(1, 0, layout);

  now += 16;
  engine.handlePointerDown({ pointerId: 1, x: p0.x, y: p0.y }, now, metrics);
  now += 16;
  engine.handlePointerMove({ pointerId: 1, x: p1.x, y: p1.y }, now, metrics);
  assert.equal(engine.getFramePolicy(now), 'active', 'Active immediately after moving into 2nd node');

  // Rest finger stationary for 500ms
  for (let i = 0; i < 25; i += 1) {
    now += 20;
    engine.update(now, 0.02);
  }
  assert.equal(engine.getFramePolicy(now), 'drag-hold', 'Should enter drag-hold when stationary on 2+ chain');

  // Move pointer slightly -> immediately returns to active
  now += 16;
  engine.handlePointerMove({ pointerId: 1, x: p1.x + 4, y: p1.y + 2 }, now, metrics);
  assert.equal(engine.getFramePolicy(now), 'active', 'Must return to active immediately on pointermove');
});

// 4. Zero rounded-rect ctx.clip() in HUD and zero clip/gradients on static LinkClear render
await test('HUD uses zero ctx.clip(); LinkClear avoids clip when settled and avoids gradients on mono-color chains', () => {
  const hud = createHud();
  const hudCtx = createMockCtx();
  hud.drawHud(
    hudCtx,
    390,
    44,
    {
      phase: 'playing',
      modeId: 'arcade',
      score: 1200,
      combo: 22,
      health: 75,
      maxHealth: 100,
      wave: 2,
      wavePhase: 'buildup',
    },
    1000,
    0.016,
    2
  );
  assert.equal(hudCtx.counts.clip, 0, 'HUD must not call ctx.clip()');

  const audio = {
    playLinkStep() {},
    playLinkThreshold() {},
    playLinkClimax() {},
    playUiTick() {},
    playBurstHit() {},
    playLandTick() {},
  };
  const linkEngine = createLinkClearEngine({ audio, effects: createEffects(), initialModeId: 'linkFlow' });
  const metrics = { width: 390, height: 844, dpr: 2, safeAreaTop: 44 };
  linkEngine.bindHost({ vibrate() {}, wake: () => 0, getMetrics: () => metrics, triggerGameOver() {} });
  linkEngine.start('linkFlow', 0);

  // Settle board completely
  let t = 0;
  for (let i = 0; i < 60; i += 1) {
    t += 20;
    linkEngine.update(t, 0.02);
  }
  const grid = linkEngine.getRenderState().grid;
  grid[0][0].type = 1;
  grid[0][0].special = null;
  grid[0][1].type = 1;
  grid[0][1].special = null;
  grid[0][2].type = 1;
  grid[0][2].special = null;

  const layout = linkEngine.renderer.getLayout(metrics);
  const p0 = linkEngine.renderer.cellCenterPx(0, 0, layout);
  const p1 = linkEngine.renderer.cellCenterPx(1, 0, layout);
  const p2 = linkEngine.renderer.cellCenterPx(2, 0, layout);
  linkEngine.handlePointerDown({ pointerId: 1, x: p0.x, y: p0.y }, t, metrics);
  linkEngine.handlePointerMove({ pointerId: 1, x: p1.x, y: p1.y }, t + 16, metrics);
  linkEngine.handlePointerMove({ pointerId: 1, x: p2.x, y: p2.y }, t + 32, metrics);

  const linkCtx = createMockCtx();
  linkEngine.renderer.renderWorld(
    linkCtx,
    metrics,
    { ...linkEngine.getRenderState(), phase: 'playing' },
    t + 40
  );
  assert.equal(linkCtx.counts.clip, 0, 'Settled LinkClear board must NOT call ctx.clip()');
  assert.equal(
    linkCtx.counts.createLinearGradient,
    0,
    'Mono-color LinkClear chain must NOT allocate linear gradients per frame'
  );

  // Classic smoke render with targets
  const classic = createClassicEngine({ audio: { playHit() {}, playBurstHit() {}, playMiss() {} }, effects: createEffects() });
  classic.bindHost({ vibrate() {}, getMetrics: () => metrics, triggerGameOver() {} });
  classic.start('arcade', 0);
  classic.update(1000, 0.016);
  const classicCtx = createMockCtx();
  classic.renderer.renderWorld(
    classicCtx,
    metrics,
    { ...classic.getRenderState(), phase: 'playing' },
    1000
  );
});

// 5. UI #setting-limit-60hz switch binding + static HTML/CSS/architecture invariants
await test('UI wires #setting-limit-60hz and all AGENTS.md module/CSS invariants hold', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');

  assert.equal(html.includes('id="setting-limit-60hz"'), true, 'Settings must expose 60Hz toggle');

  const dockCss = css.slice(css.indexOf('.card-dock {'), css.indexOf('/* ---------- Game Over ---------- */'));
  assert.equal(dockCss.includes('infinite'), false, 'Dock CSS must not run infinite animations over idle canvas');
  assert.equal(dockCss.includes('backdrop-filter'), false);

  // Architectural import invariants from AGENTS.md
  const inputSrc = fs.readFileSync(path.join(ROOT, 'src/core/input.js'), 'utf8');
  assert.equal([...inputSrc.matchAll(/^import\s/gm)].length, 0, 'src/core/input.js must import nothing');

  for (const coreFile of ['session.js', 'stage.js', 'audio.js', 'effects.js', 'hud.js', 'storage.js', 'ui.js']) {
    const src = fs.readFileSync(path.join(ROOT, 'src/core', coreFile), 'utf8');
    const imports = [...src.matchAll(/^import\s.+from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    assert.deepEqual(imports, ['../config.js'], `src/core/${coreFile} must only import ../config.js`);
  }

  // Test UI switch toggle
  const listeners = new Map();
  const switchEl = {
    attributes: {},
    setAttribute(k, v) { this.attributes[k] = String(v); },
    addEventListener(type, fn) { listeners.set(type, fn); },
  };
  const prevDoc = globalThis.document;
  globalThis.document = {
    documentElement: { style: { setProperty() {} } },
    getElementById: (id) => (id === 'setting-limit-60hz' ? switchEl : null),
    querySelector: () => null,
    querySelectorAll: () => [],
  };

  try {
    const changes = [];
    createUI({
      initialSettings: { audioEnabled: true, masterVolume: 0.85, hapticsEnabled: true, limit60Hz: false },
      initialStats: { arcadeBestScore: 0, hardcoreBestScore: 0, zenBestCombo: 0, modes: {} },
      onSettingsChange: (partial) => changes.push(partial),
    });

    assert.equal(switchEl.attributes['aria-checked'], 'false');
    listeners.get('click')?.();
    assert.equal(switchEl.attributes['aria-checked'], 'true');
    assert.deepEqual(changes, [{ limit60Hz: true }]);
  } finally {
    globalThis.document = prevDoc;
  }
});

const failed = results.filter((r) => !r.ok);
console.log(`\nSummary: ${results.length - failed.length}/${results.length} passed`);
if (failed.length > 0) {
  process.exit(1);
}
