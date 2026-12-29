/**
 * Modello puro e fisica della griglia LinkClear.
 *
 * Separa coordinate logiche (col, row) da stato visivo (visualX, visualY, vy, squashAt),
 * supportando sia la modalità Flow (gravità + refill dall'alto) sia la modalità Clear
 * (gravità + compattazione orizzontale delle colonne senza refill), tutto sul `dt` virtuale.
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

  function createNode(col, row, type, visualY = row, vy = 0, visualX = col) {
    return {
      id: nextNodeId++,
      type,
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
        // Controlla destra e giù (+ diagonali inferiori se attive)
        const neighbors = [
          [c + 1, r],
          [c, r + 1],
        ];
        if (allowDiagonals) {
          neighbors.push([c + 1, r + 1], [c - 1, r + 1]);
        }
        for (const [nc, nr] of neighbors) {
          const other = getNode(nc, nr);
          if (other && !other.popped && other.type === node.type) {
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

  function guaranteeAtLeastOnePair() {
    if (hasAnyValidPair(cfg.rules.allowDiagonals)) return;
    if (cols < 2 && rows < 2) return;
    const r = Math.floor(rows / 2);
    const c = Math.floor(cols / 2);
    const anchor = getNode(c, r);
    const neighbor =
      getNode(c + 1 < cols ? c + 1 : c - 1, r) ||
      getNode(c, r + 1 < rows ? r + 1 : r - 1);
    if (anchor && neighbor) {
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
        grid[r][c] = createNode(c, r, randomType(typeCount), startY, 0, c);
      }
    }

    guaranteeAtLeastOnePair();
  }

  function findAllOfType(type) {
    const out = [];
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const node = grid[r][c];
        if (node && !node.popped && node.type === type) {
          out.push(node);
        }
      }
    }
    return out;
  }

  /**
   * Modalità Flow: rimuove i nodi, fa collassare ogni colonna verso il basso
   * e genera nuovi nodi sopra il bordo superiore con leggero sfalsamento per colonna.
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
        grid[targetRow][c] = createNode(c, targetRow, randomType(typeCount), startVisualY, 0, c);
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
   * Mescola i tipi presenti sulla griglia in caso di deadlock (usato solo in Flow).
   */
  function shufflePreservingCounts(now) {
    const nodes = [];
    const types = [];
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const node = grid[r][c];
        if (node && !node.popped) {
          nodes.push(node);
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
      for (let i = 0; i < nodes.length; i += 1) {
        nodes[i].type = types[i];
        nodes[i].shuffleAt = now;
      }
      if (hasAnyValidPair(cfg.rules.allowDiagonals)) {
        return;
      }
    }

    guaranteeAtLeastOnePair();
  }

  /**
   * Integra la caduta gravitazionale verticale e lo scorrimento orizzontale di compattazione.
   * Restituisce `{ anyFalling, anyMoving, landedCount }`.
   */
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

        // 1. Caduta verticale con accelerazione gravitazionale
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

        // 2. Scorrimento orizzontale morbido (compattazione colonne in modalità Clear)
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
    findAllOfType,
    removeAndRefill,
    removeAndCompact,
    shufflePreservingCounts,
    updatePhysics,
  };
}
