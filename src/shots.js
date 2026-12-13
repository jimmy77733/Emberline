// Screenshot scenes for Emberline, reached with ?shot=cover|title|deep|clear.
//
// Each scene plays the real rules forward from a fresh run with a simple
// autopilot: it follows the true route (key first where a door bars the way,
// then the gate), dashes down straights, and chalks a few dead ends it
// passes. The frame is therefore a state a player really reaches, and the
// same seed always stages the same scene.
import { cellIndex, edgeKey, flood, routeTo } from './maze.js';
import { createRun, startLevel, updateLevel } from './world.js';

const STEP = 1 / 60;

function fullRoute(level) {
  const { maze } = level;
  if (maze.keyCell && maze.door) {
    const barred = new Set([edgeKey(maze.door.ax, maze.door.ay, maze.door.bx, maze.door.by)]);
    const toKey = routeTo(maze, flood(maze, maze.entrance, barred), maze.keyCell);
    const toGate = routeTo(maze, flood(maze, maze.keyCell), maze.gate);
    return toKey.concat(toGate.slice(1));
  }
  return routeTo(maze, flood(maze, maze.entrance), maze.gate);
}

// Walk the route for `seconds` of game time, or until the level ends.
function walkRoute(run, seconds, chalkEvery = 0) {
  const level = run.level;
  const route = fullRoute(level);
  let waypoint = 1;
  let chalked = 0;
  const steps = Math.floor(seconds / STEP);
  for (let i = 0; i < steps && !level.over; i += 1) {
    const target = route[Math.min(waypoint, route.length - 1)];
    const tx = target.x + 0.5;
    const ty = target.y + 0.5;
    const dx = tx - level.player.x;
    const dy = ty - level.player.y;
    if (Math.hypot(dx, dy) < 0.22 && waypoint < route.length - 1) {
      waypoint += 1;
      if (chalkEvery > 0 && waypoint % chalkEvery === 0) {
        level.chalk.add(cellIndex(level.maze, target.x, target.y));
        chalked += 1;
      }
      continue;
    }
    const straight = route[Math.min(waypoint + 2, route.length - 1)];
    const dash = straight && (straight.x === target.x || straight.y === target.y) && level.player.stamina > 0.45;
    updateLevel(run, STEP, { moveX: dx, moveY: dy, dash, pulse: false });
    level.events.length = 0;
  }
  return { waypoint, routeLength: route.length, chalked };
}

// Stage one named scene and return { screen, run } ready to draw once.
export function stageShot(name, seed) {
  const run = createRun(seed);
  if (name === 'title') {
    startLevel(run, 0);
    walkRoute(run, 7);
    run.level.banner = 0;
    return { screen: 'title', run };
  }
  if (name === 'deep') {
    startLevel(run, 3);
    walkRoute(run, 34, 6);
    run.level.banner = 0;
    return { screen: 'play', run };
  }
  if (name === 'clear') {
    startLevel(run, 0);
    walkRoute(run, 240);
    run.level.banner = 0;
    return { screen: 'play', run };
  }
  // cover: the third maze, mid-run with the gate in sight, moths about and
  // the map still filling in.
  startLevel(run, 2);
  walkRoute(run, 15, 7);
  run.level.banner = 0;
  return { screen: 'play', run };
}
