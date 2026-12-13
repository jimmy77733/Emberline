// Emberline's renderer: a night maze lit by one lantern.
//
// The camera follows the lantern-bearer. Cells near the light are warm and
// clear, cells already explored stay dimly visible, and the rest is night.
// The lantern throws a three-layer glow (white-hot core, warm halo, wide
// falloff) that flickers like a real flame and gutters as the oil runs low;
// walls catch the light on the side facing it and throw soft shadows away
// from it. Fog banks drift through the corridors, embers and ash float on
// the air, moths beat pale wings with fading trails, and the gate stands in
// a pillar of rising light. The minimap is a parchment chart that fills in
// as the explored set grows, the HUD keeps the run timed and counted (time,
// steps, shards, oil in a little glass bottle whose flame shrinks with the
// level), and a compass needle always points at the gate.
//
// Everything is drawn procedurally on the canvas — gradients, seeded
// speckles, pre-rendered glow and fog sprites. No images, no network.
import { cellIndex } from './maze.js';
import { cellHash } from './rng.js';
import { LEVELS, OIL_MAX, exploredShare, formatTime } from './world.js';

const INK = '#eaf6f2';
const DIM = '#9fc4bd';
const GOLD = '#ffd98a';
const GATE = '#7ff5e2';

function roundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function panel(ctx, x, y, w, h) {
  roundedRect(ctx, x, y, w, h, 14);
  ctx.fillStyle = 'rgba(4, 24, 32, 0.82)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(127, 245, 226, 0.35)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

// Blend two #rrggbb colours; t=0 gives a, t=1 gives b.
function mix(a, b, t) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  const c = pa.map((v, i) => Math.round(v + (pb[i] - v) * Math.max(0, Math.min(1, t))));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

// A soft radial glow sprite, pre-rendered once and stamped wherever a
// light source needs a halo — far cheaper than a gradient per spark.
function glowSprite(stops) {
  const size = 128;
  const sprite = document.createElement('canvas');
  sprite.width = size;
  sprite.height = size;
  const g = sprite.getContext('2d');
  const gradient = g.createRadialGradient(size / 2, size / 2, 1, size / 2, size / 2, size / 2);
  for (const [at, colour] of stops) gradient.addColorStop(at, colour);
  g.fillStyle = gradient;
  g.fillRect(0, 0, size, size);
  return sprite;
}

// A blotchy fog puff: several overlapping soft blobs so banks of it never
// read as plain circles.
function fogSprite() {
  const size = 256;
  const sprite = document.createElement('canvas');
  sprite.width = size;
  sprite.height = size;
  const g = sprite.getContext('2d');
  for (let i = 0; i < 9; i += 1) {
    const x = size * (0.28 + cellHash(i, 5, 61) * 0.44);
    const y = size * (0.34 + cellHash(i, 9, 62) * 0.32);
    const r = size * (0.16 + cellHash(i, 13, 63) * 0.2);
    const gradient = g.createRadialGradient(x, y, 1, x, y, r);
    gradient.addColorStop(0, 'rgba(196, 228, 222, 0.16)');
    gradient.addColorStop(1, 'rgba(196, 228, 222, 0)');
    g.fillStyle = gradient;
    g.fillRect(0, 0, size, size);
  }
  return sprite;
}

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  const view = { width: 0, height: 0, cell: 64, camX: 0, camY: 0, buttons: [] };
  const sprites = {
    warm: glowSprite([[0, 'rgba(255, 224, 160, 1)'], [0.35, 'rgba(255, 184, 77, 0.55)'], [1, 'rgba(255, 140, 40, 0)']]),
    teal: glowSprite([[0, 'rgba(220, 255, 248, 1)'], [0.35, 'rgba(127, 245, 226, 0.5)'], [1, 'rgba(40, 180, 170, 0)']]),
    pale: glowSprite([[0, 'rgba(240, 244, 255, 1)'], [0.4, 'rgba(200, 212, 255, 0.45)'], [1, 'rgba(160, 175, 255, 0)']]),
    fog: fogSprite(),
  };
  // Renderer-side motion history for trails and dash afterimages. Purely
  // cosmetic: positions the world already visited, kept for a few frames.
  const mothTrails = new Map();
  let playerGhosts = [];
  let lastPlayerAt = null;
  const overSeenAt = new WeakMap();

  function resize() {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    view.width = window.innerWidth;
    view.height = window.innerHeight;
    canvas.width = Math.floor(view.width * ratio);
    canvas.height = Math.floor(view.height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    view.cell = Math.max(36, Math.min(82, Math.min(view.width / 15.5, view.height / 9.6)));
  }
  window.addEventListener('resize', resize);
  resize();

  function toScreen(x, y) {
    return {
      x: (x - view.camX) * view.cell + view.width / 2,
      y: (y - view.camY) * view.cell + view.height / 2,
    };
  }

  // Screen point to maze coordinates, plus the steering vector from the
  // player. Null over the HUD panels so clicks there never steer or chalk.
  function toWorld(px, py, level) {
    if (px < 330 && py < 240) return null;
    if (px > view.width - 300 && py < 300) return null;
    const x = (px - view.width / 2) / view.cell + view.camX;
    const y = (py - view.height / 2) / view.cell + view.camY;
    const dx = x - level.player.x;
    const dy = y - level.player.y;
    const length = Math.hypot(dx, dy);
    return { x, y, dx: length > 0.25 ? dx / length : 0, dy: length > 0.25 ? dy / length : 0 };
  }

  function stamp(sprite, x, y, radius, alpha) {
    if (alpha <= 0.003 || radius <= 0) return;
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
    ctx.globalAlpha = 1;
  }

  // Where the lantern hangs, in screen space. Shared by the character
  // drawing and the light layers so the glow sits on the flame.
  function lanternAt(level) {
    const { player } = level;
    const p = toScreen(player.x, player.y);
    const swing = Math.sin(player.stride * 9) * 0.16;
    return {
      x: p.x + Math.cos(player.facing + 0.7 + swing) * view.cell * 0.42,
      y: p.y + Math.sin(player.facing + 0.7 + swing) * view.cell * 0.3 + view.cell * 0.08,
    };
  }

  // Layered flame flicker: slow breathing, fast shiver, and a guttering
  // dip when the oil is nearly gone.
  function flickerAt(level, now) {
    let flicker = 1 + Math.sin(now * 9.3) * 0.014 + Math.sin(now * 23.7) * 0.009 + Math.sin(now * 3.1) * 0.01;
    const share = level.oil / OIL_MAX;
    if (share < 0.22) {
      const gutter = Math.max(0, Math.sin(now * 12.7) + Math.sin(now * 29.3) * 0.6 - 0.7);
      flicker -= gutter * (0.22 - share) * 1.5;
    }
    return Math.max(0.72, flicker);
  }

  function drawFloor(level, now) {
    const { maze, player } = level;
    const x0 = Math.max(0, Math.floor(view.camX - view.width / view.cell / 2 - 1));
    const x1 = Math.min(maze.cols - 1, Math.ceil(view.camX + view.width / view.cell / 2 + 1));
    const y0 = Math.max(0, Math.floor(view.camY - view.height / view.cell / 2 - 1));
    const y1 = Math.min(maze.rows - 1, Math.ceil(view.camY + view.height / view.cell / 2 + 1));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const seen = level.explored.has(cellIndex(maze, x, y));
        const dist = Math.hypot(x + 0.5 - player.x, y + 0.5 - player.y);
        const lit = Math.max(0, 1 - dist / 5.2);
        const checker = (x + y) % 2 === 0;
        let colour;
        if (!seen) colour = checker ? '#061a23' : '#05161e';
        else if (lit > 0.45) colour = checker ? '#1d4c57' : '#1a4550';
        else if (lit > 0.12) colour = checker ? '#133845' : '#12333f';
        else colour = checker ? '#0d2b38' : '#0b2631';
        const p = toScreen(x, y);
        ctx.fillStyle = colour;
        ctx.fillRect(p.x - 0.5, p.y - 0.5, view.cell + 1, view.cell + 1);
        if (!seen) continue;
        // Warm spill and a damp sheen that slides toward the lantern.
        if (lit > 0.04) {
          ctx.fillStyle = `rgba(255, 178, 92, ${(lit * lit * 0.13).toFixed(3)})`;
          ctx.fillRect(p.x - 0.5, p.y - 0.5, view.cell + 1, view.cell + 1);
        }
        if (lit > 0.3) {
          const towardX = (player.x - (x + 0.5)) / Math.max(0.6, dist);
          const towardY = (player.y - (y + 0.5)) / Math.max(0.6, dist);
          const sheen = ctx.createRadialGradient(
            p.x + view.cell * (0.5 + towardX * 0.22), p.y + view.cell * (0.5 + towardY * 0.22), 1,
            p.x + view.cell * 0.5, p.y + view.cell * 0.5, view.cell * 0.62,
          );
          sheen.addColorStop(0, `rgba(190, 240, 226, ${((lit - 0.3) * 0.16).toFixed(3)})`);
          sheen.addColorStop(1, 'rgba(190, 240, 226, 0)');
          ctx.fillStyle = sheen;
          ctx.fillRect(p.x, p.y, view.cell, view.cell);
        }
        // Seeded stone detail: glow-moss specks and the odd hairline crack.
        if (cellHash(x, y, 7) > 0.72) {
          const twinkle = 0.07 + 0.06 * Math.abs(Math.sin(now * 1.4 + cellHash(x, y, 10) * 9));
          ctx.fillStyle = `rgba(127, 245, 226, ${twinkle.toFixed(3)})`;
          const gx = p.x + view.cell * (0.2 + cellHash(x, y, 8) * 0.6);
          const gy = p.y + view.cell * (0.2 + cellHash(x, y, 9) * 0.6);
          ctx.beginPath();
          ctx.arc(gx, gy, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
        if (cellHash(x, y, 11) > 0.87) {
          ctx.strokeStyle = 'rgba(3, 16, 22, 0.55)';
          ctx.lineWidth = 1.2;
          const sx = p.x + view.cell * (0.15 + cellHash(x, y, 12) * 0.3);
          const sy = p.y + view.cell * (0.15 + cellHash(x, y, 13) * 0.3);
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx + view.cell * 0.22, sy + view.cell * (0.1 + cellHash(x, y, 14) * 0.2));
          ctx.lineTo(sx + view.cell * (0.34 + cellHash(x, y, 15) * 0.24), sy + view.cell * 0.3);
          ctx.stroke();
        }
      }
    }
    // The entrance threshold, so a run's start stays findable.
    const entry = toScreen(maze.entrance.x, maze.entrance.y);
    ctx.strokeStyle = 'rgba(255, 217, 138, 0.5)';
    ctx.lineWidth = 2;
    ctx.strokeRect(entry.x + 5, entry.y + 5, view.cell - 10, view.cell - 10);
  }

  function drawChalk(level) {
    ctx.lineCap = 'round';
    for (const key of level.chalk) {
      const x = key % level.maze.cols;
      const y = Math.floor(key / level.maze.cols);
      const p = toScreen(x + 0.5, y + 0.5);
      const arm = view.cell * 0.2;
      // A soft under-stroke makes the chalk look dusted on, not printed.
      for (const [width, alpha] of [[6, 0.16], [3, 0.85]]) {
        ctx.strokeStyle = `rgba(240, 248, 255, ${alpha})`;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(p.x - arm, p.y - arm);
        ctx.lineTo(p.x + arm, p.y + arm);
        ctx.moveTo(p.x + arm, p.y - arm);
        ctx.lineTo(p.x - arm, p.y + arm);
        ctx.stroke();
      }
    }
  }

  // A four-point sparkle glint, the kind asset packs sprinkle on treasure.
  function glint(x, y, size, alpha, colour = '255, 240, 200') {
    if (alpha <= 0.02 || size <= 0) return;
    ctx.fillStyle = `rgba(${colour}, ${Math.min(1, alpha).toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(x, y - size);
    ctx.quadraticCurveTo(x, y, x + size, y);
    ctx.quadraticCurveTo(x, y, x, y + size);
    ctx.quadraticCurveTo(x, y, x - size, y);
    ctx.quadraticCurveTo(x, y, x, y - size);
    ctx.fill();
  }

  function drawGate(level, now) {
    const { maze, player } = level;
    const p = toScreen(maze.gate.x + 0.5, maze.gate.y + 0.5);
    const dist = Math.hypot(maze.gate.x + 0.5 - player.x, maze.gate.y + 0.5 - player.y);
    const seen = level.explored.has(cellIndex(maze, maze.gate.x, maze.gate.y));
    const pulse = 0.82 + Math.sin(now * 2.1) * 0.18;
    // A pillar of light marks the way out through the dark: a wide faint
    // shaft with a bright core, both breathing slowly.
    for (const [halfWidth, alpha] of [[0.34, 0.10], [0.17, 0.20], [0.07, 0.30]]) {
      const beacon = ctx.createLinearGradient(p.x, p.y - view.cell * 3.6, p.x, p.y);
      beacon.addColorStop(0, 'rgba(127, 245, 226, 0)');
      beacon.addColorStop(1, `rgba(127, 245, 226, ${((seen ? alpha : alpha * 0.55) * pulse).toFixed(3)})`);
      ctx.fillStyle = beacon;
      ctx.fillRect(p.x - view.cell * halfWidth, p.y - view.cell * 3.6, view.cell * halfWidth * 2, view.cell * 3.6);
    }
    if (!seen && dist > 6) return;

    const w = view.cell * 0.86;
    const h = view.cell * 1.04;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    stamp(sprites.teal, p.x, p.y, view.cell * 1.7 * pulse, 0.55);
    ctx.restore();

    // Rotating rune ring around the arch.
    ctx.save();
    ctx.strokeStyle = `rgba(127, 245, 226, ${(0.4 * pulse).toFixed(3)})`;
    ctx.lineWidth = 2;
    ctx.setLineDash([7, 11]);
    ctx.lineDashOffset = -now * 26;
    ctx.beginPath();
    ctx.arc(p.x, p.y, w * 0.82, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    ctx.fillStyle = '#0b2e38';
    roundedRect(ctx, p.x - w / 2, p.y - h / 2, w, h, w * 0.42);
    ctx.fill();
    const swirl = ctx.createRadialGradient(p.x, p.y, 1, p.x, p.y, w * 0.62);
    swirl.addColorStop(0, '#eafffb');
    swirl.addColorStop(0.45, GATE);
    swirl.addColorStop(1, 'rgba(23, 120, 130, 0.15)');
    ctx.fillStyle = swirl;
    roundedRect(ctx, p.x - w / 2 + 5, p.y - h / 2 + 5, w - 10, h - 10, w * 0.36);
    ctx.fill();
    // Slow spiral arms turning inside the portal.
    ctx.save();
    roundedRect(ctx, p.x - w / 2 + 5, p.y - h / 2 + 5, w - 10, h - 10, w * 0.36);
    ctx.clip();
    ctx.strokeStyle = 'rgba(234, 255, 251, 0.5)';
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    for (let arm = 0; arm < 3; arm += 1) {
      ctx.beginPath();
      for (let s = 0; s <= 20; s += 1) {
        const t = s / 20;
        const angle = now * 1.15 + arm * ((Math.PI * 2) / 3) + t * 2.6;
        const r = 3 + t * w * 0.5;
        const sx = p.x + Math.cos(angle) * r;
        const sy = p.y + Math.sin(angle) * r * 1.12;
        if (s === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
    }
    ctx.restore();
    ctx.strokeStyle = GOLD;
    ctx.lineWidth = 3;
    roundedRect(ctx, p.x - w / 2, p.y - h / 2, w, h, w * 0.42);
    ctx.stroke();
    // Motes spiral up the pillar.
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 14; i += 1) {
      const rise = (now * 0.32 + i / 14) % 1;
      const angle = now * 2.3 + i * 2.4;
      const orbit = w * 0.3 * (1 - rise * 0.45);
      const mx = p.x + Math.cos(angle) * orbit;
      const my = p.y + h * 0.36 - rise * h * 1.9;
      stamp(sprites.teal, mx, my, 7 * (1 - rise * 0.5), 0.65 * (1 - rise));
    }
    ctx.restore();
    glint(p.x + w * 0.3, p.y - h * 0.34, 9, Math.max(0, Math.sin(now * 2.7)) ** 6, '220, 255, 248');
    ctx.fillStyle = INK;
    ctx.font = `700 ${Math.max(11, view.cell * 0.2)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('GATE', p.x, p.y - h / 2 - 9);
  }

  function drawPickups(level, now) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const shard of level.shards) {
      if (shard.taken) continue;
      const cellX = Math.floor(shard.x);
      const cellY = Math.floor(shard.y);
      if (!level.explored.has(cellIndex(level.maze, cellX, cellY))) continue;
      const p = toScreen(shard.x, shard.y + Math.sin(now * 2.6 + shard.phase) * 0.07);
      const r = view.cell * 0.17;
      stamp(sprites.warm, p.x, p.y, r * 3.4, 0.6 + Math.sin(now * 3.4 + shard.phase) * 0.14);
    }
    ctx.restore();
    for (const shard of level.shards) {
      if (shard.taken) continue;
      const cellX = Math.floor(shard.x);
      const cellY = Math.floor(shard.y);
      if (!level.explored.has(cellIndex(level.maze, cellX, cellY))) continue;
      const p = toScreen(shard.x, shard.y + Math.sin(now * 2.6 + shard.phase) * 0.07);
      const r = view.cell * 0.17;
      // The shard slowly turns on its axis, facets catching the light.
      const turn = Math.cos(now * 2.4 + shard.phase);
      const halfW = Math.max(r * 0.1, r * 0.68 * Math.abs(turn));
      const facet = ctx.createLinearGradient(p.x - halfW, p.y - r, p.x + halfW, p.y + r);
      facet.addColorStop(0, turn >= 0 ? '#ffe9b0' : '#ff9d3c');
      facet.addColorStop(0.5, '#ffb84d');
      facet.addColorStop(1, turn >= 0 ? '#e07f1e' : '#ffd98a');
      ctx.fillStyle = facet;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - r);
      ctx.lineTo(p.x + halfW, p.y);
      ctx.lineTo(p.x, p.y + r);
      ctx.lineTo(p.x - halfW, p.y);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 233, 176, 0.8)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = 'rgba(255, 246, 214, 0.9)';
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - r * 0.55);
      ctx.lineTo(p.x + halfW * 0.45, p.y);
      ctx.lineTo(p.x, p.y + r * 0.55);
      ctx.lineTo(p.x - halfW * 0.45, p.y);
      ctx.closePath();
      ctx.fill();
      // Two sparks orbit the shard; a glint flashes as it turns edge-on.
      for (let i = 0; i < 2; i += 1) {
        const angle = now * 3.1 + shard.phase + i * Math.PI;
        ctx.fillStyle = 'rgba(255, 217, 138, 0.85)';
        ctx.beginPath();
        ctx.arc(p.x + Math.cos(angle) * r * 1.5, p.y + Math.sin(angle) * r * 0.8, 1.7, 0, Math.PI * 2);
        ctx.fill();
      }
      glint(p.x, p.y - r * 0.7, r * 0.9, Math.max(0, Math.sin(now * 3 + shard.phase * 2)) ** 8);
    }
    if (level.key && !level.key.taken) {
      const cellX = Math.floor(level.key.x);
      const cellY = Math.floor(level.key.y);
      if (level.explored.has(cellIndex(level.maze, cellX, cellY))) {
        const p = toScreen(level.key.x, level.key.y + Math.sin(now * 2.2) * 0.06);
        const s = view.cell * 0.3;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        stamp(sprites.warm, p.x, p.y, s * 2.6, 0.55 + Math.sin(now * 2.8) * 0.15);
        ctx.restore();
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(Math.sin(now * 1.8) * 0.13);
        const gold = ctx.createLinearGradient(-s, -s, s, s);
        gold.addColorStop(0, '#fff3b0');
        gold.addColorStop(0.5, '#ffe27a');
        gold.addColorStop(1, '#d9a62e');
        ctx.strokeStyle = gold;
        ctx.lineWidth = Math.max(3, view.cell * 0.07);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(-s * 0.45, 0, s * 0.42, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-s * 0.05, 0);
        ctx.lineTo(s * 0.95, 0);
        ctx.moveTo(s * 0.62, 0);
        ctx.lineTo(s * 0.62, s * 0.42);
        ctx.moveTo(s * 0.95, 0);
        ctx.lineTo(s * 0.95, s * 0.55);
        ctx.stroke();
        ctx.restore();
        glint(p.x - s * 0.45, p.y - s * 0.42, s * 0.55, Math.max(0, Math.sin(now * 3.6)) ** 6);
        ctx.fillStyle = '#ffe27a';
        ctx.font = `700 ${Math.max(11, view.cell * 0.2)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText('KEY', p.x, p.y - s - 8);
      }
    }
  }

  function drawWalls(level) {
    const { player } = level;
    for (const box of level.walls) {
      const p = toScreen(box.x, box.y);
      const w = box.w * view.cell;
      const h = box.h * view.cell;
      if (p.x + w < -60 || p.y + h < -60 || p.x > view.width + 60 || p.y > view.height + 60) continue;
      if (box.door) {
        drawBarredDoor(p, w, h);
        continue;
      }
      // How strongly the lantern strikes this stretch of hedge.
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      const dx = player.x - cx;
      const dy = player.y - cy;
      const dist = Math.hypot(dx, dy);
      const lit = clamp01(1.18 - dist / 5.6);
      // Soft shadow thrown away from the lantern.
      if (lit > 0.05 && dist > 0.01) {
        const off = 3.5 * lit;
        ctx.fillStyle = `rgba(1, 8, 12, ${(0.34 * lit).toFixed(3)})`;
        roundedRect(ctx, p.x - (dx / dist) * off, p.y - (dy / dist) * off + 2, w, h, Math.min(7, h / 2, w / 2));
        ctx.fill();
      }
      const gradient = ctx.createLinearGradient(p.x, p.y, p.x, p.y + h);
      gradient.addColorStop(0, mix('#2a4a52', '#6db3a8', lit));
      gradient.addColorStop(0.45, mix('#1e3a42', '#417d84', lit));
      gradient.addColorStop(1, mix('#12262e', '#2e5a63', lit));
      ctx.fillStyle = gradient;
      roundedRect(ctx, p.x, p.y, w, h, Math.min(7, h / 2, w / 2));
      ctx.fill();
      // Warm wash on the lantern side, fading across the hedge.
      if (lit > 0.04) {
        const fromX = dx > 0 ? p.x + w : p.x;
        const toX = dx > 0 ? p.x : p.x + w;
        const fromY = dy > 0 ? p.y + h : p.y;
        const toY = dy > 0 ? p.y : p.y + h;
        const wash = Math.abs(dx) > Math.abs(dy)
          ? ctx.createLinearGradient(fromX, 0, toX, 0)
          : ctx.createLinearGradient(0, fromY, 0, toY);
        wash.addColorStop(0, `rgba(255, 190, 100, ${(0.30 * lit).toFixed(3)})`);
        wash.addColorStop(1, 'rgba(255, 190, 100, 0)');
        ctx.fillStyle = wash;
        roundedRect(ctx, p.x, p.y, w, h, Math.min(7, h / 2, w / 2));
        ctx.fill();
      }
      // Rim light along the edge that faces the lantern.
      ctx.strokeStyle = `rgba(255, 226, 170, ${(0.12 + 0.6 * lit).toFixed(3)})`;
      ctx.lineWidth = 2.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      if (w > h) {
        const edgeY = dy > 0 ? p.y + h - 1.2 : p.y + 1.2;
        ctx.moveTo(p.x + 3, edgeY);
        ctx.lineTo(p.x + w - 3, edgeY);
      } else {
        const edgeX = dx > 0 ? p.x + w - 1.2 : p.x + 1.2;
        ctx.moveTo(edgeX, p.y + 3);
        ctx.lineTo(edgeX, p.y + h - 3);
      }
      ctx.stroke();
      // Moss flecks, seeded by position so they never swim; brighter
      // where the light reaches them.
      const flecks = Math.floor(Math.max(w, h) / 26);
      ctx.fillStyle = `rgba(110, 210, 145, ${(0.22 + 0.4 * lit).toFixed(3)})`;
      for (let i = 0; i < flecks; i += 1) {
        const fx = p.x + cellHash(Math.round(box.x * 10), i, 21) * w;
        const fy = p.y + cellHash(i, Math.round(box.y * 10), 22) * h;
        ctx.beginPath();
        ctx.arc(fx, fy, 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  function drawBarredDoor(p, w, h) {
    ctx.fillStyle = '#233038';
    ctx.fillRect(p.x, p.y, w, h);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    stamp(sprites.warm, p.x + w / 2, p.y + h / 2, view.cell * 0.9, 0.35);
    ctx.restore();
    ctx.strokeStyle = '#c8d6da';
    ctx.lineWidth = 3.4;
    ctx.lineCap = 'round';
    const bars = 5;
    for (let i = 0; i < bars; i += 1) {
      const t = (i + 0.5) / bars;
      ctx.beginPath();
      if (w > h) {
        ctx.moveTo(p.x + w * t, p.y - view.cell * 0.34);
        ctx.lineTo(p.x + w * t, p.y + h + view.cell * 0.34);
      } else {
        ctx.moveTo(p.x - view.cell * 0.34, p.y + h * t);
        ctx.lineTo(p.x + w + view.cell * 0.34, p.y + h * t);
      }
      ctx.stroke();
    }
    const cx = p.x + w / 2;
    const cy = p.y + h / 2;
    ctx.fillStyle = '#ffe27a';
    roundedRect(ctx, cx - 11, cy - 8, 22, 18, 4);
    ctx.fill();
    ctx.strokeStyle = '#ffe27a';
    ctx.lineWidth = 3.4;
    ctx.beginPath();
    ctx.arc(cx, cy - 8, 8, Math.PI, 0);
    ctx.stroke();
    ctx.fillStyle = '#5c4a12';
    ctx.beginPath();
    ctx.arc(cx, cy + 1, 3.4, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawMoths(level, now) {
    for (const moth of level.moths) {
      const p = toScreen(moth.x, moth.y + Math.sin(now * 3.1 + moth.phase) * 0.06);
      // Trail of fading wing-dust behind the moth.
      let trail = mothTrails.get(moth);
      if (!trail) {
        trail = [];
        mothTrails.set(moth, trail);
      }
      trail.push({ x: moth.x, y: moth.y });
      if (trail.length > 14) trail.shift();
      if (p.x < -80 || p.y < -80 || p.x > view.width + 80 || p.y > view.height + 80) continue;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      trail.forEach((point, i) => {
        const tp = toScreen(point.x, point.y);
        stamp(sprites.pale, tp.x, tp.y, view.cell * 0.3, (i / trail.length) * 0.16);
      });
      stamp(sprites.pale, p.x, p.y, view.cell * 0.62, 0.4);
      ctx.restore();

      const flap = Math.sin(moth.phase);
      const wing = view.cell * 0.36;
      for (const side of [-1, 1]) {
        // Forewing and hindwing, beating out of phase like a real moth.
        for (const [scale, lag, lift] of [[1, 0, 0.16], [0.68, 0.7, 0.34]]) {
          const beat = Math.sin(moth.phase - lag);
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(side * (0.42 + beat * 0.38));
          const wingGradient = ctx.createLinearGradient(0, 0, side * wing, -wing * 0.4);
          wingGradient.addColorStop(0, 'rgba(238, 241, 255, 0.92)');
          wingGradient.addColorStop(1, 'rgba(178, 192, 240, 0.55)');
          ctx.fillStyle = wingGradient;
          ctx.beginPath();
          ctx.ellipse(
            side * wing * 0.62 * scale, -wing * lift * scale,
            wing * 0.68 * scale, wing * 0.34 * scale * (0.55 + Math.abs(flap) * 0.45),
            side * -0.5, 0, Math.PI * 2,
          );
          ctx.fill();
          // Eyespot on each forewing.
          if (scale === 1) {
            ctx.fillStyle = 'rgba(90, 105, 170, 0.75)';
            ctx.beginPath();
            ctx.arc(side * wing * 0.78, -wing * 0.3, wing * 0.11, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = 'rgba(255, 217, 138, 0.9)';
            ctx.beginPath();
            ctx.arc(side * wing * 0.78, -wing * 0.3, wing * 0.045, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
        // Feathery antenna.
        ctx.strokeStyle = 'rgba(223, 230, 255, 0.8)';
        ctx.lineWidth = 1.6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(p.x + side * view.cell * 0.04, p.y - view.cell * 0.16);
        ctx.quadraticCurveTo(
          p.x + side * view.cell * 0.2, p.y - view.cell * 0.34,
          p.x + side * view.cell * 0.3, p.y - view.cell * 0.3 + Math.sin(now * 6 + moth.phase) * 2,
        );
        ctx.stroke();
      }
      // Fuzzy segmented body.
      const body = ctx.createLinearGradient(p.x, p.y - view.cell * 0.2, p.x, p.y + view.cell * 0.22);
      body.addColorStop(0, '#f4f6ff');
      body.addColorStop(1, '#aab6dd');
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, view.cell * 0.11, view.cell * 0.21, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(90, 105, 170, 0.45)';
      ctx.lineWidth = 1.4;
      for (let i = 0; i < 3; i += 1) {
        const sy = p.y - view.cell * 0.02 + i * view.cell * 0.09;
        ctx.beginPath();
        ctx.moveTo(p.x - view.cell * 0.09, sy);
        ctx.quadraticCurveTo(p.x, sy + view.cell * 0.035, p.x + view.cell * 0.09, sy);
        ctx.stroke();
      }
      ctx.fillStyle = '#2b3350';
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(p.x + side * view.cell * 0.055, p.y - view.cell * 0.12, 2.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.beginPath();
        ctx.arc(p.x + side * view.cell * 0.055 - 0.8, p.y - view.cell * 0.12 - 0.8, 1, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#2b3350';
      }
    }
  }

  // One cloak silhouette; used for the bearer and its dash afterimages.
  function cloakShape(x, y, sway, bob, alpha) {
    const cell = view.cell;
    const gradient = ctx.createLinearGradient(x, y - cell * 0.44, x, y + cell * 0.38);
    gradient.addColorStop(0, '#f6c25c');
    gradient.addColorStop(0.55, '#eda63e');
    gradient.addColorStop(1, '#b96f24');
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.moveTo(x, y - cell * 0.44 + bob);
    ctx.quadraticCurveTo(x + cell * 0.34, y - cell * 0.1, x + cell * 0.28 + sway, y + cell * 0.32);
    // Wavy hem, rippling as the bearer walks.
    for (let i = 1; i <= 4; i += 1) {
      const t = i / 4;
      const hx = x + cell * (0.28 - 0.56 * t) + sway * (1 - t);
      const hy = y + cell * 0.36 + Math.sin(sway * 14 + t * 9) * cell * 0.022;
      ctx.quadraticCurveTo(hx + cell * 0.07, hy + cell * 0.045, hx, hy);
    }
    ctx.quadraticCurveTo(x - cell * 0.34, y - cell * 0.1, x, y - cell * 0.44 + bob);
    ctx.fill();
    ctx.restore();
  }

  function drawPlayer(level, now) {
    const { player } = level;
    const p = toScreen(player.x, player.y);
    const bob = Math.sin(player.stride * 9) * view.cell * 0.035;
    const sway = Math.sin(player.stride * 9) * view.cell * 0.045;
    const blink = player.invulnerable > 0 && Math.floor(now * 14) % 2 === 0;

    // Dash afterimages: ghosts of the cloak where the bearer just was.
    for (const ghost of playerGhosts) {
      const gp = toScreen(ghost.x, ghost.y);
      cloakShape(gp.x, gp.y, ghost.sway, 0, ghost.alpha);
    }

    ctx.save();
    if (blink) ctx.globalAlpha = 0.45;
    // Warm pool of light at the bearer's feet, then the soft shadow.
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    stamp(sprites.warm, p.x, p.y + view.cell * 0.16, view.cell * 0.95, 0.22);
    ctx.restore();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.beginPath();
    ctx.ellipse(p.x, p.y + view.cell * 0.32, view.cell * 0.3, view.cell * 0.12, 0, 0, Math.PI * 2);
    ctx.fill();

    // Scarf tail streaming behind the facing direction.
    const backX = Math.cos(player.facing + Math.PI);
    const backY = Math.sin(player.facing + Math.PI);
    ctx.strokeStyle = '#c94f38';
    ctx.lineWidth = view.cell * 0.11;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - view.cell * 0.26 + bob);
    for (let i = 1; i <= 3; i += 1) {
      const t = i / 3;
      ctx.lineTo(
        p.x + backX * view.cell * 0.42 * t + Math.sin(now * 7 + t * 5) * view.cell * 0.05 * t,
        p.y - view.cell * 0.26 + bob + backY * view.cell * 0.3 * t + view.cell * 0.1 * t
          + Math.cos(now * 6.2 + t * 4) * view.cell * 0.035 * t,
      );
    }
    ctx.stroke();

    cloakShape(p.x, p.y, sway, bob, 1);
    // Cloak trim and clasp.
    ctx.strokeStyle = 'rgba(255, 233, 176, 0.65)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - view.cell * 0.3 + bob);
    ctx.quadraticCurveTo(p.x + sway * 0.4, p.y, p.x + sway, p.y + view.cell * 0.34);
    ctx.stroke();
    ctx.fillStyle = GATE;
    ctx.beginPath();
    ctx.arc(p.x, p.y - view.cell * 0.28 + bob, 3.4, 0, Math.PI * 2);
    ctx.fill();

    // Hood and face, turned a little toward the facing direction.
    const faceX = p.x + Math.cos(player.facing) * view.cell * 0.07;
    const faceY = p.y - view.cell * 0.2 + bob + Math.sin(player.facing) * view.cell * 0.04;
    ctx.fillStyle = '#8a5218';
    ctx.beginPath();
    ctx.arc(faceX, faceY, view.cell * 0.21, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 217, 138, 0.8)';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(faceX, faceY, view.cell * 0.21, Math.PI * 1.05, Math.PI * 1.95);
    ctx.stroke();
    ctx.fillStyle = '#2a1a12';
    ctx.beginPath();
    ctx.arc(faceX, faceY + 2, view.cell * 0.145, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffe9b0';
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(faceX + side * view.cell * 0.055, faceY + 1, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // The lantern, swinging from one hand, flame teardrop inside glass.
    const lantern = lanternAt(level);
    ctx.strokeStyle = '#5c4a12';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(p.x + view.cell * 0.16, p.y + view.cell * 0.02);
    ctx.lineTo(lantern.x, lantern.y - view.cell * 0.16);
    ctx.stroke();
    const flame = flickerAt(level, now);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    stamp(sprites.warm, lantern.x, lantern.y, view.cell * 0.9 * flame, 0.5);
    ctx.restore();
    ctx.fillStyle = '#3a2c14';
    roundedRect(ctx, lantern.x - view.cell * 0.11, lantern.y - view.cell * 0.16, view.cell * 0.22, view.cell * 0.3, 4);
    ctx.fill();
    const glass = ctx.createLinearGradient(lantern.x, lantern.y - view.cell * 0.11, lantern.x, lantern.y + view.cell * 0.09);
    glass.addColorStop(0, '#fff6d8');
    glass.addColorStop(1, '#ffb84d');
    ctx.fillStyle = glass;
    roundedRect(ctx, lantern.x - view.cell * 0.07, lantern.y - view.cell * 0.11, view.cell * 0.14, view.cell * 0.2, 3);
    ctx.fill();
    const flameH = view.cell * 0.13 * flame;
    const lean = Math.sin(now * 10.7) * view.cell * 0.012;
    ctx.fillStyle = '#fffbe8';
    ctx.beginPath();
    ctx.moveTo(lantern.x + lean, lantern.y - flameH);
    ctx.quadraticCurveTo(lantern.x + view.cell * 0.035, lantern.y - flameH * 0.3, lantern.x, lantern.y + view.cell * 0.05);
    ctx.quadraticCurveTo(lantern.x - view.cell * 0.035, lantern.y - flameH * 0.3, lantern.x + lean, lantern.y - flameH);
    ctx.fill();
    ctx.restore();
  }

  function drawDarkness(level, now) {
    const { player } = level;
    const p = toScreen(player.x, player.y);
    const lantern = lanternAt(level);
    const lightCells = 2.5 + (level.oil / OIL_MAX) * 2.6 + level.pulse * 2.4;
    const radius = lightCells * view.cell;
    const flicker = flickerAt(level, now);
    const shade = ctx.createRadialGradient(p.x, p.y, radius * 0.24, p.x, p.y, radius * 1.75 * flicker);
    shade.addColorStop(0, 'rgba(3, 13, 19, 0)');
    shade.addColorStop(0.45, 'rgba(3, 13, 19, 0.22)');
    shade.addColorStop(0.75, 'rgba(2, 10, 16, 0.62)');
    shade.addColorStop(1, 'rgba(1, 7, 12, 0.93)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, view.width, view.height);

    // Three layers of lantern light over the shade: wide falloff, warm
    // halo, white-hot core on the flame itself.
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    stamp(sprites.warm, p.x, p.y, radius * 1.18 * flicker, 0.12);
    stamp(sprites.warm, p.x, p.y, radius * 0.64 * flicker, 0.18);
    stamp(sprites.warm, lantern.x, lantern.y, radius * 0.22 * flicker, 0.3);
    ctx.restore();

    if (level.pulse > 0) {
      const t = 1 - level.pulse;
      const ringR = (t * 6.5 + 1) * view.cell;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      stamp(sprites.warm, p.x, p.y, ringR * 0.55, level.pulse * level.pulse * 0.4);
      ctx.shadowColor = 'rgba(255, 190, 90, 0.9)';
      ctx.shadowBlur = 18;
      for (const [scale, width, alpha] of [[1, 5, 0.75], [0.84, 3, 0.45], [0.68, 2, 0.26]]) {
        ctx.strokeStyle = `rgba(255, 224, 160, ${(level.pulse * alpha).toFixed(3)})`;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.arc(p.x, p.y, ringR * scale, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.shadowBlur = 0;
      // Sparks riding the wavefront.
      for (let i = 0; i < 30; i += 1) {
        const angle = (i / 30) * Math.PI * 2 + cellHash(i, 3, 71) * 0.16;
        const wobble = 1 + Math.sin(now * 9 + i * 2.3) * 0.02;
        stamp(
          sprites.warm,
          p.x + Math.cos(angle) * ringR * wobble,
          p.y + Math.sin(angle) * ringR * wobble,
          8 + cellHash(i, 4, 72) * 9,
          level.pulse * 0.8,
        );
      }
      ctx.restore();
    }

    // Vignette to seat the scene.
    const vignette = ctx.createRadialGradient(
      view.width / 2, view.height / 2, Math.min(view.width, view.height) * 0.42,
      view.width / 2, view.height / 2, Math.max(view.width, view.height) * 0.78,
    );
    vignette.addColorStop(0, 'rgba(1, 7, 12, 0)');
    vignette.addColorStop(1, 'rgba(1, 7, 12, 0.5)');
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, view.width, view.height);
  }

  // Drifting fog banks. Screen-space and slow; a few warm-lit puffs hug
  // the lantern so the light seems to catch the mist.
  function drawFog(level, now) {
    const lantern = lanternAt(level);
    for (let i = 0; i < 14; i += 1) {
      const seedX = cellHash(i, 17, 81);
      const seedY = cellHash(i, 23, 82);
      const drift = now * (0.006 + seedY * 0.008) * (i % 2 === 0 ? 1 : -1);
      const x = (((seedX + drift) % 1) + 1) % 1 * (view.width + 520) - 260;
      const y = seedY * view.height + Math.sin(now * 0.16 + i * 1.9) * 26;
      const scale = 300 + seedX * 380;
      ctx.globalAlpha = 0.38 + Math.sin(now * 0.22 + i * 2.7) * 0.14;
      ctx.drawImage(sprites.fog, x - scale / 2, y - scale / 4, scale, scale / 2);
    }
    ctx.globalAlpha = 1;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 3; i += 1) {
      const angle = now * 0.24 + i * 2.1;
      const x = lantern.x + Math.cos(angle) * view.cell * 1.5;
      const y = lantern.y + Math.sin(angle) * view.cell * 0.9;
      stamp(sprites.warm, x, y, view.cell * 2.1, 0.07);
    }
    ctx.restore();
  }

  // Embers and ash on the air: warm and bright near the lantern, grey and
  // faint out in the dark. Deterministic seeds, wrapped around the camera.
  function drawEmbers(level, now) {
    const { player } = level;
    const spanX = 21;
    const spanY = 13;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 110; i += 1) {
      const seedX = cellHash(i, 29, 91);
      const seedY = cellHash(i, 37, 92);
      const rise = 0.05 + cellHash(i, 41, 93) * 0.11;
      const wx = view.camX - spanX / 2 + (((seedX * spanX + now * 0.07 * (0.4 + seedY)) % spanX) + spanX) % spanX
        + Math.sin(now * 0.9 + i * 1.7) * 0.16;
      const wy = view.camY - spanY / 2 + (((seedY * spanY - now * rise) % spanY) + spanY) % spanY;
      const p = toScreen(wx, wy);
      const dist = Math.hypot(wx - player.x, wy - player.y);
      const near = clamp01(1.25 - dist / 4.6);
      const twinkle = 0.45 + 0.55 * Math.abs(Math.sin(now * (1.6 + seedX * 2) + i * 2.9));
      if (near > 0.25) {
        stamp(sprites.warm, p.x, p.y, 4 + seedY * 4.5, near * twinkle * 0.55);
      } else {
        ctx.globalAlpha = (0.1 + near * 0.3) * twinkle;
        ctx.fillStyle = '#b9c8c4';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 1.3 + seedX * 1.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
    ctx.restore();
  }

  function drawParticles(level) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const particle of level.particles) {
      const p = toScreen(particle.x, particle.y);
      const fade = Math.max(0, 1 - particle.age / particle.life);
      ctx.globalAlpha = fade * 0.35;
      ctx.fillStyle = particle.colour;
      ctx.beginPath();
      ctx.arc(p.x, p.y, particle.size * view.cell * 2.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = fade;
      ctx.beginPath();
      ctx.arc(p.x, p.y, particle.size * view.cell, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  function drawFireflies(now) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 26; i += 1) {
      const seedX = cellHash(i, 31, 41);
      const seedY = cellHash(i, 47, 42);
      const x = ((seedX + now * 0.008 * (0.5 + seedY)) % 1) * view.width;
      const y = (seedY + Math.sin(now * 0.7 + i * 1.7) * 0.012) * view.height;
      const twinkle = 0.35 + 0.65 * Math.abs(Math.sin(now * 1.3 + i * 2.1));
      stamp(sprites.teal, x, y, 7, twinkle * 0.4);
    }
    ctx.restore();
  }

  function statLine(label, value, x, y, colour = INK) {
    ctx.fillStyle = DIM;
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(label, x, y);
    ctx.fillStyle = colour;
    ctx.font = '700 17px system-ui, sans-serif';
    ctx.fillText(value, x, y + 19);
  }

  // The oil gauge as a little glass bottle: amber oil sloshing inside, a
  // flame above the wick that shrinks and sputters as the level falls.
  function drawOilBottle(level, now, x, y) {
    const share = Math.max(0, level.oil / OIL_MAX);
    const w = 20;
    const h = 30;
    const flicker = flickerAt(level, now);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    stamp(sprites.warm, x + w / 2, y - 6, 16 + share * 22, 0.25 + share * 0.5);
    ctx.restore();
    // Flame above the wick.
    const flameH = (3.5 + share * 11) * flicker;
    const lean = Math.sin(now * 11.3) * 1.6;
    const flameGradient = ctx.createLinearGradient(x + w / 2, y - flameH, x + w / 2, y + 2);
    flameGradient.addColorStop(0, 'rgba(255, 246, 214, 0.95)');
    flameGradient.addColorStop(0.55, share < 0.25 ? 'rgba(255, 122, 92, 0.9)' : 'rgba(255, 184, 77, 0.92)');
    flameGradient.addColorStop(1, 'rgba(224, 127, 30, 0.25)');
    ctx.fillStyle = flameGradient;
    ctx.beginPath();
    ctx.moveTo(x + w / 2 + lean, y - flameH);
    ctx.quadraticCurveTo(x + w / 2 + 4.6, y - flameH * 0.32, x + w / 2, y + 1);
    ctx.quadraticCurveTo(x + w / 2 - 4.6, y - flameH * 0.32, x + w / 2 + lean, y - flameH);
    ctx.fill();
    // Glass body with the oil inside.
    roundedRect(ctx, x, y, w, h, 6);
    ctx.fillStyle = 'rgba(190, 240, 226, 0.10)';
    ctx.fill();
    ctx.save();
    roundedRect(ctx, x, y, w, h, 6);
    ctx.clip();
    const oilTop = y + h - share * (h - 5);
    const oilGradient = ctx.createLinearGradient(x, oilTop, x, y + h);
    oilGradient.addColorStop(0, share < 0.25 ? '#ff7a5c' : '#ffc65c');
    oilGradient.addColorStop(1, '#c46a14');
    ctx.fillStyle = oilGradient;
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x, oilTop + Math.sin(now * 5.2) * 1.1);
    ctx.quadraticCurveTo(x + w / 2, oilTop - 2.4 + Math.cos(now * 4.4) * 1.1, x + w, oilTop + Math.cos(now * 5.2) * 1.1);
    ctx.lineTo(x + w, y + h);
    ctx.closePath();
    ctx.fill();
    // Glass highlight.
    ctx.fillStyle = 'rgba(255, 255, 255, 0.20)';
    ctx.fillRect(x + 3, y + 3, 3.4, h - 7);
    ctx.restore();
    roundedRect(ctx, x, y, w, h, 6);
    ctx.strokeStyle = share < 0.25 && Math.sin(now * 6) > 0 ? 'rgba(255, 122, 92, 0.95)' : 'rgba(255, 217, 138, 0.75)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    // Cork neck.
    ctx.fillStyle = '#8a6a3a';
    ctx.fillRect(x + w / 2 - 3.4, y - 3.4, 6.8, 4.4);
  }

  function drawHud(run, level, muted, now) {
    panel(ctx, 16, 16, 306, 196);
    ctx.fillStyle = GOLD;
    ctx.font = '700 21px Georgia, serif';
    ctx.textAlign = 'left';
    ctx.fillText('EMBERLINE', 34, 48);
    ctx.fillStyle = DIM;
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.fillText(`Maze ${run.levelIndex + 1} of ${LEVELS.length} · ${level.spec.name}`, 34, 68);
    statLine('TIME', formatTime(level.time), 34, 92);
    statLine('STEPS', String(level.steps), 118, 92);
    statLine('SHARDS', `${level.shardsTaken}/${level.shards.length}`, 196, 92, '#ffb84d');
    statLine('SCORE', String(run.score), 34, 138, GOLD);
    statLine('MAP', `${Math.round(exploredShare(level) * 100)}%`, 118, 138, GATE);
    if (level.hasKey) statLine('KEY', 'held', 196, 138, '#ffe27a');
    else if (level.maze.door && !level.maze.door.open) statLine('DOOR', 'barred', 196, 138, '#ffb0a0');
    else statLine('GATE', 'open way', 196, 138, GATE);

    // Oil bottle and bar, dash stamina beside them.
    ctx.fillStyle = DIM;
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.fillText('LANTERN OIL', 62, 176);
    drawOilBottle(level, now, 36, 172);
    roundedRect(ctx, 62, 182, 168, 12, 6);
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.fill();
    const oilShare = Math.max(0, level.oil / OIL_MAX);
    const oilGradient = ctx.createLinearGradient(62, 0, 230, 0);
    oilGradient.addColorStop(0, oilShare < 0.25 ? '#ff7a5c' : '#ffb84d');
    oilGradient.addColorStop(1, '#ffe9a8');
    roundedRect(ctx, 62, 182, Math.max(10, 168 * oilShare), 12, 6);
    ctx.fillStyle = oilGradient;
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    roundedRect(ctx, 64, 184, Math.max(6, 168 * oilShare - 4), 3.4, 2);
    ctx.fill();
    ctx.fillStyle = DIM;
    ctx.fillText('DASH', 244, 176);
    roundedRect(ctx, 244, 182, 60, 12, 6);
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.fill();
    roundedRect(ctx, 244, 182, Math.max(6, 60 * level.player.stamina), 12, 6);
    ctx.fillStyle = GATE;
    ctx.fill();

    // Compass needle to the gate.
    const cx = 282;
    const cy = 52;
    const angle = Math.atan2(level.maze.gate.y + 0.5 - level.player.y, level.maze.gate.x + 0.5 - level.player.x);
    ctx.strokeStyle = 'rgba(127, 245, 226, 0.5)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, 19, 0, Math.PI * 2);
    ctx.stroke();
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.fillStyle = GATE;
    ctx.beginPath();
    ctx.moveTo(15, 0);
    ctx.lineTo(-7, -6);
    ctx.lineTo(-3, 0);
    ctx.lineTo(-7, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = DIM;
    ctx.font = '600 9px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('GATE', cx, cy + 32);

    ctx.fillStyle = 'rgba(234, 246, 242, 0.78)';
    ctx.font = '500 13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(
      `WASD / arrows move · Shift dash · Space light pulse (${6} oil) · click chalk · right-click erase · P pause · M ${muted ? 'unmute' : 'mute'}`,
      view.width / 2,
      view.height - 18,
    );
  }

  function drawMinimap(level, now) {
    const { maze } = level;
    const scale = Math.min(252 / maze.cols, 176 / maze.rows);
    const w = maze.cols * scale;
    const h = maze.rows * scale;
    const x = view.width - w - 34;
    const y = 16;
    // Parchment chart: aged amber ground, gilt frame, inked walls.
    const parchment = ctx.createLinearGradient(x, y, x + w, y + h + 44);
    parchment.addColorStop(0, '#2e2113');
    parchment.addColorStop(0.55, '#241a0f');
    parchment.addColorStop(1, '#1a120a');
    roundedRect(ctx, x - 12, y - 8, w + 24, h + 44, 12);
    ctx.fillStyle = parchment;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 217, 138, 0.5)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.save();
    ctx.setLineDash([4, 5]);
    ctx.strokeStyle = 'rgba(255, 217, 138, 0.28)';
    ctx.lineWidth = 1;
    roundedRect(ctx, x - 7, y - 3, w + 14, h + 34, 9);
    ctx.stroke();
    ctx.restore();
    // Age spots on the parchment, seeded so they sit still.
    for (let i = 0; i < 16; i += 1) {
      const sx = x - 6 + cellHash(i, 53, 101) * (w + 12);
      const sy = y - 2 + cellHash(i, 59, 102) * (h + 30);
      ctx.fillStyle = `rgba(201, 168, 106, ${(0.04 + cellHash(i, 61, 103) * 0.06).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, 4 + cellHash(i, 67, 104) * 12, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = GOLD;
    ctx.font = '700 8.5px Georgia, serif';
    ctx.textAlign = 'left';
    ctx.fillText('MAP — fills as you explore', x, y + 8);
    const top = y + 16;
    for (let cy = 0; cy < maze.rows; cy += 1) {
      for (let cx = 0; cx < maze.cols; cx += 1) {
        if (!level.explored.has(cellIndex(maze, cx, cy))) continue;
        ctx.fillStyle = (cx + cy) % 2 === 0 ? '#8a6f45' : '#7d643c';
        ctx.fillRect(x + cx * scale, top + cy * scale, scale, scale);
      }
    }
    ctx.strokeStyle = '#2e2013';
    ctx.lineWidth = Math.max(1.1, scale * 0.2);
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (const cell of maze.cells) {
      if (!level.explored.has(cellIndex(maze, cell.x, cell.y))) continue;
      const px = x + cell.x * scale;
      const py = top + cell.y * scale;
      if (cell.n) { ctx.moveTo(px, py); ctx.lineTo(px + scale, py); }
      if (cell.w) { ctx.moveTo(px, py); ctx.lineTo(px, py + scale); }
      if (cell.e) { ctx.moveTo(px + scale, py); ctx.lineTo(px + scale, py + scale); }
      if (cell.s) { ctx.moveTo(px, py + scale); ctx.lineTo(px + scale, py + scale); }
    }
    ctx.stroke();
    ctx.fillStyle = 'rgba(255, 250, 238, 0.95)';
    for (const key of level.chalk) {
      const cx = key % maze.cols;
      const cy = Math.floor(key / maze.cols);
      ctx.fillRect(x + (cx + 0.32) * scale, top + (cy + 0.32) * scale, scale * 0.36, scale * 0.36);
    }
    if (level.key && !level.key.taken && level.explored.has(cellIndex(maze, Math.floor(level.key.x), Math.floor(level.key.y)))) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      stamp(sprites.warm, x + level.key.x * scale, top + level.key.y * scale, 12, 0.8);
      ctx.restore();
      ctx.fillStyle = '#ffe27a';
      ctx.beginPath();
      ctx.arc(x + level.key.x * scale, top + level.key.y * scale, Math.max(3, scale * 0.34), 0, Math.PI * 2);
      ctx.fill();
    }
    if (level.explored.has(cellIndex(maze, maze.gate.x, maze.gate.y))) {
      const gx = x + (maze.gate.x + 0.5) * scale;
      const gy = top + (maze.gate.y + 0.5) * scale;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      stamp(sprites.teal, gx, gy, 14 + Math.sin(now * 3) * 3, 0.85);
      ctx.restore();
      ctx.fillStyle = GATE;
      ctx.beginPath();
      ctx.arc(gx, gy, Math.max(3.6, scale * 0.42), 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = GOLD;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    // The bearer: a warm dot with a facing tick.
    const px = x + level.player.x * scale;
    const py = top + level.player.y * scale;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    stamp(sprites.warm, px, py, 13, 0.75);
    ctx.restore();
    ctx.fillStyle = '#ffe9a8';
    ctx.beginPath();
    ctx.arc(px, py, Math.max(3.2, scale * 0.36), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#b96f24';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.strokeStyle = '#ffe9a8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px + Math.cos(level.player.facing) * scale * 0.85, py + Math.sin(level.player.facing) * scale * 0.85);
    ctx.stroke();
    // Compass rose in the chart's corner.
    const roseX = x + w - 15;
    const roseY = top + 16;
    ctx.fillStyle = 'rgba(26, 18, 10, 0.55)';
    ctx.beginPath();
    ctx.arc(roseX, roseY, 15, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 217, 138, 0.65)';
    ctx.lineWidth = 1.2;
    for (let i = 0; i < 4; i += 1) {
      const a = (i * Math.PI) / 2 - Math.PI / 2;
      const long = i === 0 ? 11 : 7.5;
      ctx.beginPath();
      ctx.moveTo(roseX, roseY);
      ctx.lineTo(roseX + Math.cos(a) * long, roseY + Math.sin(a) * long);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(255, 217, 138, 0.85)';
    ctx.font = '700 8px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.fillText('N', roseX, roseY - 13);
  }

  function drawBanner(level) {
    if (level.banner <= 0) return;
    const alpha = Math.min(1, level.banner / 0.7, (2.6 - level.banner) / 0.35 + 0.2);
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.textAlign = 'center';
    ctx.shadowColor = 'rgba(255, 190, 90, 0.55)';
    ctx.shadowBlur = 22;
    ctx.fillStyle = GOLD;
    ctx.font = '700 40px Georgia, serif';
    ctx.fillText(level.spec.name, view.width / 2, view.height * 0.24);
    ctx.shadowBlur = 0;
    // Flourish rules either side of a small diamond.
    const ruleY = view.height * 0.24 + 14;
    ctx.strokeStyle = 'rgba(255, 217, 138, 0.65)';
    ctx.lineWidth = 1.4;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(view.width / 2 + side * 16, ruleY);
      ctx.lineTo(view.width / 2 + side * 130, ruleY);
      ctx.stroke();
    }
    ctx.fillStyle = GOLD;
    ctx.beginPath();
    ctx.moveTo(view.width / 2, ruleY - 6);
    ctx.lineTo(view.width / 2 + 6, ruleY);
    ctx.lineTo(view.width / 2, ruleY + 6);
    ctx.lineTo(view.width / 2 - 6, ruleY);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = INK;
    ctx.font = '500 16px system-ui, sans-serif';
    const hint = level.maze.door
      ? 'Find the key, unbar the door, reach the gate before the oil dies.'
      : 'Gather ember shards to keep the lantern alive. Reach the gate.';
    ctx.fillText(hint, view.width / 2, view.height * 0.24 + 42);
    ctx.restore();
  }

  function button(id, label, cx, cy, w = 260) {
    const rect = { id, x: cx - w / 2, y: cy - 25, w, h: 50 };
    view.buttons.push(rect);
    ctx.save();
    ctx.shadowColor = 'rgba(255, 184, 77, 0.45)';
    ctx.shadowBlur = 16;
    const gradient = ctx.createLinearGradient(rect.x, rect.y, rect.x, rect.y + rect.h);
    gradient.addColorStop(0, '#ffd98a');
    gradient.addColorStop(0.5, '#ffb84d');
    gradient.addColorStop(1, '#e07f1e');
    roundedRect(ctx, rect.x, rect.y, rect.w, rect.h, 12);
    ctx.fillStyle = gradient;
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = 'rgba(255, 246, 214, 0.8)';
    ctx.lineWidth = 1.4;
    roundedRect(ctx, rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2, 11);
    ctx.stroke();
    ctx.fillStyle = '#2a1a08';
    ctx.font = '700 18px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(label, cx, cy + 6);
    return rect;
  }

  function drawTitle(run, level, now) {
    ctx.fillStyle = 'rgba(2, 12, 18, 0.48)';
    ctx.fillRect(0, 0, view.width, view.height);
    const cx = view.width / 2;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    stamp(sprites.warm, cx, view.height * 0.27, 340 * flickerAt(level, now), 0.4);
    ctx.restore();
    ctx.textAlign = 'center';
    const titleGradient = ctx.createLinearGradient(cx, view.height * 0.3 - 76, cx, view.height * 0.3 + 8);
    titleGradient.addColorStop(0, '#fff3cf');
    titleGradient.addColorStop(0.55, GOLD);
    titleGradient.addColorStop(1, '#e07f1e');
    ctx.save();
    ctx.shadowColor = 'rgba(255, 184, 77, 0.65)';
    ctx.shadowBlur = 30;
    ctx.fillStyle = titleGradient;
    ctx.font = '700 76px Georgia, serif';
    ctx.fillText('EMBERLINE', cx, view.height * 0.3);
    ctx.restore();
    ctx.fillStyle = INK;
    ctx.font = '500 20px Georgia, serif';
    ctx.fillText('Five night mazes. One lantern. Oil enough — if you keep gathering embers.', cx, view.height * 0.3 + 42);
    const lines = [
      'Reach each glowing GATE before the lantern oil runs out.',
      'Ember shards refill the oil · pale moths steal it · barred doors need their key.',
      'The map fills in as you explore. Chalk marks remember your dead ends.',
      'WASD / arrows or hold the mouse to move · Shift dash · Space light pulse',
    ];
    ctx.font = '500 16px system-ui, sans-serif';
    ctx.fillStyle = DIM;
    lines.forEach((line, i) => ctx.fillText(line, cx, view.height * 0.47 + i * 27));
    button('start', 'Light the lantern  (Enter)', cx, view.height * 0.72, 320);
    ctx.fillStyle = 'rgba(234,246,242,0.65)';
    ctx.font = '500 13px system-ui, sans-serif';
    ctx.fillText(`Run seed ${run.seed} · every maze is generated fresh · sound on first input (M mutes)`, cx, view.height * 0.72 + 58);
  }

  // The clear seal: stamped onto the panel with a thump when a gate falls.
  function drawStamp(level, cx, cy, now) {
    const over = level.over;
    if (over.kind === 'dark') return;
    if (!overSeenAt.has(over)) overSeenAt.set(over, now);
    const t = clamp01((now - overSeenAt.get(over)) / 0.45);
    const ease = 1 - (1 - t) ** 3;
    const scale = 1 + (1 - ease) * 1.5;
    const colour = over.kind === 'victory' ? '255, 217, 138' : '127, 245, 226';
    ctx.save();
    ctx.translate(cx + 212, cy + 116);
    ctx.rotate(-0.16 + (1 - ease) * 0.22);
    ctx.scale(scale, scale);
    ctx.globalAlpha = 0.25 + ease * 0.7;
    ctx.strokeStyle = `rgba(${colour}, 0.95)`;
    ctx.lineWidth = 3.4;
    ctx.beginPath();
    ctx.arc(0, 0, 58, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(0, 0, 50, 0, Math.PI * 2);
    ctx.stroke();
    ctx.save();
    ctx.setLineDash([3, 5]);
    ctx.beginPath();
    ctx.arc(0, 0, 43, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = `rgba(${colour}, 0.95)`;
    ctx.textAlign = 'center';
    ctx.font = '700 44px Georgia, serif';
    ctx.fillText(over.rating || 'S', 0, 8);
    ctx.font = '700 8.5px Georgia, serif';
    ctx.fillText(over.kind === 'victory' ? 'DAWN REACHED' : 'GATE CROSSED', 0, 30);
    ctx.restore();
    if (t < 1) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      stamp(sprites.teal, cx + 212, cy + 116, 70 + t * 90, (1 - t) * 0.5);
      ctx.restore();
    }
  }

  function drawEndPanel(run, level, now) {
    const over = level.over;
    ctx.fillStyle = 'rgba(2, 12, 18, 0.62)';
    ctx.fillRect(0, 0, view.width, view.height);
    const cx = view.width / 2;
    const cy = view.height / 2;
    panel(ctx, cx - 300, cy - 218, 600, 436);
    ctx.textAlign = 'center';
    if (over.kind === 'dark') {
      ctx.fillStyle = '#ffb0a0';
      ctx.font = '700 44px Georgia, serif';
      ctx.fillText('The lantern died', cx, cy - 138);
      ctx.fillStyle = INK;
      ctx.font = '500 17px system-ui, sans-serif';
      ctx.fillText(`Maze ${run.levelIndex + 1} · ${level.spec.name} went dark at ${formatTime(level.time)}.`, cx, cy - 98);
      ctx.fillText('Detour for ember shards, chalk your dead ends, and dash the long straights.', cx, cy - 70);
    } else if (over.kind === 'victory') {
      ctx.fillStyle = GATE;
      ctx.font = '700 44px Georgia, serif';
      ctx.fillText('Dawn, reached', cx, cy - 138);
      ctx.fillStyle = INK;
      ctx.font = '500 17px system-ui, sans-serif';
      ctx.fillText('All five gates crossed with the lantern still burning.', cx, cy - 98);
    } else {
      ctx.fillStyle = GATE;
      ctx.font = '700 44px Georgia, serif';
      ctx.fillText(`Gate ${run.levelIndex + 1} crossed`, cx, cy - 138);
      ctx.fillStyle = INK;
      ctx.font = '500 17px system-ui, sans-serif';
      ctx.fillText(`${level.spec.name} · rating ${over.rating} · time bonus +${over.timeBonus} · oil bonus +${over.oilBonus}`, cx, cy - 98);
    }
    const rows = over.kind === 'victory'
      ? [
        ['Total time', formatTime(run.totalTime)],
        ['Total steps', String(run.totalSteps)],
        ['Ember shards', String(run.totalShards)],
        ['Final score', String(run.score)],
      ]
      : [
        ['Time', `${formatTime(level.time)}  (par ${formatTime(level.spec.par)})`],
        ['Steps', String(level.steps)],
        ['Shards', `${level.shardsTaken} of ${level.shards.length}`],
        ['Map explored', `${Math.round(exploredShare(level) * 100)}%`],
        ['Oil left', `${Math.max(0, Math.round(level.oil))}`],
        ['Score', String(run.score)],
      ];
    rows.forEach(([label, value], i) => {
      const y = cy - 34 + i * 34;
      ctx.fillStyle = DIM;
      ctx.font = '600 14px system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(label.toUpperCase(), cx - 24, y);
      ctx.fillStyle = INK;
      ctx.font = '700 19px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(value, cx + 24, y);
    });
    drawStamp(level, cx, cy, now);
    ctx.textAlign = 'center';
    if (over.kind === 'cleared') button('next', `Into maze ${run.levelIndex + 2}  (Enter)`, cx, cy + 184, 320);
    else if (over.kind === 'dark') button('retry', 'Relight and retry  (Enter)', cx, cy + 184, 320);
    else button('again', 'Run it again  (Enter)', cx, cy + 184, 320);
  }

  function drawPaused() {
    ctx.fillStyle = 'rgba(2, 12, 18, 0.6)';
    ctx.fillRect(0, 0, view.width, view.height);
    ctx.textAlign = 'center';
    ctx.fillStyle = GOLD;
    ctx.font = '700 44px Georgia, serif';
    ctx.fillText('Paused', view.width / 2, view.height / 2 - 12);
    ctx.fillStyle = INK;
    ctx.font = '500 16px system-ui, sans-serif';
    ctx.fillText('P or Esc to keep walking · R restarts this maze', view.width / 2, view.height / 2 + 26);
  }

  // One frame. `screen` is title | play | paused; level.over draws its panel
  // over the play screen. Returns the clickable buttons drawn this frame.
  function draw({ screen, run, level, now, muted }) {
    view.buttons = [];
    const gradient = ctx.createLinearGradient(0, 0, 0, view.height);
    gradient.addColorStop(0, '#07232e');
    gradient.addColorStop(1, '#04141b');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, view.width, view.height);

    const shakeX = level.shake > 0 ? (Math.random() - 0.5) * level.shake * 14 : 0;
    const shakeY = level.shake > 0 ? (Math.random() - 0.5) * level.shake * 14 : 0;
    view.camX = level.player.x + shakeX / view.cell;
    view.camY = level.player.y + shakeY / view.cell;
    if (screen === 'title') {
      view.camX = level.maze.cols / 2 + Math.sin(now * 0.11) * 2.4;
      view.camY = level.maze.rows / 2 + Math.cos(now * 0.09) * 1.4;
    }

    // Track the bearer's recent positions; fast movement leaves ghosts.
    if (lastPlayerAt && now > lastPlayerAt.now) {
      const speed = Math.hypot(level.player.x - lastPlayerAt.x, level.player.y - lastPlayerAt.y)
        / (now - lastPlayerAt.now);
      if (speed > 5.2 && screen === 'play' && !level.over) {
        playerGhosts.push({
          x: level.player.x,
          y: level.player.y,
          sway: Math.sin(level.player.stride * 9) * view.cell * 0.045,
          alpha: 0.34,
        });
      }
    }
    lastPlayerAt = { x: level.player.x, y: level.player.y, now };
    for (const ghost of playerGhosts) ghost.alpha -= 0.016;
    playerGhosts = playerGhosts.filter((ghost) => ghost.alpha > 0.02).slice(-9);

    drawFloor(level, now);
    drawChalk(level);
    drawGate(level, now);
    drawPickups(level, now);
    drawWalls(level);
    drawMoths(level, now);
    drawPlayer(level, now);
    drawParticles(level);
    drawDarkness(level, now);
    drawFog(level, now);
    drawEmbers(level, now);
    drawFireflies(now);

    if (screen === 'title') {
      drawTitle(run, level, now);
    } else {
      drawHud(run, level, muted, now);
      drawMinimap(level, now);
      drawBanner(level);
      if (screen === 'paused') drawPaused();
      if (level.over) drawEndPanel(run, level, now);
    }
    return view.buttons;
  }

  return { draw, toWorld, view };
}
