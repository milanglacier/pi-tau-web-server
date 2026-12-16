/**
 * Where a reader is in a conversation, in a form that survives building the
 * conversation again. Pixel positions do not: items change height as they
 * render. The history entry at the top of the view stays the same.
 */
export type ReadingPosition = {
  /** The history the entry index belongs to. */
  epoch: number;
  /** The nearest history entry at or above the top of the view. */
  entry: number;
  /** Which of that entry's elements, counted from its first. */
  part: number;
  /** How far below the top of that element the view starts, in pixels. */
  offset: number;
};

const STORAGE_KEY = 'tau-reading-positions';

// Item heights settle over a few frames after a scroll. The view is held on
// the position until it has stayed there this many frames.
const SETTLED_FRAMES = 3;
// A position inside a streaming reply cannot be reached until the reply's
// text arrives again. The hold waits this long for it.
const HOLD_MS = 2000;

/**
 * The position of the top of the view. For a conversation started in an empty
 * tab, where no snapshot entry exists yet, this anchors to the first message
 * as entry 0. Returns null when the conversation has no messages.
 */
export function readPosition(container: HTMLElement, epoch: number): ReadingPosition | null {
  const top = container.getBoundingClientRect().top;
  const children = container.children;
  // Find the first child that reaches below the top of the view.
  let low = 0;
  let high = children.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (children[middle].getBoundingClientRect().bottom > top) high = middle;
    else low = middle + 1;
  }
  let element = children[Math.min(low, children.length - 1)] as HTMLElement | undefined;
  while (element && element.dataset.entry === undefined) element = element.previousElementSibling as HTMLElement | undefined;
  if (!element) {
    const first = container.querySelector<HTMLElement>(':scope > .message');
    if (!first || first.dataset.entry !== undefined) return null;
    return { epoch, entry: 0, part: 0, offset: top - first.getBoundingClientRect().top };
  }
  let part = 0;
  let before = element.previousElementSibling as HTMLElement | null;
  while (before && before.dataset.entry === element.dataset.entry) {
    part++;
    before = before.previousElementSibling as HTMLElement | null;
  }
  return { epoch, entry: Number(element.dataset.entry), part, offset: top - element.getBoundingClientRect().top };
}

/** The element a position was read from, in a conversation built again. */
export function findPositionElement(container: HTMLElement, position: ReadingPosition) {
  let element = container.querySelector<HTMLElement>(`:scope > [data-entry="${position.entry}"]`);
  for (let i = 0; i < position.part && element; i++) {
    const next = element.nextElementSibling as HTMLElement | null;
    if (next?.dataset.entry !== element.dataset.entry) break;
    element = next;
  }
  return element;
}

/**
 * Put the view `offset` pixels below the top of `element` and keep it there
 * while item heights settle. Any input from the reader ends the hold at once.
 * Calls `done` when the hold ends, and returns a function that ends it.
 */
export function holdPosition(container: HTMLElement, element: HTMLElement, offset: number, done: () => void) {
  const started = performance.now();
  let settledFrames = 0;
  let frame: number | undefined;
  const inputs = ['wheel', 'touchstart', 'pointerdown'];
  const stop = () => {
    if (frame === undefined) return;
    cancelAnimationFrame(frame);
    frame = undefined;
    for (const input of inputs) container.removeEventListener(input, stop);
    document.removeEventListener('keydown', stop);
    done();
  };
  const apply = () => {
    const distance = element.getBoundingClientRect().top + offset - container.getBoundingClientRect().top;
    settledFrames = Math.abs(distance) < 1 ? settledFrames + 1 : 0;
    if (settledFrames === 0) {
      const behavior = container.style.scrollBehavior;
      container.style.scrollBehavior = 'auto';
      container.scrollTop += distance;
      container.style.scrollBehavior = behavior;
    }
    frame = requestAnimationFrame(() => {
      if (!element.isConnected || settledFrames >= SETTLED_FRAMES || performance.now() - started > HOLD_MS) stop();
      else apply();
    });
  };
  for (const input of inputs) container.addEventListener(input, stop, { passive: true });
  document.addEventListener('keydown', stop);
  apply();
  return stop;
}

function storedPositions(): Record<string, ReadingPosition> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

/** The position saved for a tab, if its reader left it away from the bottom. */
export function loadPosition(sessionId: string): ReadingPosition | null {
  return storedPositions()[sessionId] ?? null;
}

function writePositions(positions: Record<string, ReadingPosition>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(positions));
  } catch {
    // Reading positions are best effort and must not interrupt tab switching.
  }
}

/** Save a tab's position, or forget it when `position` is null. */
export function savePosition(sessionId: string, position: ReadingPosition | null) {
  const positions = storedPositions();
  if (position) positions[sessionId] = position;
  else if (sessionId in positions) delete positions[sessionId];
  else return;
  writePositions(positions);
}

/** Forget the positions of tabs that are no longer open. */
export function keepPositionsOf(sessionIds: string[]) {
  const positions = storedPositions();
  const closed = Object.keys(positions).filter(id => !sessionIds.includes(id));
  if (closed.length === 0) return;
  for (const id of closed) delete positions[id];
  writePositions(positions);
}
