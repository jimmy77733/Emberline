// Maze generation and route finding for Emberline.
//
// A maze is a grid of cells. Each cell records which of its four sides still
// hold a wall. Generation carves a spanning tree with an iterative recursive
// backtracker, then braids a share of the dead ends open so a wrong turn
// usually loops back instead of ending the run. The gate (exit) sits in the
// cell farthest from the entrance; from the second maze on, a barred door
// blocks the solution route and its key waits in a far dead end that can be
// reached without passing the door.
import { makeRng, shuffle } from './rng.js';

export const DIRS = [
  { name: 'north', dx: 0, dy: -1, wall: 'n', opposite: 's' },
  { name: 'east', dx: 1, dy: 0, wall: 'e', opposite: 'w' },
  { name: 'south', dx: 0, dy: 1, wall: 's', opposite: 'n' },
  { name: 'west', dx: -1, dy: 0, wall: 'w', opposite: 'e' },
];

export function cellIndex(maze, x, y) {
  return y * maze.cols + x;
}

export function inBounds(maze, x, y) {
  return x >= 0 && y >= 0 && x < maze.cols && y < maze.rows;
}

function blankCells(cols, rows) {
  const cells = [];
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      cells.push({ x, y, n: true, e: true, s: true, w: true, visited: false });
    }
  }
  return cells;
}

function carvePassages(maze, rng) {
  const stack = [maze.cells[cellIndex(maze, maze.entrance.x, maze.entrance.y)]];
  stack[0].visited = true;
  while (stack.length > 0) {
    const cell = stack[stack.length - 1];
    const options = [];
    for (const dir of DIRS) {
      const nx = cell.x + dir.dx;
      const ny = cell.y + dir.dy;
      if (!inBounds(maze, nx, ny)) continue;
      const next = maze.cells[cellIndex(maze, nx, ny)];
      if (!next.visited) options.push({ dir, next });
    }
    if (options.length === 0) {
      stack.pop();
      continue;
    }
    const { dir, next } = options[Math.floor(rng() * options.length)];
    cell[dir.wall] = false;
    next[dir.opposite] = false;
    next.visited = true;
    stack.push(next);
  }
}

function openNeighbours(maze, cell, blockedEdge) {
  const found = [];
  for (const dir of DIRS) {
    if (cell[dir.wall]) continue;
    const nx = cell.x + dir.dx;
    const ny = cell.y + dir.dy;
    if (!inBounds(maze, nx, ny)) continue;
    if (blockedEdge && blockedEdge.has(edgeKey(cell.x, cell.y, nx, ny))) continue;
    found.push(maze.cells[cellIndex(maze, nx, ny)]);
  }
  return found;
}

export function edgeKey(x1, y1, x2, y2) {
  const a = `${x1},${y1}`;
  const b = `${x2},${y2}`;
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

// Breadth-first distances (and parents) from one cell, optionally refusing to
// cross a set of blocked edges such as the barred door.
export function flood(maze, from, blockedEdge = null) {
  const dist = new Map();
  const parent = new Map();
  const queue = [maze.cells[cellIndex(maze, from.x, from.y)]];
  dist.set(cellIndex(maze, from.x, from.y), 0);
  for (let head = 0; head < queue.length; head += 1) {
    const cell = queue[head];
    const here = dist.get(cellIndex(maze, cell.x, cell.y));
    for (const next of openNeighbours(maze, cell, blockedEdge)) {
      const key = cellIndex(maze, next.x, next.y);
      if (dist.has(key)) continue;
      dist.set(key, here + 1);
      parent.set(key, cell);
      queue.push(next);
    }
  }
  return { dist, parent };
}

export function routeTo(maze, floodResult, target) {
  const path = [];
  if (!target || !inBounds(maze, target.x, target.y)) return path;
  let cell = maze.cells[cellIndex(maze, target.x, target.y)];
  if (!floodResult.dist.has(cellIndex(maze, cell.x, cell.y))) return path;
  while (cell) {
    path.push({ x: cell.x, y: cell.y });
    cell = floodResult.parent.get(cellIndex(maze, cell.x, cell.y));
  }
  return path.reverse();
}

function deadEnds(maze) {
  return maze.cells.filter((cell) => DIRS.filter((dir) => !cell[dir.wall]).length === 1);
}

function braidDeadEnds(maze, rng, share) {
  for (const cell of shuffle(rng, deadEnds(maze))) {
    if (rng() > share) continue;
    const walled = DIRS.filter((dir) => cell[dir.wall] && inBounds(maze, cell.x + dir.dx, cell.y + dir.dy));
    if (walled.length === 0) continue;
    const dir = walled[Math.floor(rng() * walled.length)];
    const next = maze.cells[cellIndex(maze, cell.x + dir.dx, cell.y + dir.dy)];
    cell[dir.wall] = false;
    next[dir.opposite] = false;
  }
}

function farthestCell(maze, floodResult, candidates) {
  let best = candidates[0];
  let bestDist = -1;
  for (const cell of candidates) {
    const d = floodResult.dist.get(cellIndex(maze, cell.x, cell.y));
    if (d !== undefined && d > bestDist) {
      best = cell;
      bestDist = d;
    }
  }
  return best;
}

// Build one maze for a level spec: { cols, rows, braid, locked, shards }.
export function buildMaze(spec, seed) {
  const rng = makeRng(seed);
  const maze = {
    cols: spec.cols,
    rows: spec.rows,
    cells: blankCells(spec.cols, spec.rows),
    entrance: { x: 0, y: spec.rows - 1 },
    gate: null,
    door: null,
    keyCell: null,
    shardCells: [],
    solution: [],
    seed,
  };
  carvePassages(maze, rng);
  braidDeadEnds(maze, rng, spec.braid);

  const fromEntrance = flood(maze, maze.entrance);
  const gateCell = farthestCell(maze, fromEntrance, maze.cells);
  maze.gate = { x: gateCell.x, y: gateCell.y };
  maze.solution = routeTo(maze, fromEntrance, maze.gate);

  if (spec.locked && maze.solution.length > 10) {
    const cut = Math.floor(maze.solution.length * 0.58);
    const a = maze.solution[cut];
    const b = maze.solution[cut + 1];
    maze.door = { ax: a.x, ay: a.y, bx: b.x, by: b.y, open: false };
    const blocked = new Set([edgeKey(a.x, a.y, b.x, b.y)]);
    const reachable = flood(maze, maze.entrance, blocked);
    const reachableEnds = deadEnds(maze).filter(
      (cell) => reachable.dist.has(cellIndex(maze, cell.x, cell.y))
        && !(cell.x === maze.entrance.x && cell.y === maze.entrance.y),
    );
    const keyCell = farthestCell(maze, reachable, reachableEnds.length ? reachableEnds : maze.cells);
    maze.keyCell = { x: keyCell.x, y: keyCell.y };
  }

  // Ember shards: favour dead ends and far corners so detours pay for the oil
  // they burn, then fill the rest at random away from the entrance.
  const ends = shuffle(rng, deadEnds(maze)).filter(
    (cell) => !(cell.x === maze.gate.x && cell.y === maze.gate.y)
      && !(maze.keyCell && cell.x === maze.keyCell.x && cell.y === maze.keyCell.y),
  );
  const taken = new Set([cellIndex(maze, maze.entrance.x, maze.entrance.y), cellIndex(maze, maze.gate.x, maze.gate.y)]);
  if (maze.keyCell) taken.add(cellIndex(maze, maze.keyCell.x, maze.keyCell.y));
  const place = (cell) => {
    const key = cellIndex(maze, cell.x, cell.y);
    if (taken.has(key)) return false;
    taken.add(key);
    maze.shardCells.push({ x: cell.x, y: cell.y });
    return true;
  };
  for (const cell of ends) {
    if (maze.shardCells.length >= Math.ceil(spec.shards * 0.6)) break;
    place(cell);
  }
  const shuffled = shuffle(rng, maze.cells);
  for (const cell of shuffled) {
    if (maze.shardCells.length >= spec.shards) break;
    const d = fromEntrance.dist.get(cellIndex(maze, cell.x, cell.y)) || 0;
    if (d < 4) continue;
    place(cell);
  }
  return maze;
}

// Wall segments as axis-aligned boxes in cell coordinates, for collision and
// for the renderer. Each interior wall is emitted once.
export function wallBoxes(maze) {
  const boxes = [];
  const half = 0.11;
  for (const cell of maze.cells) {
    if (cell.n) boxes.push({ x: cell.x - half, y: cell.y - half, w: 1 + half * 2, h: half * 2 });
    if (cell.w) boxes.push({ x: cell.x - half, y: cell.y - half, w: half * 2, h: 1 + half * 2 });
    if (cell.x === maze.cols - 1 && cell.e) boxes.push({ x: cell.x + 1 - half, y: cell.y - half, w: half * 2, h: 1 + half * 2 });
    if (cell.y === maze.rows - 1 && cell.s) boxes.push({ x: cell.x - half, y: cell.y + 1 - half, w: 1 + half * 2, h: half * 2 });
  }
  if (maze.door && !maze.door.open) {
    const { ax, ay, bx, by } = maze.door;
    if (ax === bx) boxes.push({ x: ax - half, y: Math.max(ay, by) - half, w: 1 + half * 2, h: half * 2, door: true });
    else boxes.push({ x: Math.max(ax, bx) - half, y: ay - half, w: half * 2, h: 1 + half * 2, door: true });
  }
  return boxes;
}
