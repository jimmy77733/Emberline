// Emberline's renderer: a night maze lit by one lantern.
//
// The camera follows the lantern-bearer. Cells near the light are warm and
// clear, cells already explored stay dimly visible, and the rest is night.
// The minimap in the corner fills in as the explored set grows, the HUD keeps
// the run timed and counted (time, steps, shards, oil), and a compass needle
// always points at the gate so the way out is marked even in the dark.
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

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  const view = { width: 0, height: 0, cell: 64, camX: 0, camY: 0, buttons: [] };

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
        else if (lit > 0.45) colour = checker ? '#1a4550' : '#17404b';
        else if (lit > 0.12) colour = checker ? '#12333f' : '#102e39';
        else colour = checker ? '#0c2733' : '#0a232e';
        const p = toScreen(x, y);
        ctx.fillStyle = colour;
        ctx.fillRect(p.x - 0.5, p.y - 0.5, view.cell + 1, view.cell + 1);
        if (seen && cellHash(x, y, 7) > 0.72) {
          ctx.fillStyle = 'rgba(127, 245, 226, 0.10)';
          const gx = p.x + view.cell * (0.2 + cellHash(x, y, 8) * 0.6);
          const gy = p.y + view.cell * (0.2 + cellHash(x, y, 9) * 0.6);
          ctx.beginPath();
          ctx.arc(gx, gy, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    // The entrance threshold, so a run's start stays findable.
    const entry = toScreen(maze.entrance.x, maze.entrance.y);
    ctx.strokeStyle = 'rgba(255, 217, 138, 0.5)';
    ctx.lineWidth = 2;
    ctx.strokeRect(entry.x + 5, entry.y + 5, view.cell - 10, view.cell - 10);
    void now;
  }

  function drawChalk(level) {
    ctx.strokeStyle = 'rgba(240, 248, 255, 0.85)';
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    for (const key of level.chalk) {
      const x = key % level.maze.cols;
      const y = Math.floor(key / level.maze.cols);
      const p = toScreen(x + 0.5, y + 0.5);
      const arm = view.cell * 0.2;
      ctx.beginPath();
      ctx.moveTo(p.x - arm, p.y - arm);
      ctx.lineTo(p.x + arm, p.y + arm);
      ctx.moveTo(p.x + arm, p.y - arm);
      ctx.lineTo(p.x - arm, p.y + arm);
      ctx.stroke();
    }
  }

  function drawGate(level, now) {
    const { maze, player } = level;
    const p = toScreen(maze.gate.x + 0.5, maze.gate.y + 0.5);
    const dist = Math.hypot(maze.gate.x + 0.5 - player.x, maze.gate.y + 0.5 - player.y);
    const seen = level.explored.has(cellIndex(maze, maze.gate.x, maze.gate.y));
    // A faint beacon column marks the way out through the dark.
    const beacon = ctx.createLinearGradient(p.x, p.y - view.cell * 3.4, p.x, p.y);
    beacon.addColorStop(0, 'rgba(127, 245, 226, 0)');
    beacon.addColorStop(1, `rgba(127, 245, 226, ${seen ? 0.34 : 0.16})`);
    ctx.fillStyle = beacon;
    ctx.fillRect(p.x - view.cell * 0.16, p.y - view.cell * 3.4, view.cell * 0.32, view.cell * 3.4);
    if (!seen && dist > 6) return;

    const w = view.cell * 0.86;
    const h = view.cell * 1.04;
    const glow = ctx.createRadialGradient(p.x, p.y, 2, p.x, p.y, view.cell * 1.5);
    glow.addColorStop(0, 'rgba(127, 245, 226, 0.5)');
    glow.addColorStop(1, 'rgba(127, 245, 226, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(p.x - view.cell * 1.5, p.y - view.cell * 1.5, view.cell * 3, view.cell * 3);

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
    ctx.strokeStyle = GOLD;
    ctx.lineWidth = 3;
    roundedRect(ctx, p.x - w / 2, p.y - h / 2, w, h, w * 0.42);
    ctx.stroke();
    for (let i = 0; i < 7; i += 1) {
      const rise = ((now * 0.35 + i / 7) % 1);
      ctx.fillStyle = `rgba(234, 255, 251, ${0.75 * (1 - rise)})`;
      ctx.beginPath();
      ctx.arc(p.x + Math.sin(now * 2 + i * 2.4) * w * 0.26, p.y + h * 0.34 - rise * h * 0.8, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = INK;
    ctx.font = `700 ${Math.max(11, view.cell * 0.2)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('GATE', p.x, p.y - h / 2 - 9);
  }

  function drawPickups(level, now) {
    for (const shard of level.shards) {
      if (shard.taken) continue;
      const cellX = Math.floor(shard.x);
      const cellY = Math.floor(shard.y);
      if (!level.explored.has(cellIndex(level.maze, cellX, cellY))) continue;
      const p = toScreen(shard.x, shard.y + Math.sin(now * 2.6 + shard.phase) * 0.07);
      const r = view.cell * 0.17;
      const glow = ctx.createRadialGradient(p.x, p.y, 1, p.x, p.y, r * 3.2);
      glow.addColorStop(0, 'rgba(255, 184, 77, 0.55)');
      glow.addColorStop(1, 'rgba(255, 184, 77, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(p.x - r * 3.2, p.y - r * 3.2, r * 6.4, r * 6.4);
      ctx.fillStyle = '#ffb84d';
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - r);
      ctx.lineTo(p.x + r * 0.68, p.y);
      ctx.lineTo(p.x, p.y + r);
      ctx.lineTo(p.x - r * 0.68, p.y);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ffe9b0';
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - r * 0.55);
      ctx.lineTo(p.x + r * 0.34, p.y);
      ctx.lineTo(p.x, p.y + r * 0.55);
      ctx.lineTo(p.x - r * 0.34, p.y);
      ctx.closePath();
      ctx.fill();
    }
    if (level.key && !level.key.taken) {
      const cellX = Math.floor(level.key.x);
      const cellY = Math.floor(level.key.y);
      if (level.explored.has(cellIndex(level.maze, cellX, cellY))) {
        const p = toScreen(level.key.x, level.key.y + Math.sin(now * 2.2) * 0.06);
        const s = view.cell * 0.3;
        ctx.strokeStyle = '#ffe27a';
        ctx.lineWidth = Math.max(3, view.cell * 0.07);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(p.x - s * 0.45, p.y, s * 0.42, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(p.x - s * 0.05, p.y);
        ctx.lineTo(p.x + s * 0.95, p.y);
        ctx.moveTo(p.x + s * 0.62, p.y);
        ctx.lineTo(p.x + s * 0.62, p.y + s * 0.42);
        ctx.moveTo(p.x + s * 0.95, p.y);
        ctx.lineTo(p.x + s * 0.95, p.y + s * 0.55);
        ctx.stroke();
        ctx.fillStyle = '#ffe27a';
        ctx.font = `700 ${Math.max(11, view.cell * 0.2)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText('KEY', p.x, p.y - s - 8);
      }
    }
  }

  function drawWalls(level) {
    for (const box of level.walls) {
      const p = toScreen(box.x, box.y);
      const w = box.w * view.cell;
      const h = box.h * view.cell;
      if (p.x + w < -60 || p.y + h < -60 || p.x > view.width + 60 || p.y > view.height + 60) continue;
      if (box.door) {
        drawBarredDoor(p, w, h);
        continue;
      }
      const gradient = ctx.createLinearGradient(p.x, p.y, p.x, p.y + h);
      gradient.addColorStop(0, '#417d84');
      gradient.addColorStop(0.45, '#2e5a63');
      gradient.addColorStop(1, '#1c3d46');
      ctx.fillStyle = gradient;
      roundedRect(ctx, p.x, p.y, w, h, Math.min(7, h / 2, w / 2));
      ctx.fill();
      ctx.fillStyle = 'rgba(190, 240, 226, 0.35)';
      if (w > h) ctx.fillRect(p.x + 2, p.y + 1.5, w - 4, 2.4);
      else ctx.fillRect(p.x + 1.5, p.y + 2, 2.4, h - 4);
      // Moss flecks, seeded by position so they never swim.
      const flecks = Math.floor(Math.max(w, h) / 26);
      ctx.fillStyle = 'rgba(96, 186, 130, 0.5)';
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
      if (p.x < -80 || p.y < -80 || p.x > view.width + 80 || p.y > view.height + 80) continue;
      const flap = Math.sin(moth.phase) * 0.55;
      const wing = view.cell * 0.34;
      ctx.fillStyle = 'rgba(223, 230, 255, 0.75)';
      for (const side of [-1, 1]) {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(side * (0.5 + flap * 0.4));
        ctx.beginPath();
        ctx.ellipse(side * wing * 0.62, -wing * 0.18, wing * 0.66, wing * 0.34, side * -0.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.fillStyle = '#eef1ff';
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, view.cell * 0.11, view.cell * 0.2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#2b3350';
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(p.x + side * view.cell * 0.055, p.y - view.cell * 0.1, 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  function drawPlayer(level, now) {
    const { player } = level;
    const p = toScreen(player.x, player.y);
    const bob = Math.sin(player.stride * 9) * view.cell * 0.03;
    const blink = player.invulnerable > 0 && Math.floor(now * 14) % 2 === 0;
    ctx.save();
    if (blink) ctx.globalAlpha = 0.45;
    // Shadow and cloak.
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.beginPath();
    ctx.ellipse(p.x, p.y + view.cell * 0.3, view.cell * 0.3, view.cell * 0.12, 0, 0, Math.PI * 2);
    ctx.fill();
    const cloak = ctx.createLinearGradient(p.x, p.y - view.cell * 0.42, p.x, p.y + view.cell * 0.36);
    cloak.addColorStop(0, '#f0b84e');
    cloak.addColorStop(1, '#b96f24');
    ctx.fillStyle = cloak;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - view.cell * 0.44 + bob);
    ctx.quadraticCurveTo(p.x + view.cell * 0.34, p.y - view.cell * 0.1, p.x + view.cell * 0.27, p.y + view.cell * 0.34);
    ctx.quadraticCurveTo(p.x, p.y + view.cell * 0.44, p.x - view.cell * 0.27, p.y + view.cell * 0.34);
    ctx.quadraticCurveTo(p.x - view.cell * 0.34, p.y - view.cell * 0.1, p.x, p.y - view.cell * 0.44 + bob);
    ctx.fill();
    // Hood and face, turned a little toward the facing direction.
    const faceX = p.x + Math.cos(player.facing) * view.cell * 0.07;
    const faceY = p.y - view.cell * 0.2 + bob + Math.sin(player.facing) * view.cell * 0.04;
    ctx.fillStyle = '#8a5218';
    ctx.beginPath();
    ctx.arc(faceX, faceY, view.cell * 0.21, 0, Math.PI * 2);
    ctx.fill();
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
    // The lantern, swinging from one hand.
    const swing = Math.sin(player.stride * 9) * 0.16;
    const lanternX = p.x + Math.cos(player.facing + 0.7 + swing) * view.cell * 0.42;
    const lanternY = p.y + Math.sin(player.facing + 0.7 + swing) * view.cell * 0.3 + view.cell * 0.08;
    ctx.strokeStyle = '#5c4a12';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(p.x + view.cell * 0.16, p.y + view.cell * 0.02);
    ctx.lineTo(lanternX, lanternY - view.cell * 0.14);
    ctx.stroke();
    const flame = 0.85 + Math.sin(now * 11) * 0.15;
    const glow = ctx.createRadialGradient(lanternX, lanternY, 1, lanternX, lanternY, view.cell * 0.85 * flame);
    glow.addColorStop(0, 'rgba(255, 233, 168, 0.85)');
    glow.addColorStop(1, 'rgba(255, 184, 77, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(lanternX - view.cell, lanternY - view.cell, view.cell * 2, view.cell * 2);
    ctx.fillStyle = '#3a2c14';
    roundedRect(ctx, lanternX - view.cell * 0.11, lanternY - view.cell * 0.16, view.cell * 0.22, view.cell * 0.3, 4);
    ctx.fill();
    ctx.fillStyle = '#ffe9a8';
    roundedRect(ctx, lanternX - view.cell * 0.07, lanternY - view.cell * 0.11, view.cell * 0.14, view.cell * 0.2, 3);
    ctx.fill();
    ctx.restore();
  }

  function drawDarkness(level, now) {
    const { player } = level;
    const p = toScreen(player.x, player.y);
    const lightCells = 2.5 + (level.oil / OIL_MAX) * 2.6 + level.pulse * 2.4;
    const radius = lightCells * view.cell;
    const flicker = 1 + Math.sin(now * 9.3) * 0.012 + Math.sin(now * 23.7) * 0.008;
    const shade = ctx.createRadialGradient(p.x, p.y, radius * 0.24, p.x, p.y, radius * 1.75 * flicker);
    shade.addColorStop(0, 'rgba(3, 13, 19, 0)');
    shade.addColorStop(0.45, 'rgba(3, 13, 19, 0.22)');
    shade.addColorStop(0.75, 'rgba(2, 10, 16, 0.62)');
    shade.addColorStop(1, 'rgba(1, 7, 12, 0.93)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, view.width, view.height);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const warm = ctx.createRadialGradient(p.x, p.y, 4, p.x, p.y, radius * 0.95);
    warm.addColorStop(0, 'rgba(255, 190, 90, 0.20)');
    warm.addColorStop(1, 'rgba(255, 190, 90, 0)');
    ctx.fillStyle = warm;
    ctx.fillRect(p.x - radius, p.y - radius, radius * 2, radius * 2);
    ctx.restore();
    if (level.pulse > 0) {
      ctx.strokeStyle = `rgba(255, 217, 138, ${level.pulse * 0.55})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(p.x, p.y, (1 - level.pulse) * view.cell * 6.5 + view.cell, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  function drawParticles(level) {
    for (const particle of level.particles) {
      const p = toScreen(particle.x, particle.y);
      ctx.globalAlpha = Math.max(0, 1 - particle.age / particle.life);
      ctx.fillStyle = particle.colour;
      ctx.beginPath();
      ctx.arc(p.x, p.y, particle.size * view.cell, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawFireflies(now) {
    ctx.fillStyle = 'rgba(190, 255, 205, 0.55)';
    for (let i = 0; i < 26; i += 1) {
      const seedX = cellHash(i, 31, 41);
      const seedY = cellHash(i, 47, 42);
      const x = ((seedX + now * 0.008 * (0.5 + seedY)) % 1) * view.width;
      const y = (seedY + Math.sin(now * 0.7 + i * 1.7) * 0.012) * view.height;
      const twinkle = 0.35 + 0.65 * Math.abs(Math.sin(now * 1.3 + i * 2.1));
      ctx.globalAlpha = twinkle * 0.6;
      ctx.beginPath();
      ctx.arc(x, y, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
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

  function drawHud(run, level, muted) {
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

    // Oil and stamina bars.
    ctx.fillStyle = DIM;
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.fillText('LANTERN OIL', 34, 176);
    roundedRect(ctx, 34, 182, 196, 12, 6);
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.fill();
    const oilShare = Math.max(0, level.oil / OIL_MAX);
    const oilGradient = ctx.createLinearGradient(34, 0, 230, 0);
    oilGradient.addColorStop(0, oilShare < 0.25 ? '#ff7a5c' : '#ffb84d');
    oilGradient.addColorStop(1, '#ffe9a8');
    roundedRect(ctx, 34, 182, Math.max(10, 196 * oilShare), 12, 6);
    ctx.fillStyle = oilGradient;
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

  function drawMinimap(level) {
    const { maze } = level;
    const scale = Math.min(252 / maze.cols, 176 / maze.rows);
    const w = maze.cols * scale;
    const h = maze.rows * scale;
    const x = view.width - w - 34;
    const y = 16;
    panel(ctx, x - 12, y - 8, w + 24, h + 44);
    ctx.fillStyle = DIM;
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('MAP — fills as you explore', x, y + 8);
    const top = y + 16;
    for (let cy = 0; cy < maze.rows; cy += 1) {
      for (let cx = 0; cx < maze.cols; cx += 1) {
        if (!level.explored.has(cellIndex(maze, cx, cy))) continue;
        ctx.fillStyle = '#1d4a55';
        ctx.fillRect(x + cx * scale, top + cy * scale, scale, scale);
      }
    }
    ctx.strokeStyle = 'rgba(190, 240, 226, 0.75)';
    ctx.lineWidth = Math.max(1, scale * 0.16);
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
    ctx.fillStyle = 'rgba(240, 248, 255, 0.9)';
    for (const key of level.chalk) {
      const cx = key % maze.cols;
      const cy = Math.floor(key / maze.cols);
      ctx.fillRect(x + (cx + 0.32) * scale, top + (cy + 0.32) * scale, scale * 0.36, scale * 0.36);
    }
    if (level.key && !level.key.taken && level.explored.has(cellIndex(maze, Math.floor(level.key.x), Math.floor(level.key.y)))) {
      ctx.fillStyle = '#ffe27a';
      ctx.beginPath();
      ctx.arc(x + level.key.x * scale, top + level.key.y * scale, Math.max(3, scale * 0.34), 0, Math.PI * 2);
      ctx.fill();
    }
    if (level.explored.has(cellIndex(maze, maze.gate.x, maze.gate.y))) {
      ctx.fillStyle = GATE;
      ctx.beginPath();
      ctx.arc(x + (maze.gate.x + 0.5) * scale, top + (maze.gate.y + 0.5) * scale, Math.max(3.6, scale * 0.42), 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = GOLD;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    ctx.fillStyle = '#ffe9a8';
    ctx.beginPath();
    ctx.arc(x + level.player.x * scale, top + level.player.y * scale, Math.max(3.2, scale * 0.36), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#b96f24';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  function drawBanner(level) {
    if (level.banner <= 0) return;
    const alpha = Math.min(1, level.banner / 0.7, (2.6 - level.banner) / 0.35 + 0.2);
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.textAlign = 'center';
    ctx.fillStyle = GOLD;
    ctx.font = '700 40px Georgia, serif';
    ctx.fillText(level.spec.name, view.width / 2, view.height * 0.24);
    ctx.fillStyle = INK;
    ctx.font = '500 16px system-ui, sans-serif';
    const hint = level.maze.door
      ? 'Find the key, unbar the door, reach the gate before the oil dies.'
      : 'Gather ember shards to keep the lantern alive. Reach the gate.';
    ctx.fillText(hint, view.width / 2, view.height * 0.24 + 30);
    ctx.restore();
  }

  function button(id, label, cx, cy, w = 260) {
    const rect = { id, x: cx - w / 2, y: cy - 25, w, h: 50 };
    view.buttons.push(rect);
    roundedRect(ctx, rect.x, rect.y, rect.w, rect.h, 12);
    ctx.fillStyle = 'rgba(255, 184, 77, 0.92)';
    ctx.fill();
    ctx.fillStyle = '#2a1a08';
    ctx.font = '700 18px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(label, cx, cy + 6);
    return rect;
  }

  function drawTitle(run, level, now) {
    ctx.fillStyle = 'rgba(2, 12, 18, 0.55)';
    ctx.fillRect(0, 0, view.width, view.height);
    const cx = view.width / 2;
    ctx.textAlign = 'center';
    ctx.fillStyle = GOLD;
    ctx.font = '700 76px Georgia, serif';
    ctx.fillText('EMBERLINE', cx, view.height * 0.3);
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
    void level;
    void now;
  }

  function drawEndPanel(run, level) {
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

    drawFloor(level, now);
    drawChalk(level);
    drawGate(level, now);
    drawPickups(level, now);
    drawWalls(level);
    drawMoths(level, now);
    drawPlayer(level, now);
    drawParticles(level);
    drawDarkness(level, now);
    drawFireflies(now);

    if (screen === 'title') {
      drawTitle(run, level, now);
    } else {
      drawHud(run, level, muted);
      drawMinimap(level);
      drawBanner(level);
      if (screen === 'paused') drawPaused();
      if (level.over) drawEndPanel(run, level);
    }
    return view.buttons;
  }

  return { draw, toWorld, view };
}
