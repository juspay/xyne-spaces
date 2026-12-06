// The call's own whiteboard (apps/dashboard/src/components/Call/CallWhiteboard). It only has a
// freehand pen, so diagrams are line strokes and text is traced by ./hershey.js. Strokes go out as
// the whiteboard's own LiveKit data messages (../../livekit/whiteboard.js), the same ones a
// person's pen sends, so everyone's board shows them.
import { inCall } from '../../livekit/call.js';
import { board, sendWhiteboard } from '../../livekit/whiteboard.js';
import { CFG } from '../../config.js';
import { sleep } from '../../util.js';
import { labelStrokes } from './hershey.js';
import { edgePoints, layoutDiagram } from './layout.js';

// Points are fractions (0..1) of each viewer's board, so drawings are laid out on the board's
// usual 16:9 shape (callWhiteboardStore's default 1600 x 900 viewport).
const SURFACE_W = 1600, SURFACE_H = 900;
const PEN = { color: '#111827', width: 2 };   // the board's default colour; a thin pen keeps traced letters legible
const STROKE_GAP_MS = 15;                     // a short pause per stroke, so the drawing appears instead of flashing in

export const callWhiteboardOpen = async () => inCall() && board.isOpen;

export async function openCallWhiteboard() {
  if (!inCall()) throw new Error('I am not in a call, so there is no call whiteboard');
  if (board.isOpen) return 'The call whiteboard is open.';
  await sendWhiteboard({ type: 'WHITEBOARD_VISIBILITY', isOpen: true });
  board.isOpen = true;
  await sleep(800);   // let everyone's board open before the strokes arrive
  return 'Opened the call whiteboard for everyone in the call.';
}

// ---- strokes, in diagram units

function shapeStroke(shape, x, y, w, h) {
  if (shape === 'ellipse') return [Array.from({ length: 33 }, (_, i) => { const t = (i / 32) * 2 * Math.PI; return [x + w / 2 + (w / 2) * Math.cos(t), y + h / 2 + (h / 2) * Math.sin(t)]; })];
  if (shape === 'diamond') return [[[x + w / 2, y], [x + w, y + h / 2], [x + w / 2, y + h], [x, y + h / 2], [x + w / 2, y]]];
  return [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]];
}

function arrowStrokes(a, b) {
  const [[ax, ay], [bx, by]] = edgePoints(a, b, 7);
  const angle = Math.atan2(by - ay, bx - ax), head = 16;
  const wing = (s) => [bx - head * Math.cos(angle + s), by - head * Math.sin(angle + s)];
  return { strokes: [[[ax, ay], [bx, by]], [wing(0.45), [bx, by], wing(-0.45)]], mid: [(ax + bx) / 2, (ay + by) / 2] };
}

function boundsOf(polylines, pad = 20) {
  const xs = polylines.flat().map((p) => p[0]), ys = polylines.flat().map((p) => p[1]);
  return { minX: Math.min(...xs) - pad, minY: Math.min(...ys) - pad, maxX: Math.max(...xs) + pad, maxY: Math.max(...ys) + pad };
}

// Sends polylines (diagram units) scaled to fit the board, one finished stroke per polyline.
// A WHITEBOARD_STROKE_END carrying the whole stroke is enough for receivers to add it.
async function paint(polylines, bounds) {
  const margin = 0.07, { minX, minY, maxX, maxY } = bounds;
  const k = Math.min((SURFACE_W * (1 - 2 * margin)) / (maxX - minX || 1), (SURFACE_H * (1 - 2 * margin)) / (maxY - minY || 1), 2);
  const ox = (SURFACE_W - (maxX - minX) * k) / 2 - minX * k, oy = (SURFACE_H - (maxY - minY) * k) / 2 - minY * k;
  const fraction = (v) => Math.round(Math.min(1, Math.max(0, v)) * 10000) / 10000;
  const pageId = board.activePageId;
  let n = 0;
  for (const line of polylines) {
    const stroke = {
      id: `${CFG.identity}-${Date.now()}-${n++}`, pageId, participantIdentity: CFG.identity,
      points: line.map(([x, y]) => ({ x: fraction((ox + x * k) / SURFACE_W), y: fraction((oy + y * k) / SURFACE_H) })),
      color: PEN.color, width: PEN.width, tool: 'pen', isComplete: true,
    };
    await sendWhiteboard({ type: 'WHITEBOARD_STROKE_END', pageId, strokeId: stroke.id, stroke });
    await sleep(STROKE_GAP_MS);
  }
}

// ---- tools

export async function drawDiagramCall(spec) {
  await openCallWhiteboard();
  const { boxes, byId, edges } = layoutDiagram(spec);
  const lines = [];
  for (const b of boxes) {
    lines.push(...shapeStroke(b.shape, b.x, b.y, b.width, b.height));
    const rect = b.shape === 'rectangle';
    lines.push(...labelStrokes(b.label, b.x + b.width / 2, b.y + b.height / 2, b.width * (rect ? 0.86 : 0.66), b.height * (rect ? 0.8 : 0.6)));
  }
  for (const e of edges) {
    const { strokes, mid } = arrowStrokes(byId[e.from], byId[e.to]);
    lines.push(...strokes);
    const vertical = Math.abs(byId[e.to].y - byId[e.from].y) > Math.abs(byId[e.to].x - byId[e.from].x);
    if (e.label) lines.push(...labelStrokes(e.label, mid[0] + (vertical ? 55 : 0), mid[1] - (vertical ? 0 : 16), 100, 24, 14));
  }
  await paint(lines, boundsOf(lines));
  return `Drew a diagram with ${boxes.length} boxes and ${edges.length} arrows on the call whiteboard.`;
}

let notes = 0;
export async function addNoteCall(text) {
  await openCallWhiteboard();
  // Notes fill a 3 x 3 grid in a fixed 1000 x 640 frame, so each one keeps its size.
  const k = notes++ % 9, x = 40 + (k % 3) * 320, y = 30 + Math.floor(k / 3) * 200;
  await paint([...shapeStroke('rectangle', x, y, 280, 150), ...labelStrokes(text, x + 140, y + 75, 250, 125)], { minX: 0, minY: 0, maxX: 1000, maxY: 640 });
  return `Added a note saying "${text}" on the call whiteboard.`;
}

export async function clearCallWhiteboard() {
  await openCallWhiteboard();
  await sendWhiteboard({ type: 'WHITEBOARD_CLEAR', pageId: board.activePageId });
  notes = 0;
  return 'Cleared the call whiteboard.';
}
