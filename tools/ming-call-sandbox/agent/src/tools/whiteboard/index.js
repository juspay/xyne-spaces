// Whiteboard tools, sent to either the call's own whiteboard or Excalidraw.
import { workPage } from '../../browsers.js';
import { inCall } from '../../livekit/call.js';
import { addNoteCall, callWhiteboardOpen, clearCallWhiteboard, drawDiagramCall, openCallWhiteboard } from './call-whiteboard.js';
import { addNoteExcalidraw, drawDiagramExcalidraw, EXCALIDRAW_URL, excalidrawKeys, openExcalidraw } from './excalidraw.js';

// Which board a drawing goes to. The router always fills in a target, so its call_whiteboard
// default isn't a real choice: what was said wins, then whichever board is already open.
async function chooseBoard(args, spokenText) {
  if (/excal|scale a ?draw|xcali/i.test(spokenText)) return 'excalidraw';                 // incl. common mishearings
  if (/\b(call|native|built.?in|meeting)('s)? (white ?board|canvas)\b/i.test(spokenText)) return 'call';
  if (await callWhiteboardOpen()) return 'call';
  if (workPage?.url().startsWith(EXCALIDRAW_URL)) return 'excalidraw';
  if (args.target === 'excalidraw') return 'excalidraw';
  return (await inCall()) ? 'call' : 'excalidraw';
}

export async function whiteboardTool(name, args, spokenText) {
  const onCall = (await chooseBoard(args, spokenText)) === 'call';
  switch (name) {
    case 'open_whiteboard': return onCall ? openCallWhiteboard() : openExcalidraw();
    case 'draw_diagram': return onCall ? drawDiagramCall(args) : drawDiagramExcalidraw(args);
    case 'add_note': return onCall ? addNoteCall(String(args.text || '')) : addNoteExcalidraw(String(args.text || ''), args.color);
    case 'undo_whiteboard': return onCall ? 'The call whiteboard has no undo.' : excalidrawKeys(['Control+Z'], 'Undid the last whiteboard change.');
    case 'clear_whiteboard': return onCall ? clearCallWhiteboard() : excalidrawKeys(['Control+A', 'Delete'], 'Cleared the whiteboard.');
    default: return `Unknown whiteboard tool ${name}.`;
  }
}
