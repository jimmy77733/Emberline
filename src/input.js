// Keyboard and mouse for Emberline. Movement is WASD or the arrow keys,
// Shift dashes, Space spends oil on a light pulse, and the mouse drops or
// lifts chalk marks on the floor (left click marks, right click erases).
// Holding the left button also steers the lantern-bearer toward the pointer,
// so the whole game can be played either way.
export function createInput(canvas) {
  const keys = new Set();
  const pressed = new Set();
  const input = {
    moveX: 0,
    moveY: 0,
    dash: false,
    pulse: false,
    pointer: { x: 0, y: 0, down: false, inside: false },
    clicks: [],
    steering: false,
  };

  window.addEventListener('keydown', (event) => {
    const key = event.key.toLowerCase();
    if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(key)) event.preventDefault();
    if (!event.repeat) pressed.add(key);
    keys.add(key);
  });
  window.addEventListener('keyup', (event) => keys.delete(event.key.toLowerCase()));
  window.addEventListener('blur', () => keys.clear());

  canvas.addEventListener('pointermove', (event) => {
    input.pointer.x = event.clientX;
    input.pointer.y = event.clientY;
    input.pointer.inside = true;
  });
  canvas.addEventListener('pointerdown', (event) => {
    input.pointer.x = event.clientX;
    input.pointer.y = event.clientY;
    input.pointer.down = true;
    input.clicks.push({ x: event.clientX, y: event.clientY, button: event.button, at: performance.now() });
  });
  window.addEventListener('pointerup', () => {
    input.pointer.down = false;
    input.steering = false;
  });
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());

  // Called once per frame by the game loop. `toWorld` converts a screen point
  // to maze coordinates, or returns null when the point is over the HUD.
  input.poll = (toWorld) => {
    let moveX = 0;
    let moveY = 0;
    if (keys.has('a') || keys.has('arrowleft')) moveX -= 1;
    if (keys.has('d') || keys.has('arrowright')) moveX += 1;
    if (keys.has('w') || keys.has('arrowup')) moveY -= 1;
    if (keys.has('s') || keys.has('arrowdown')) moveY += 1;

    if (input.pointer.down && input.steering && toWorld) {
      const target = toWorld(input.pointer.x, input.pointer.y);
      if (target) {
        moveX = target.dx;
        moveY = target.dy;
      }
    }

    input.moveX = moveX;
    input.moveY = moveY;
    input.dash = keys.has('shift');
    input.pulse = pressed.has(' ') || pressed.has('e');
    const tapped = new Set(pressed);
    pressed.clear();
    return tapped;
  };

  input.takeClicks = () => {
    const clicks = input.clicks;
    input.clicks = [];
    return clicks;
  };

  return input;
}
