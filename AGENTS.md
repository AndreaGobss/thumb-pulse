- **Stack:** HTML5 Canvas 2D, CSS e Vanilla JS ES Modules (`import`/`export`). Zero dipendenze esterne.
- **Fonte di verità:** Tutti i parametri di gameplay, colori, finestre di timing, comfort zone e toggle audio/vibrazione devono vivere solo in `src/config.js`.
- **Target mobile:** Smartphone in verticale (portrait) a due pollici, multi-touch reale tramite `pointerId`, `touch-action: none` e viewport lock.
- **Rendering e loop:** Gestisci sempre `devicePixelRatio` e applica un clamp a `dt` nel game loop per evitare salti dopo cambi tab o notifiche.
- **Leggibilità:** Commenti significativi dove la logica o la matematica non sono ovvie (DPR, coordinate normalizzate, angoli swipe, tolleranza double-tap, ecc).

