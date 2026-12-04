// Diagram layout shared by both whiteboards. Coordinates are abstract units; each board scales them.
export const NODE_W = 190, NODE_H = 76;
const WRAP = 4;   // left-to-right flows longer than this snake back and forth in rows

// Places each node in a column by its distance from the start, orders each column so arrows cross
// less, and wraps long flows into rows so a 7-step pipeline isn't one thin line.
export function layoutDiagram({ nodes = [], edges = [], direction = 'right' }) {
  const down = direction === 'down';
  const level = Object.fromEntries(nodes.map((n) => [n.id, 0]));
  for (let pass = 0; pass < nodes.length; pass++)
    for (const e of edges) if (e.from in level && e.to in level && level[e.to] < level[e.from] + 1 && level[e.from] + 1 < nodes.length) level[e.to] = level[e.from] + 1;

  // Within a column, order boxes by where the boxes pointing at them sit.
  const slot = {}, ordered = [];
  for (let l = 0; l < nodes.length; l++) {
    const column = nodes.filter((n) => level[n.id] === l);
    const parentPos = (n) => { const ps = edges.filter((e) => e.to === n.id && e.from in slot).map((e) => slot[e.from]); return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : Infinity; };
    column.sort((a, b) => parentPos(a) - parentPos(b)).forEach((n, i) => { slot[n.id] = i; ordered.push(n); });
  }

  const levels = Math.max(...nodes.map((n) => level[n.id])) + 1;
  const band = Math.max(...Object.values(slot)) + 1;   // rows a column can need
  const boxes = ordered.map((n) => {
    const l = level[n.id], i = slot[n.id];
    let x, y;
    if (down) [x, y] = [i * (NODE_W + 80), l * (NODE_H + 90)];
    else if (levels <= WRAP) [x, y] = [l * (NODE_W + 110), i * (NODE_H + 60)];
    else {
      const row = Math.floor(l / WRAP), col = row % 2 ? WRAP - 1 - (l % WRAP) : l % WRAP;
      [x, y] = [col * (NODE_W + 110), row * (band * (NODE_H + 60) + 70) + i * (NODE_H + 60)];
    }
    return { id: n.id, label: String(n.label || n.id), shape: ['ellipse', 'diamond'].includes(n.shape) ? n.shape : 'rectangle',
      color: n.color, x, y, width: NODE_W, height: NODE_H };
  });
  const byId = Object.fromEntries(boxes.map((b) => [b.id, b]));
  return { boxes, byId, edges: edges.filter((e) => byId[e.from] && byId[e.to]) };
}

// Where an arrow from box a to box b leaves a and enters b: along the line between their centres,
// clipped to each box's edge plus a small gap, so arrows work in any direction.
export function edgePoints(a, b, gap = 4) {
  const [acx, acy, bcx, bcy] = [a.x + a.width / 2, a.y + a.height / 2, b.x + b.width / 2, b.y + b.height / 2];
  const dx = bcx - acx, dy = bcy - acy, len = Math.hypot(dx, dy);
  const exit = (box) => Math.min(Math.abs(box.width / 2 / (dx || 1e-9)), Math.abs(box.height / 2 / (dy || 1e-9))) + gap / len;
  const ta = exit(a), tb = exit(b);
  return [[acx + dx * ta, acy + dy * ta], [bcx - dx * tb, bcy - dy * tb]];
}
