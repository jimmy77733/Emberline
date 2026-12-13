// Emberline: five night mazes, one lantern, and oil that only lasts if you
// keep gathering embers. This module owns the screens and the frame loop;
// the rules live in world.js, the mazes in maze.js, the drawing in
// render.js, the controls in input.js and the sound in audio.js.
import { createAudio } from './audio.js';
import { createInput } from './input.js';
import { cellIndex } from './maze.js';
import { createRenderer } from './render.js';
import { stageShot } from './shots.js';
import { LEVELS, createRun, formatTime, startLevel, updateLevel } from './world.js';

const canvas = document.getElementById('stage');
const status = document.getElementById('status');
const renderer = createRenderer(canvas);
const input = createInput(canvas);
const audio = createAudio();
const params = new URLSearchParams(window.location.search);
const seed = Number(params.get('seed')) || Math.floor(Math.random() * 900000) + 100000;

let screen = 'title';
let run = createRun(seed);
startLevel(run, 0);
let buttons = [];
let lastStatus = '';

function announce(text) {
  if (text !== lastStatus) {
    lastStatus = text;
    status.textContent = text;
  }
}

function beginRun() {
  run = createRun(seed);
  startLevel(run, 0);
  screen = 'play';
  audio.unlock();
  audio.play('click');
}

function advance() {
  const level = run.level;
  if (!level.over) return;
  if (level.over.kind === 'cleared') {
    startLevel(run, run.levelIndex + 1);
    screen = 'play';
  } else if (level.over.kind === 'dark') {
    const score = run.score;
    startLevel(run, run.levelIndex);
    run.score = score;
    screen = 'play';
  } else {
    beginRun();
    return;
  }
  audio.unlock();
  audio.play('click');
}

function handleClick(click) {
  audio.unlock();
  for (const rect of buttons) {
    if (click.x >= rect.x && click.x <= rect.x + rect.w && click.y >= rect.y && click.y <= rect.y + rect.h) {
      if (rect.id === 'start') beginRun();
      else advance();
      return;
    }
  }
  if (screen !== 'play' || run.level.over) return;
  const world = renderer.toWorld(click.x, click.y, run.level);
  if (!world) return;
  const cellX = Math.floor(world.x);
  const cellY = Math.floor(world.y);
  const { maze } = run.level;
  if (cellX >= 0 && cellY >= 0 && cellX < maze.cols && cellY < maze.rows) {
    const key = cellIndex(maze, cellX, cellY);
    if (click.button === 2) run.level.chalk.delete(key);
    else if (run.level.chalk.has(key)) run.level.chalk.delete(key);
    else run.level.chalk.add(key);
    audio.play('chalk');
  }
  if (click.button === 0) input.steering = true;
}

function handleKeys(tapped) {
  if (tapped.has('m')) audio.toggleMute();
  if (screen === 'title' && (tapped.has('enter') || tapped.has(' '))) beginRun();
  else if (run.level.over && tapped.has('enter')) advance();
  else if (tapped.has('p') || tapped.has('escape')) {
    if (screen === 'play' && !run.level.over) screen = 'paused';
    else if (screen === 'paused') screen = 'play';
  } else if (tapped.has('r') && screen !== 'title') {
    const score = run.score;
    startLevel(run, run.levelIndex);
    run.score = score;
    screen = 'play';
  }
}

function drainEvents() {
  for (const event of run.level.events) audio.play(event);
  run.level.events.length = 0;
}

const shot = params.get('shot');
if (shot) {
  const staged = stageShot(shot, seed);
  screen = staged.screen;
  run = staged.run;
  // A few frames at rising clock times so time-based art (stamp, trails,
  // flicker) settles into the state a player would actually see.
  for (const now of [12.5, 12.85, 13.2]) {
    buttons = renderer.draw({ screen, run, level: run.level, now, muted: false });
  }
  document.title = `Emberline shot ${shot}`;
} else {
  let previous = performance.now();
  const frame = (nowMs) => {
    const dt = Math.min(0.05, (nowMs - previous) / 1000);
    previous = nowMs;
    const tapped = input.poll((x, y) => renderer.toWorld(x, y, run.level));
    handleKeys(tapped);
    for (const click of input.takeClicks()) handleClick(click);
    if (screen === 'play' && !run.level.over) {
      updateLevel(run, dt, input);
      drainEvents();
      const level = run.level;
      announce(
        `Maze ${run.levelIndex + 1} of ${LEVELS.length}, ${level.spec.name}. `
        + `Time ${formatTime(level.time)}, steps ${level.steps}, shards ${level.shardsTaken} of ${level.shards.length}, `
        + `oil ${Math.max(0, Math.round(level.oil))}.`,
      );
    }
    buttons = renderer.draw({ screen, run, level: run.level, now: nowMs / 1000, muted: audio.muted });
    window.requestAnimationFrame(frame);
  };
  window.requestAnimationFrame(frame);
}
