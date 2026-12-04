// Excalidraw (excalidraw.com in the work window, so people see it through screen sharing).
// Drawings are built as Excalidraw clipboard JSON and pasted with a real Ctrl+V; Excalidraw
// ignores synthetic paste events, and a paste places every shape and label exactly.
import { openWork, workPage } from '../../browsers.js';
import { sleep } from '../../util.js';
import { edgePoints, layoutDiagram } from './layout.js';

export const EXCALIDRAW_URL = 'https://excalidraw.com';
const COLORS = { blue: '#a5d8ff', green: '#b2f2bb', yellow: '#ffec99', red: '#ffc9c9', purple: '#d0bfff', gray: '#e9ecef' };
let seq = 0, notes = 0;
const newId = () => `ming-${Date.now().toString(36)}-${seq++}`;

export async function openExcalidraw() {
  if (!workPage || !workPage.url().startsWith(EXCALIDRAW_URL)) {
    await openWork(EXCALIDRAW_URL);
    await workPage.locator('canvas.interactive').waitFor({ timeout: 30000 });
    await sleep(1000);
    await workPage.keyboard.press('Escape');
  }
  return 'The Excalidraw whiteboard is open on the shared screen.';
}

// A shape with its label bound inside it.
function labelledShape(type, x, y, w, h, label, color) {
  const id = newId(), textId = id + '-t';
  return [
    { type, id, x, y, width: w, height: h, strokeColor: '#1e1e1e', backgroundColor: COLORS[color] || COLORS.blue, fillStyle: 'solid',
      strokeWidth: 2, roughness: 1, roundness: type === 'rectangle' ? { type: 3 } : null, boundElements: [{ type: 'text', id: textId }] },
    { type: 'text', id: textId, x: x + 10, y: y + h / 2 - 12, width: w - 20, height: 25, text: label, originalText: label,
      fontSize: 20, fontFamily: 5, textAlign: 'center', verticalAlign: 'middle', containerId: id },
  ];
}

// An arrow bound to both shapes (so dragging a box drags its arrows), with an optional label.
function arrow(a, b, label) {
  const [[ax, ay], [bx, by]] = edgePoints(a, b);
  const id = newId();
  const el = { type: 'arrow', id, x: ax, y: ay, width: Math.abs(bx - ax), height: Math.abs(by - ay), points: [[0, 0], [bx - ax, by - ay]],
    strokeColor: '#1e1e1e', strokeWidth: 2, roughness: 1, endArrowhead: 'arrow',
    startBinding: { elementId: a.id, focus: 0, gap: 4 }, endBinding: { elementId: b.id, focus: 0, gap: 4 }, boundElements: [] };
  a.boundElements.push({ type: 'arrow', id }); b.boundElements.push({ type: 'arrow', id });
  if (!label) return [el];
  const textId = id + '-t';
  el.boundElements.push({ type: 'text', id: textId });
  return [el, { type: 'text', id: textId, x: (ax + bx) / 2 - 50, y: (ay + by) / 2 - 12, width: 100, height: 25, text: label, originalText: label,
    fontSize: 16, fontFamily: 5, textAlign: 'center', verticalAlign: 'middle', containerId: id }];
}

async function paste(elements, at) {
  await openExcalidraw();
  const vp = workPage.viewportSize() || await workPage.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  // Not the middle: an empty board shows Excalidraw's welcome menu there, and clicking its "Open"
  // item pops up a file picker. A paste centres on the pointer; diagrams zoom to fit afterwards.
  const [x, y] = at || [vp.width / 2, vp.height - 140];
  await workPage.mouse.click(x, y);
  await workPage.evaluate((json) => navigator.clipboard.writeText(json), JSON.stringify({ type: 'excalidraw/clipboard', elements }));
  await workPage.keyboard.press('Control+V');
  await sleep(500);
  await workPage.keyboard.press('Escape');
}

export async function drawDiagramExcalidraw(spec) {
  const { boxes, edges } = layoutDiagram(spec);
  const shapes = {}, elements = [];
  for (const b of boxes) {
    const [shape, text] = labelledShape(b.shape, b.x, b.y, b.width, b.height, b.label, b.color);
    shapes[b.id] = shape; elements.push(shape, text);
  }
  for (const e of edges) elements.push(...arrow(shapes[e.from], shapes[e.to], e.label));
  await paste(elements);
  await workPage.keyboard.press('Shift+1');   // zoom to fit
  return `Drew a diagram with ${boxes.length} boxes and ${edges.length} arrows on the Excalidraw whiteboard.`;
}

export async function addNoteExcalidraw(text, color = 'yellow') {
  const vp = workPage?.viewportSize() || { width: 1440, height: 900 };
  const k = notes++;   // notes fill a 4 x 3 grid of the view
  await paste(labelledShape('rectangle', 0, 0, 220, 110, text, color), [vp.width * (0.2 + 0.2 * (k % 4)), vp.height * (0.25 + 0.25 * (Math.floor(k / 4) % 3))]);
  return `Added a ${color} note saying "${text}" on the Excalidraw whiteboard.`;
}

// Keyboard shortcuts on the board (undo, select-all + delete).
export async function excalidrawKeys(keys, done) {
  await openExcalidraw();
  const vp = workPage.viewportSize() || { width: 1440, height: 900 };
  await workPage.mouse.click(vp.width - 40, vp.height / 2);   // focus the canvas away from the toolbars
  for (const k of keys) await workPage.keyboard.press(k);
  return done;
}
