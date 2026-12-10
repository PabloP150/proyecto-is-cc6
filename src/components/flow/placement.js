// Where a new milestone goes: the first free cell of a grid that starts at the top-left of what the
// canvas shows, so it neither lands on top of another card nor off screen.

// A card (CustomNode) is 11em (~176px) wide and ~170px tall without a description. React Flow
// measures the real size once a card is drawn; these are for the new card and unmeasured ones.
export const CARD = { width: 180, height: 180 };
const GAP = 30;
// Same horizontal step as the AI plan's rows (ProjectService NODE_SPACING_X).
const STEP = { x: 250, y: CARD.height + GAP + 10 };
const DEFAULT_COLUMNS = 4;
const MARGIN = 20;

const boxOf = (node) => ({
  x: node.position?.x ?? 0,
  y: node.position?.y ?? 0,
  width: node.measured?.width ?? node.width ?? CARD.width,
  height: node.measured?.height ?? node.height ?? CARD.height,
});

const overlaps = (x, y, box) => (
  x < box.x + box.width + GAP && x + CARD.width + GAP > box.x
  && y < box.y + box.height + GAP && y + CARD.height + GAP > box.y
);

// findFreePosition(nodes, {origin, columns}) → {x, y}: row by row from `origin`, `columns` cells
// per row; it always ends, because a row below every card is free.
export const findFreePosition = (nodes = [], { origin = { x: 10, y: 10 }, columns = DEFAULT_COLUMNS } = {}) => {
  const boxes = nodes.map(boxOf);
  const lowest = boxes.reduce((max, box) => Math.max(max, box.y + box.height), origin.y);
  const rows = Math.ceil((lowest - origin.y) / STEP.y) + 1;
  const cols = Math.max(1, Math.floor(columns));
  for (let row = 0; row <= rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const x = Math.round(origin.x + col * STEP.x);
      const y = Math.round(origin.y + row * STEP.y);
      if (!boxes.some((box) => overlaps(x, y, box))) return { x, y };
    }
  }
  return { x: Math.round(origin.x), y: Math.round(lowest + GAP) };
};

// The visible part of the canvas in flow coordinates: its top-left corner (plus a margin) and how
// many grid columns fit across it. Without a viewport yet, the grid starts at (10, 10).
export const visibleGrid = (viewport, canvasWidth) => {
  if (!viewport || !viewport.zoom) return { origin: { x: 10, y: 10 }, columns: DEFAULT_COLUMNS };
  const { x, y, zoom } = viewport;
  const width = canvasWidth > 0 ? canvasWidth / zoom - 2 * MARGIN / zoom : 0;
  return {
    origin: { x: (MARGIN - x) / zoom, y: (MARGIN - y) / zoom },
    columns: width > 0 ? Math.max(1, Math.floor((width - CARD.width) / STEP.x) + 1) : DEFAULT_COLUMNS,
  };
};
