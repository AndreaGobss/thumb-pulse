# ThumbPulse — Invarianti architetturali

## Stack e struttura dei moduli
- HTML5 Canvas 2D, CSS e Vanilla JS ES Modules (`import`/`export`), zero dipendenze esterne.
- Architettura a due livelli con factory DI (`create*`) e stato incapsulato nelle closure (niente globali mutabili):
  - `src/main.js`: composition root che inizializza i servizi condivisi, registra i game engine e collega UI, input e sessione.
  - `src/core/`: servizi condivisi tra tutti i giochi (`session.js`, `stage.js`, `input.js`, `audio.js`, `effects.js`, `hud.js`, `storage.js`, `ui.js`). `input.js` non importa nulla; gli altri moduli core importano solo `src/config.js`.
  - `src/games/<gioco>/`: ogni famiglia di gioco è isolata (`classic/` e `link-clear/`) e può importare i propri moduli interni (`engine.js`, `renderer.js`, `patterns.js` / `board.js`, `chain-rules.js`, `cards.js`, `modes.js`, `config.js`) oltre a `src/config.js`. Ogni engine espone un contratto uniforme verso `core/session.js` e `core/stage.js`.
- `sound-lab.html` e `target-lab.html` restano sandbox autonome; 

## Configurazione e persistenza
- Fonti di verità: `src/config.js` (`MODES` + `CONFIG` condiviso/Classic) e `src/games/link-clear/config.js` (`LINK_CONFIG` + `resolveLinkConfig` per LinkClear).
- Ogni entry di `MODES` dichiara `game: 'classic' | 'link-clear'` (`zen`, `arcade`, `hardcore`, `linkFlow`, `linkClear`).
- `src/core/storage.js` è l'unico modulo che tocca `localStorage` (con `try/catch`, fallback, sanitizzazione e retrocompatibilità dei campi storici Classic + `stats.modes[modeId]`). Token UI condivisi iniettati da `core/ui.js` su `:root`.

## Tempo, pausa e loop
- Clock virtuale in `core/session.js`: `gameTimeMs = Math.max(0, performance.now() - clockOffsetMs)`, azzerato a ogni `startGame`. `core/input.js` usa `performance.now()`; `core/session.js` converte con `toGameTime`.
- Clamp di `dt` e durate di pausa/countdown vanno sommati a `clockOffsetMs`; mai mutare retroattivamente i timestamp dei target/nodi attivi.
- Auto-pausa su `visibilitychange` (hidden) e `window.blur` durante `playing` e countdown.

## Rendering, input e audio
- `core/stage.js` gestisce spazio logico in pixel CSS, `ctx.setTransform(dpr, 0, 0, dpr, 0, 0)` con `maxDpr` e `safe-area-inset-top` misurato in `main.js`.
- Hitstop solo visivo (`effects.getVisualNow()` con `recoverMs`) e shake isolato al mondo di gioco (mai sfondo, HUD o input).
- Target mobile portrait, `touch-action: none` e viewport lock (`100dvh`). `#ui-layer` ha `pointer-events: none` di base (`auto` solo sui controlli attivi).
- Multi-touch via `pointerId`:
  - **Classic**: max 1 target per `pointerdown`; double-tap con `armed` e due `pointerId` distinti; swipe con `swipePointerId`; burst-arc con lock per catena e test segmento-cerchio; `onPause` rilascia swipe/lock attivi. `patterns.getWaveSnapshot(gameTimeMs)` è pura e `approachTimeMs` è congelato sul target allo spawn. Modalità: `zen` (nessun game over, `soft` combo decay), `arcade` (HP + onde `buildup`/`breather`), `hardcore` (HP + scaling continuo fino a cap).
  - **LinkClear**: input ibrido tap-tap (nodo armato) + drag continuo a 8 direzioni (ortogonali + diagonali) con backtracking + chiusura simultanea a due pollici; esplosione a cascata rapida, caduta gravitazionale con micro-squash su `dt` virtuale, compattazione orizzontale colonne in `Clear`, Loop chiuso bilanciato (min 6 nodi in 8 direzioni, 4 in ortogonale) con cap ricarica. Modalità: `linkFlow` (mosse con curva carica non lineare e tetto morbido, 5→6 colori, scelta tra 2 carte tattiche 100% attive su ogni ricarica — zero perk passivi — via dock non-bloccante in basso `#card-dock`: spazio riservato solo in Flow via `bottomRatio: 0.85`, zero `backdrop-filter`, tap breve attiva / long-press ~260ms mostra tooltip senza attivare, griglia giocabile con carte attive, sovrascrittura su nuova ricarica, coda FIFO sicura per le mutazioni griglia durante cascate/cadute, nessun Game Over a 0 mosse finché ci sono carte nel dock con blocco input griglia fino alla scelta; 9 carte in 4 ruoli: 4 nodi speciali `nova` 3×3, `prism` jolly ponte, `beam` laser direzionale con carica blast dedicata, `spark`/Arco fulmine su 5 nodi dello stesso colore con reazioni a catena BFS, 2 azioni board `converge` e `magnet`, 2 buff prossima mossa `surge` ×2/+50% cap +6 e `impact` 3×3 su coda catena 4+, e `reserve` +4 mosse; auto-shuffle anti-deadlock e Game Over solo con 0 mosse e nessuna carta), `linkClear` (svuota griglia senza refill, `bottomRatio: 0.90`, 6 colori fin da Board 1 con soglia rimasti progressiva `8→7→6→5→4→3→2`, ricompensa tattica `prism` su Loop o catena manuale ≥ 6 fino a cap 2/board e carry-over su Perfect Clear).
- Web Audio (`core/audio.js`): unlock solo su gesto utente, nodi persistenti, `AudioContext` sospeso in pausa senza auto-resume improprio su `visibilitychange`. Haptics con feature-check e toggle.

## Commenti
- Commenti significativi dove la matematica o il timing non sono ovvi, e per descrivere i parametri in `src/config.js` e `src/games/link-clear/config.js` (DPR, coordinate normalizzate, angoli, `pointerId`, `clockOffsetMs`, gravità, easing).
