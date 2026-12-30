/**
 * Modello puro e fisica della griglia LinkClear.
 *
 * Separa coordinate logiche (col, row) da stato visivo (visualX, visualY, vy, squashAt),
 * supportando nodi normali e speciali (`nova`, `prism`, `beam`), caduta gravitazionale
 * con refill (Flow) e compattazione orizzontale colonne senza refill (Clear).
 */
export function createLinkBoard(initialConfig) {
  let cfg = initialConfig;
  let cols = Math.max(3, Math.round(cfg.grid.cols));
  let rows = Math.max(3, Math.round(cfg.grid.rows));
  let grid = [];
  let nextNodeId = 1;

  function clampTypeCount(count) {
    return Math.max(2, Math.min(cfg.types.length, Math.round(count)));
  }

  function randomType(typeCount) {
    return Math.floor(Math.random() * clampTypeCount(typeCount));
  }

  function createNode(col, row, type, visualY = row, vy = 0, visualX = col, special = null) {
    return {
      id: nextNodeId++,
      type, // 0..colorCount-1 per nodi normali, -1 per nodi speciali neutri
      special, // null | 'nova' | 'prism' | 'beam'
      col,
      row,
      visualX,
      visualY,
      vy,
      falling: visualY < row - 1e-4,
      sliding: Math.abs(visualX - col) > 1e-4,
      squashAt: null,
      selectedAt: null,
      shuffleAt: null,
      specialSpawnAt: null,
      popped: false,
    };
  }

  function inBounds(col, row) {
    return col >= 0 && col < cols && row >= 0 && row < rows;
  }

  function getNode(col, row) {
    if (!inBounds(col, row)) return null;
    return grid[row]?.[col] || null;
  }

  function getNodeById(id) {
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const node = grid[r][c];
        if (node && node.id === id) {
          return node;
        }
      }
    }
    return null;
  }

  function areAdjacent(a, b, allowDiagonals = cfg.rules.allowDiagonals) {
    if (!a || !b || a.id === b.id) return false;
    const dc = Math.abs(a.col - b.col);
    const dr = Math.abs(a.row - b.row);
    if (allowDiagonals) {
      return dc <= 1 && dr <= 1 && dc + dr > 0;
    }
    return dc + dr === 1;
  }

  function hasAnyValidPair(allowDiagonals = cfg.rules.allowDiagonals) {
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const node = grid[r][c];
        if (!node || node.popped) continue;
        const neighbors = [
          [c + 1, r],
          [c, r + 1],
        ];
        if (allowDiagonals) {
          neighbors.push([c + 1, r + 1], [c - 1, r + 1]);
        }
        for (const [nc, nr] of neighbors) {
          const other = getNode(nc, nr);
          if (!other || other.popped) continue;
          // Un nodo speciale si collega a qualunque vicino attivo
          if (node.special || other.special || other.type === node.type) {
            return true;
          }
        }
      }
    }
    return false;
  }

  function countRemaining() {
    let count = 0;
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const node = grid[r][c];
        if (node && !node.popped) {
          count += 1;
        }
      }
    }
    return count;
  }

  function countSpecial(kind = null) {
    let count = 0;
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const node = grid[r][c];
        if (!node || node.popped || !node.special) continue;
        if (kind === null || node.special === kind) {
          count += 1;
        }
      }
    }
    return count;
  }

  /**
   * Trasforma un nodo normale della griglia (preferendo la fascia centrale così ha 8 vicini)
   * in un nodo speciale (`nova`, `prism`, `beam`) ottenuto tramite carta.
   */
  function spawnSpecialNode(kind, now) {
    const inner = [];
    const outer = [];

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const node = grid[r][c];
        if (!node || node.popped || node.special) continue;
        const isInner = c >= 1 && c <= cols - 2 && r >= 1 && r <= rows - 2;
        if (isInner) inner.push(node);
        else outer.push(node);
      }
    }

    const pool = inner.length > 0 ? inner : outer;
    if (pool.length === 0) return null;

    const chosen = pool[Math.floor(Math.random() * pool.length)];
    chosen.special = kind;
    chosen.type = -1; // neutro: agganciabile a qualsiasi colore
    chosen.specialSpawnAt = now;
    chosen.selectedAt = now;
    return chosen;
  }

  /** Restituisce tutti i nodi attivi nel quadrato 3×3 centrato su `centerNode`, ordinati per distanza. */
  function getNovaBlastNodes(centerNode) {
    const out = [];
    for (let dr = -1; dr <= 1; dr += 1) {
      for (let dc = -1; dc <= 1; dc += 1) {
        const node = getNode(centerNode.col + dc, centerNode.row + dr);
        if (node && !node.popped) {
          out.push(node);
        }
      }
    }
    out.sort((a, b) => {
      const da = Math.hypot(a.col - centerNode.col, a.row - centerNode.row);
      const db = Math.hypot(b.col - centerNode.col, b.row - centerNode.row);
      return da - db;
    });
    return out;
  }

  /**
   * Restituisce tutti i nodi attivi lungo la retta bidirezionale ±(dc, dr) passante per `beamNode`
   * (riga orizzontale, colonna verticale o una delle due diagonali), ordinati dal centro verso i bordi,
   * più gli estremi geometrici della retta per il disegno del raggio laser.
   */
  function getBeamLine(beamNode, rawDc, rawDr) {
    let dc = Math.sign(rawDc || 0);
    let dr = Math.sign(rawDr || 0);
    if (dc === 0 && dr === 0) {
      dc = 1;
      dr = 0;
    }

    const nodes = [];
    let minCol = beamNode.col;
    let minRow = beamNode.row;
    let maxCol = beamNode.col;
    let maxRow = beamNode.row;

    // Estende in direzione negativa fino al bordo della griglia
    let c = beamNode.col;
    let r = beamNode.row;
    while (inBounds(c - dc, r - dr)) {
      c -= dc;
      r -= dr;
    }
    minCol = c;
    minRow = r;

    // Percorre l'intera linea da un bordo all'altro
    while (inBounds(c, r)) {
      maxCol = c;
      maxRow = r;
      const node = getNode(c, r);
      if (node && !node.popped) {
        nodes.push(node);
      }
      c += dc;
      r += dr;
    }

    nodes.sort((a, b) => {
      const da = Math.hypot(a.col - beamNode.col, a.row - beamNode.row);
      const db = Math.hypot(b.col - beamNode.col, b.row - beamNode.row);
      return da - db;
    });

    return {
      nodes,
      dc,
      dr,
      startCol: minCol,
      startRow: minRow,
      endCol: maxCol,
      endRow: maxRow,
    };
  }

  function guaranteeAtLeastOnePair() {
    if (hasAnyValidPair(cfg.rules.allowDiagonals)) return;
    if (cols < 2 && rows < 2) return;
    const r = Math.floor(rows / 2);
    const c = Math.floor(cols / 2);
    const anchor = getNode(c, r);
    const neighbor =
      getNode(c + 1 < cols ? c + 1 : c - 1, r) ||
      getNode(c, r + 1 < rows ? r + 1 : r - 1);
    if (anchor && neighbor && !anchor.special && !neighbor.special) {
      neighbor.type = anchor.type;
    }
  }

  function reset(nextConfig, activeTypeCount = null) {
    cfg = nextConfig;
    cols = Math.max(3, Math.round(cfg.grid.cols));
    rows = Math.max(3, Math.round(cfg.grid.rows));
    nextNodeId = 1;
    const typeCount = clampTypeCount(activeTypeCount ?? cfg.rules.colorCount);

    grid = Array.from({ length: rows }, () => Array(cols).fill(null));
    const colStagger = cfg.animation.refillColumnStaggerRows ?? 0.2;

    for (let c = 0; c < cols; c += 1) {
      const colDropOffset = 0.9 + c * colStagger * 0.45;
      for (let r = 0; r < rows; r += 1) {
        const startY = r - colDropOffset;
        grid[r][c] = createNode(c, r, randomType(typeCount), startY, 0, c, null);
      }
    }

    guaranteeAtLeastOnePair();
  }

  function findAllOfType(type) {
    if (type < 0) return [];
    const out = [];
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const node = grid[r][c];
        if (node && !node.popped && !node.special && node.type === type) {
          out.push(node);
        }
      }
    }
    return out;
  }

  /**
   * Modalità Flow: rimuove i nodi, fa collassare ogni colonna verso il basso
   * e genera nuovi nodi normali sopra il bordo superiore (i nodi speciali arrivano solo dalle carte).
   */
  function removeAndRefill(removedIds, activeTypeCount) {
    const idSet = removedIds instanceof Set ? removedIds : new Set(removedIds);
    const typeCount = clampTypeCount(activeTypeCount ?? cfg.rules.colorCount);
    const startOffset = cfg.animation.refillStartOffsetRows ?? 0.75;
    const colStagger = cfg.animation.refillColumnStaggerRows ?? 0.2;

    let spawnedCount = 0;

    for (let c = 0; c < cols; c += 1) {
      const survivors = [];
      for (let r = rows - 1; r >= 0; r -= 1) {
        const node = grid[r][c];
        if (node && !idSet.has(node.id)) {
          survivors.push(node);
        }
      }

      const missing = rows - survivors.length;
      if (missing === 0) {
        continue;
      }

      let writeRow = rows - 1;
      for (const node of survivors) {
        const moved = node.row !== writeRow;
        node.row = writeRow;
        node.col = c;
        node.popped = false;
        if (moved && node.visualY < writeRow - 1e-4) {
          node.falling = true;
        }
        grid[writeRow][c] = node;
        writeRow -= 1;
      }

      const colJitter = ((c % 3) * 0.5 + Math.random() * 0.35) * colStagger;
      for (let k = 0; k < missing; k += 1) {
        const targetRow = writeRow;
        const startVisualY = -(startOffset + k + colJitter);
        grid[targetRow][c] = createNode(c, targetRow, randomType(typeCount), startVisualY, 0, c, null);
        writeRow -= 1;
        spawnedCount += 1;
      }
    }

    return spawnedCount;
  }

  /**
   * Modalità Clear (senza refill): rimuove i nodi, fa cadere i superstiti verso il basso
   * e compatta le colonne non vuote verso sinistra mantenendo visualX per lo scorrimento fluido.
   */
  function removeAndCompact(removedIds) {
    const idSet = removedIds instanceof Set ? removedIds : new Set(removedIds);
    const nonEmptyColumns = [];

    for (let c = 0; c < cols; c += 1) {
      const survivors = [];
      for (let r = rows - 1; r >= 0; r -= 1) {
        const node = grid[r][c];
        if (node && !idSet.has(node.id)) {
          survivors.push(node);
        }
      }
      if (survivors.length > 0) {
        nonEmptyColumns.push(survivors);
      }
    }

    const nextGrid = Array.from({ length: rows }, () => Array(cols).fill(null));

    for (let newCol = 0; newCol < nonEmptyColumns.length; newCol += 1) {
      const survivors = nonEmptyColumns[newCol];
      let writeRow = rows - 1;
      for (const node of survivors) {
        const movedY = node.row !== writeRow;
        const movedX = node.col !== newCol;
        node.row = writeRow;
        node.col = newCol;
        node.popped = false;
        if (movedY && node.visualY < writeRow - 1e-4) {
          node.falling = true;
        }
        if (movedX && Math.abs(node.visualX - newCol) > 1e-4) {
          node.sliding = true;
        }
        nextGrid[writeRow][newCol] = node;
        writeRow -= 1;
      }
    }

    grid = nextGrid;
  }

  /**
   * Mescola i tipi dei nodi normali preservando intatti i nodi speciali ottenuti dalle carte.
   */
  function shufflePreservingCounts(now) {
    const normalNodes = [];
    const types = [];
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const node = grid[r][c];
        if (node && !node.popped && !node.special) {
          normalNodes.push(node);
          types.push(node.type);
        }
      }
    }

    for (let attempt = 0; attempt < 8; attempt += 1) {
      for (let i = types.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = types[i];
        types[i] = types[j];
        types[j] = tmp;
      }
      for (let i = 0; i < normalNodes.length; i += 1) {
        normalNodes[i].type = types[i];
        normalNodes[i].shuffleAt = now;
      }
      if (hasAnyValidPair(cfg.rules.allowDiagonals)) {
        return;
      }
    }

    guaranteeAtLeastOnePair();
  }

  function updatePhysics(dtSeconds, now) {
    const gravity = Math.max(4, cfg.animation.gravityCellsPerSec2 ?? 48);
    const maxVy = Math.max(4, cfg.animation.maxFallSpeedCellsPerSec ?? 23);
    const compactSpeed = Math.max(3, cfg.animation.compactSpeedCellsPerSec ?? 12);

    let anyFalling = false;
    let anySliding = false;
    let landedCount = 0;

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const node = grid[r][c];
        if (!node) continue;

        if (node.visualY < node.row - 1e-4) {
          node.falling = true;
          node.vy = Math.min(maxVy, node.vy + gravity * dtSeconds);
          node.visualY += node.vy * dtSeconds;

          if (node.visualY >= node.row) {
            node.visualY = node.row;
            node.vy = 0;
            node.falling = false;
            node.squashAt = now;
            landedCount += 1;
          } else {
            anyFalling = true;
          }
        } else {
          node.visualY = node.row;
          node.vy = 0;
          node.falling = false;
        }

        const dx = node.col - node.visualX;
        if (Math.abs(dx) > 1e-3) {
          node.sliding = true;
          const step = Math.sign(dx) * Math.min(Math.abs(dx), compactSpeed * dtSeconds);
          node.visualX += step;
          if (Math.abs(node.col - node.visualX) <= 1e-3) {
            node.visualX = node.col;
            node.sliding = false;
          } else {
            anySliding = true;
          }
        } else {
          node.visualX = node.col;
          node.sliding = false;
        }
      }
    }

    return {
      anyFalling,
      anyMoving: anyFalling || anySliding,
      landedCount,
    };
  }

  function hasMovingNodes() {
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const node = grid[r][c];
        if (node && (node.falling || node.sliding)) {
          return true;
        }
      }
    }
    return false;
  }

  function hasActiveAnimations(now) {
    const bounceDur = cfg.animation.landingBounceDurationMs ?? 145;
    const selectDur = cfg.animation.selectPulseDurationMs ?? 150;
    const spawnDur = cfg.animation.specialSpawnDurationMs ?? 340;
    const shuffleDur = cfg.animation.shuffleDurationMs ?? 280;

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const node = grid[r][c];
        if (!node) continue;
        if (node.falling || node.sliding) return true;
        if (node.squashAt !== null && now - node.squashAt < bounceDur) return true;
        if (node.selectedAt !== null && now - node.selectedAt < selectDur) return true;
        if (node.specialSpawnAt !== null && now - node.specialSpawnAt < spawnDur) return true;
        if (node.shuffleAt !== null && now - node.shuffleAt < shuffleDur) return true;
      }
    }
    return false;
  }

  function setConfig(nextConfig) {
    cfg = nextConfig;
  }

  return {
    reset,
    setConfig,
    getGrid() {
      return grid;
    },
    getDimensions() {
      return { cols, rows };
    },
    getNode,
    getNodeById,
    areAdjacent,
    hasAnyValidPair,
    countRemaining,
    countSpecial,
    spawnSpecialNode,
    getNovaBlastNodes,
    getBeamLine,
    findAllOfType,
    removeAndRefill,
    removeAndCompact,
    shufflePreservingCounts,
    updatePhysics,
    hasMovingNodes,
    hasActiveAnimations,
  };
}
