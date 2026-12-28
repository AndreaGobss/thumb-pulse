# ThumbPulse — Invarianti architetturali

## Stack e moduli
- HTML5 Canvas 2D, CSS e Vanilla JS ES Modules (`import`/`export`), zero dipendenze esterne.
- Factory DI (`create*`): i moduli in `src/` importano al massimo `src/config.js` (`input.js` non importa nulla). Solo `src/main.js` fa da composition root. Niente dipendenze circolari né stato globale fuori dalle closure.
- `sound-lab.html` e `target-lab.html` sono sandbox autonome: non creare dipendenze tra app e lab.

## Configurazione e persistenza
- Unica fonte di verità: `src/config.js`. 
- Le partite leggono timing, pattern, combo, HP e onde da `MODES[modeId]` (`zen` / `arcade`); i blocchi top-level restano fallback/parametri comuni.
- `src/storage.js` è l'unico modulo che tocca `localStorage` (con `try/catch`, fallback e sanitizzazione). Token UI condivisi iniettati da `ui.js` su `:root`.

## Tempo, pausa e loop
- Clock virtuale `gameTimeMs = Math.max(0, performance.now() - clockOffsetMs)`, azzerato a ogni `startGame`. `input.js` usa `performance.now()`; `game-loop.js` converte con `toGameTime`.
- Clamp di `dt` e durate di pausa/countdown vanno sommati a `clockOffsetMs`; mai mutare retroattivamente i timestamp dei target in volo.
- `patterns.getWaveSnapshot(gameTimeMs)` è pura; `approachTimeMs` va congelato sul target allo spawn.
- Auto-pausa su `visibilitychange` (hidden) e `window.blur` durante `playing` e countdown.

## Rendering, input e audio
- Coordinate normalizzate `0..1`, spazio logico in pixel CSS, `ctx.setTransform(dpr, 0, 0, dpr, 0, 0)` con `maxDpr`. `safe-area-inset-top` misurato in `main.js` e passato al renderer.
- Hitstop solo visivo (`getVisualNow()` nel renderer, con `recoverMs`) e shake isolato al mondo di gioco (mai sfondo, HUD o input). Comfort zone protetta da overlap di pulse/HUD.
- Target mobile portrait a due pollici, touch-action: none e viewport lock (100dvh).
- `#ui-layer` ha `pointer-events: none` di base (`auto` solo sui controlli attivi). Multi-touch via `pointerId`: max 1 target per `pointerdown`; double-tap con `armed` e due `pointerId` distinti; swipe con `swipePointerId` e `releaseTrackingSwipes()` su pausa/fine/menu.
- Web Audio: unlock solo su gesto utente, nodi persistenti, `AudioContext` sospeso in pausa senza auto-resume improprio su `visibilitychange`. Haptics con feature-check e toggle.
- Modalità: `zen` senza game over e con `soft` combo decay; `arcade` con HP, onde (`buildup`/`breather`) e game over a `HP <= 0`.

## Commenti
- Commenti significativi dove la matematica o il timing non sono ovvi, e per descrivere i parametri in `src/config.js` (DPR, coordinate normalizzate, angoli, `pointerId`, `clockOffsetMs`, easing).
