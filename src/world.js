// Emberline's run state and rules: five lantern mazes, one burning clock.
//
// You carry a lantern whose oil drains every second. Ember shards refill it,
// pale moths steal it, and each maze's gate ends the level. From the second
// maze a barred door guards the way out and its key hides in a dead end.
// Wrong turns are never free: they burn oil, add steps, and dim the light
// that reveals the map.
import { buildMaze, cellIndex, edgeKey, flood, routeTo, wallBoxes } from './maze.js';
import { makeRng } from './rng.js';

export const LEVELS = [
  { name: 'First Dark', cols: 15, rows: 11, braid: 0.35, locked: false, shards: 10, moths: 0, drain: 0.55, par: 42 },
  { name: 'The Barred Way', cols: 19, rows: 13, braid: 0.3, locked: true, shards: 13, moths: 1, drain: 0.62, par: 68 },
  { name: 'Moth Hollow', cols: 23, rows: 15, braid: 0.28, locked: true, shards: 16, moths: 2, drain: 0.7, par: 92 },
  { name: 'Deep Hedges', cols: 27, rows: 17, braid: 0.25, locked: true, shards: 19, moths: 3, drain: 0.78, par: 118 },
  { name: 'The Last Gate', cols: 31, rows: 19, braid: 0.22, locked: true, shards: 23, moths: 4, drain: 0.86, par: 145 },
];

export const OIL_MAX = 100;
export const SHARD_OIL = 26;
export const MOTH_STEAL = 12;
export const PULSE_COST = 6;
const PLAYER_RADIUS = 0.3;
const WALK_SPEED = 4.3;
const DASH_SPEED = 7.4;

export function createRun(seed) {
  return {
    seed,
    levelIndex: 0,
    totalTime: 0,
    totalSteps: 0,
    totalShards: 0,
    score: 0,
    finished: false,
    level: null,
  };
}

export function startLevel(run, levelIndex) {
  const spec = LEVELS[levelIndex];
  const maze = buildMaze(spec, run.seed + levelIndex * 7919);
  const rng = makeRng(run.seed * 31 + levelIndex * 104729);
  const level = {
    spec,
    maze,
    walls: wallBoxes(maze),
    player: {
      x: maze.entrance.x + 0.5,
      y: maze.entrance.y + 0.5,
      vx: 0,
      vy: 0,
      facing: -Math.PI / 2,
      radius: PLAYER_RADIUS,
      stamina: 1,
      invulnerable: 0,
      stride: 0,
    },
    oil: OIL_MAX,
    time: 0,
    steps: 0,
    distance: 0,
    shardsTaken: 0,
    shards: maze.shardCells.map((cell) => ({ x: cell.x + 0.5, y: cell.y + 0.5, taken: false, phase: rng() * Math.PI * 2 })),
    key: maze.keyCell ? { x: maze.keyCell.x + 0.5, y: maze.keyCell.y + 0.5, taken: false } : null,
    hasKey: false,
    explored: new Set(),
    chalk: new Set(),
    moths: [],
    particles: [],
    banner: 2.6,
    pulse: 0,
    shake: 0,
    over: null,
    events: [],
  };
  for (let i = 0; i < spec.moths; i += 1) level.moths.push(spawnMoth(level, rng));
  revealAround(level, level.player.x, level.player.y, 2.7);
  run.level = level;
  run.levelIndex = levelIndex;
  return level;
}

function spawnMoth(level, rng) {
  const { maze } = level;
  const far = maze.cells.filter((cell) => Math.abs(cell.x - maze.entrance.x) + Math.abs(cell.y - maze.entrance.y) > 8);
  const home = far[Math.floor(rng() * far.length)] || maze.gate;
  return {
    x: home.x + 0.5,
    y: home.y + 0.5,
    home: { x: home.x, y: home.y },
    route: [],
    waypoint: 0,
    speed: 1.55 + rng() * 0.5,
    phase: rng() * Math.PI * 2,
    retarget: rng() * 2,
  };
}

export function revealAround(level, cx, cy, radius) {
  const { maze } = level;
  const x0 = Math.max(0, Math.floor(cx - radius - 1));
  const x1 = Math.min(maze.cols - 1, Math.ceil(cx + radius + 1));
  const y0 = Math.max(0, Math.floor(cy - radius - 1));
  const y1 = Math.min(maze.rows - 1, Math.ceil(cy + radius + 1));
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      if (dx * dx + dy * dy <= radius * radius) level.explored.add(cellIndex(maze, x, y));
    }
  }
}

function collide(level, body) {
  for (let pass = 0; pass < 3; pass += 1) {
    for (const box of level.walls) {
      if (body.x < box.x - 1 || body.x > box.x + box.w + 1 || body.y < box.y - 1 || body.y > box.y + box.h + 1) continue;
      const nearX = Math.max(box.x, Math.min(body.x, box.x + box.w));
      const nearY = Math.max(box.y, Math.min(body.y, box.y + box.h));
      const dx = body.x - nearX;
      const dy = body.y - nearY;
      const distSq = dx * dx + dy * dy;
      if (distSq >= body.radius * body.radius) continue;
      if (distSq > 1e-9) {
        const dist = Math.sqrt(distSq);
        body.x = nearX + (dx / dist) * body.radius;
        body.y = nearY + (dy / dist) * body.radius;
      } else {
        // Centre inside the box: push out along the shallowest side.
        const left = body.x - box.x;
        const right = box.x + box.w - body.x;
        const top = body.y - box.y;
        const bottom = box.y + box.h - body.y;
        const shallow = Math.min(left, right, top, bottom);
        if (shallow === left) body.x = box.x - body.radius;
        else if (shallow === right) body.x = box.x + box.w + body.radius;
        else if (shallow === top) body.y = box.y - body.radius;
        else body.y = box.y + box.h + body.radius;
      }
    }
  }
}

function burst(level, x, y, colour, count, speed = 1.6) {
  for (let i = 0; i < count; i += 1) {
    const angle = Math.random() * Math.PI * 2;
    const velocity = speed * (0.35 + Math.random() * 0.85);
    level.particles.push({
      x, y,
      vx: Math.cos(angle) * velocity,
      vy: Math.sin(angle) * velocity - 0.5,
      life: 0.55 + Math.random() * 0.6,
      age: 0,
      colour,
      size: 0.035 + Math.random() * 0.05,
    });
  }
}

function updateMoth(level, moth, dt) {
  const { maze, player } = level;
  moth.phase += dt * 9;
  moth.retarget -= dt;
  const clampCell = (x, y) => ({
    x: Math.max(0, Math.min(maze.cols - 1, Math.floor(x))),
    y: Math.max(0, Math.min(maze.rows - 1, Math.floor(y))),
  });
  const playerCell = clampCell(player.x, player.y);
  const mothCell = clampCell(moth.x, moth.y);
  const scent = Math.hypot(player.x - moth.x, player.y - moth.y);
  if (moth.retarget <= 0 || moth.waypoint >= moth.route.length) {
    moth.retarget = scent < 5 ? 0.8 : 2.4;
    const target = scent < 5 ? playerCell : moth.home;
    const blocked = maze.door && !maze.door.open
      ? new Set([edgeKey(maze.door.ax, maze.door.ay, maze.door.bx, maze.door.by)])
      : null;
    moth.route = routeTo(maze, flood(maze, mothCell, blocked), target);
    moth.waypoint = Math.min(1, moth.route.length - 1);
    if (scent >= 5 && mothCell.x === moth.home.x && mothCell.y === moth.home.y) {
      const wander = maze.cells[Math.floor(Math.random() * maze.cells.length)];
      moth.home = { x: wander.x, y: wander.y };
    }
  }
  const next = moth.route[moth.waypoint];
  if (next) {
    const tx = next.x + 0.5;
    const ty = next.y + 0.5;
    const dx = tx - moth.x;
    const dy = ty - moth.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.08) moth.waypoint += 1;
    else {
      moth.x += (dx / dist) * moth.speed * dt;
      moth.y += (dy / dist) * moth.speed * dt;
    }
  }
  if (scent < 0.62 && player.invulnerable <= 0 && !level.over) {
    player.invulnerable = 1.6;
    level.oil = Math.max(0, level.oil - MOTH_STEAL);
    level.shake = 0.45;
    const dx = player.x - moth.x;
    const dy = player.y - moth.y;
    const dist = Math.max(0.2, Math.hypot(dx, dy));
    player.x += (dx / dist) * 0.55;
    player.y += (dy / dist) * 0.55;
    collide(level, player);
    burst(level, player.x, player.y, '#cfd8ff', 16, 2.2);
    level.events.push('moth-steal');
  }
}

// Advance the level by dt seconds. `input` is { moveX, moveY, dash, pulse }
// with move components in [-1, 1]. Events the sound layer cares about are
// collected in level.events for the caller to drain.
export function updateLevel(run, dt, input) {
  const level = run.level;
  if (!level || level.over) return;
  const { player, maze } = level;
  level.time += dt;
  level.banner = Math.max(0, level.banner - dt);
  level.pulse = Math.max(0, level.pulse - dt * 1.4);
  level.shake = Math.max(0, level.shake - dt * 1.8);
  player.invulnerable = Math.max(0, player.invulnerable - dt);

  const length = Math.hypot(input.moveX, input.moveY);
  const dashing = input.dash && length > 0 && player.stamina > 0.05;
  const speed = dashing ? DASH_SPEED : WALK_SPEED;
  player.stamina = Math.max(0, Math.min(1, player.stamina + (dashing ? -dt * 0.55 : dt * 0.32)));
  const beforeX = player.x;
  const beforeY = player.y;
  if (length > 0) {
    const nx = input.moveX / Math.max(1, length);
    const ny = input.moveY / Math.max(1, length);
    player.facing = Math.atan2(ny, nx);
    player.x += nx * speed * dt;
    player.y += ny * speed * dt;
    collide(level, player);
  }
  const moved = Math.hypot(player.x - beforeX, player.y - beforeY);
  level.distance += moved;
  const strideBefore = Math.floor(level.distance / 0.55);
  player.stride += moved;
  if (Math.floor(level.distance / 0.55) > strideBefore && moved > 0) level.events.push('step');
  level.steps = Math.floor(level.distance / 0.55);

  if (input.pulse && level.oil > PULSE_COST + 2) {
    level.oil -= PULSE_COST;
    level.pulse = 1;
    revealAround(level, player.x, player.y, 6.5);
    burst(level, player.x, player.y, '#ffd98a', 22, 3.2);
    level.events.push('pulse');
  }

  level.oil -= level.spec.drain * dt * (dashing ? 1.5 : 1);
  revealAround(level, player.x, player.y, 1.75 + (level.oil / OIL_MAX) * 1.35);

  for (const shard of level.shards) {
    if (shard.taken) continue;
    if (Math.hypot(shard.x - player.x, shard.y - player.y) < 0.52) {
      shard.taken = true;
      level.shardsTaken += 1;
      level.oil = Math.min(OIL_MAX, level.oil + SHARD_OIL);
      run.score += 50;
      burst(level, shard.x, shard.y, '#ffb84d', 14, 1.9);
      level.events.push('shard');
    }
  }

  if (level.key && !level.key.taken && Math.hypot(level.key.x - player.x, level.key.y - player.y) < 0.55) {
    level.key.taken = true;
    level.hasKey = true;
    burst(level, level.key.x, level.key.y, '#ffe27a', 18, 2.1);
    level.events.push('key');
  }

  if (maze.door && !maze.door.open && level.hasKey) {
    const doorX = (maze.door.ax + maze.door.bx) / 2 + 0.5;
    const doorY = (maze.door.ay + maze.door.by) / 2 + 0.5;
    if (Math.hypot(doorX - player.x, doorY - player.y) < 1.05) {
      maze.door.open = true;
      level.hasKey = false;
      level.walls = wallBoxes(maze);
      burst(level, doorX, doorY, '#9fe8ff', 26, 2.6);
      level.events.push('door-open');
    }
  }

  for (const moth of level.moths) updateMoth(level, moth, dt);

  for (const particle of level.particles) {
    particle.age += dt;
    particle.x += particle.vx * dt;
    particle.y += particle.vy * dt;
    particle.vy -= dt * 0.7;
  }
  level.particles = level.particles.filter((particle) => particle.age < particle.life);

  const gateX = maze.gate.x + 0.5;
  const gateY = maze.gate.y + 0.5;
  if (Math.hypot(gateX - player.x, gateY - player.y) < 0.58) {
    const timeBonus = Math.max(0, Math.round((level.spec.par - level.time) * 4));
    const oilBonus = Math.round(level.oil * 2);
    run.score += 300 + timeBonus + oilBonus;
    run.totalTime += level.time;
    run.totalSteps += level.steps;
    run.totalShards += level.shardsTaken;
    level.over = {
      kind: run.levelIndex === LEVELS.length - 1 ? 'victory' : 'cleared',
      timeBonus,
      oilBonus,
      rating: ratingFor(level),
    };
    if (level.over.kind === 'victory') run.finished = true;
    burst(level, gateX, gateY, '#a8fff2', 42, 3.4);
    level.events.push(level.over.kind === 'victory' ? 'victory' : 'gate');
    return;
  }

  if (level.oil <= 0) {
    level.oil = 0;
    level.over = { kind: 'dark', rating: null };
    level.events.push('dark');
  }
}

export function ratingFor(level) {
  const ratio = level.time / level.spec.par;
  if (ratio <= 0.85 && level.oil > 35) return 'S';
  if (ratio <= 1.1) return 'A';
  if (ratio <= 1.45) return 'B';
  return 'C';
}

export function exploredShare(level) {
  return level.explored.size / (level.maze.cols * level.maze.rows);
}

export function formatTime(seconds) {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}
