// The call's own whiteboard (apps/dashboard/src/components/Call/CallWhiteboard). It only has a
// freehand pen, synced to everyone over LiveKit data messages, so the bot draws with real mouse
// drags on its call page: shapes and arrows as line strokes, text traced by ./hershey.js.
import { callPage } from '../../browsers.js';
import { control, inCall } from '../../xyne/call.js';
import { sleep } from '../../util.js';
import { labelStrokes } from './hershey.js';
import { edgePoints, layoutDiagram } from './layout.js';

// The mini call window shows a small preview of the board too; draw only on the biggest surface.
const SURFACE = 'div.touch-none:has(> canvas)';

export const callWhiteboardOpen = () => callPage.locator(SURFACE).last().isVisible().catch(() => false);

async function biggestSurface() {
  const index = await callPage.locator(SURFACE).evaluateAll((els) => {
    let best = -1, area = 0;
    els.forEach((el, i) => { const r = el.getBoundingClientRect(); if (r.width * r.height > area && el.offsetParent) { area = r.width * r.height; best = i; } });
    return best;
  });
  return index < 0 ? null : callPage.locator(SURFACE).nth(index);
}

// "Ready" means the full-size board with its toolbar, not just the preview.
const boardReady = async () => (await control('Whiteboard_Set_Tool_Pen').isVisible().catch(() => false)) && !!(await biggestSurface());

export async function openCallWhiteboard() {
  if (await boardReady()) return 'The call whiteboard is open.';
  if (!(await inCall())) throw new Error('I am not in a call, so there is no call whiteboard');
  // Expand the mini window first: if someone already opened the shared board it then shows full
  // size, and clicking the toggle would close it for everyone.
  const expand = callPage.getByRole('button', { name: 'Expand' }).first();
  if (await expand.isVisible().catch(() => false)) { await expand.click(); await sleep(1500); }
  if (!(await boardReady())) {
    if (!(await control('TOGGLE_WHITEBOARD').isVisible().catch(() => false))) { await control('OPEN_CALL_TOOLS_MENU').click(); await sleep(500); }
    await control('TOGGLE_WHITEBOARD').click();
    await control('Whiteboard_Set_Tool_Pen').waitFor({ state: 'visible', timeout: 15000 });
  }
  await control('Whiteboard_Set_Tool_Pen').click().catch(() => {});
  await setPenWidth(2);
  await sleep(500);
  return 'Opened the call whiteboard for everyone in the call.';
}

// A thin pen keeps the traced lettering legible. The slider is a React-controlled range input, so
// set it through the native value setter and fire the input event React listens to.
async function setPenWidth(width) {
  await control('Whiteboard_Set_Stroke_Width').evaluate((el, w) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(w));
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, width).catch(() => {});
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

// Draws polylines (diagram units) scaled to fit the board: one mouse drag per polyline.
async function paint(polylines, bounds) {
  const r = await (await biggestSurface())?.boundingBox();
  if (!r) throw new Error('whiteboard surface not found');
  const margin = 0.07, { minX, minY, maxX, maxY } = bounds;
  const k = Math.min((r.width * (1 - 2 * margin)) / (maxX - minX || 1), (r.height * (1 - 2 * margin)) / (maxY - minY || 1), 1.6);
  const ox = r.x + (r.width - (maxX - minX) * k) / 2 - minX * k, oy = r.y + (r.height - (maxY - minY) * k) / 2 - minY * k;
  const mouse = callPage.mouse;
  for (const [[x0, y0], ...rest] of polylines) {
    await mouse.move(ox + x0 * k, oy + y0 * k);
    await mouse.down();
    for (const [x, y] of rest) await mouse.move(ox + x * k, oy + y * k);
    await mouse.up();
  }
}

// ---- tools

export async function drawDiagramCall(spec) {
  await openCallWhiteboard();
  await setPenWidth(2);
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
  await control('Whiteboard_Delete_Page_Open').click();
  await sleep(400);
  for (const name of ['Whiteboard_Delete_Page_Confirm', 'Whiteboard_Delete_Page_Save_Confirm']) {
    const button = control(name);
    if (await button.isVisible().catch(() => false)) { await button.click(); break; }
  }
  await sleep(500);
  return 'Cleared the call whiteboard.';
}
