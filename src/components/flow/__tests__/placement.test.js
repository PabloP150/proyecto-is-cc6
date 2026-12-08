import { CARD, findFreePosition, visibleGrid } from '../placement';

const card = (x, y, measured) => ({ position: { x, y }, ...(measured ? { measured } : {}) });

const overlap = (a, b) => (
  a.x < b.x + CARD.width && a.x + CARD.width > b.x && a.y < b.y + CARD.height && a.y + CARD.height > b.y
);

describe('findFreePosition', () => {
  it('an empty canvas starts at the origin', () => {
    expect(findFreePosition([])).toEqual({ x: 10, y: 10 });
  });

  it('a second milestone no longer lands on top of the first one', () => {
    const first = findFreePosition([]);
    const second = findFreePosition([card(first.x, first.y)]);
    expect(second).not.toEqual(first);
    expect(overlap(first, second)).toBe(false);
  });

  it('fills the row, then the next one, never overlapping', () => {
    const placed = [];
    for (let i = 0; i < 9; i += 1) placed.push(card(...Object.values(findFreePosition(placed))));
    const spots = placed.map((node) => node.position);
    spots.forEach((a, i) => spots.slice(i + 1).forEach((b) => expect(overlap(a, b)).toBe(false)));
    expect(spots.slice(0, 4).map((p) => p.y)).toEqual([10, 10, 10, 10]);
    expect(spots[4].y).toBeGreaterThan(10);
  });

  it('respects the measured size of a tall card', () => {
    const tall = card(10, 10, { width: 176, height: 600 });
    const spot = findFreePosition([tall], { columns: 1 });
    expect(spot.y).toBeGreaterThanOrEqual(10 + 600);
  });

  it('uses a gap left between cards', () => {
    const nodes = [card(10, 10), card(510, 10)];
    expect(findFreePosition(nodes)).toEqual({ x: 260, y: 10 });
  });
});

describe('visibleGrid', () => {
  it('without a viewport the grid starts at (10, 10)', () => {
    expect(visibleGrid(undefined, 0)).toEqual({ origin: { x: 10, y: 10 }, columns: 4 });
  });

  it('starts at the top-left of what the canvas shows and fits its width', () => {
    // Panned 300px right and 100px down, at 50 % zoom, on a 1000px-wide canvas.
    const grid = visibleGrid({ x: 300, y: 100, zoom: 0.5 }, 1000);
    expect(grid.origin).toEqual({ x: -560, y: -160 });
    expect(grid.columns).toBe(7);
  });
});
