// Runs the tools the router picks (schemas in ./schemas.js).
import { setScreenShare as shareScreen } from '../livekit/screen.js';
import { clickText, goBack, openResult, openWebsite, readPage, scrollPage, searchWeb, typeText } from './browsing.js';
import { callWhiteboardOpen } from './whiteboard/call-whiteboard.js';
import { whiteboardTool } from './whiteboard/index.js';

// Tools share the work browser's one mouse and keyboard (an Excalidraw drawing is a click, a paste
// and key presses), and call-whiteboard strokes must arrive in order, so tools run one at a time.
let queue = Promise.resolve();
export function runTool(name, args, spokenText = '') {
  const run = queue.then(() => runToolNow(name, args, spokenText));
  queue = run.catch(() => {});
  return run;
}

// `spokenText` is what was said; some tools check it against what the router decided.
async function runToolNow(name, args, spokenText) {
  switch (name) {
    case 'open_website': return openWebsite(String(args.url || ''));
    case 'search_web': return searchWeb(String(args.query || ''));
    case 'open_result': return openResult(Number(args.position) || 1);
    case 'click_text': return clickText(String(args.text || ''));
    case 'type_text': return typeText(String(args.text || ''), !!args.press_enter);
    case 'read_page': return readPage();
    case 'scroll_page': return scrollPage(args.direction);
    case 'go_back': return goBack();
    case 'set_screen_share': return setScreenShare(!!args.on, spokenText);
    case 'open_whiteboard': case 'draw_diagram': case 'add_note': case 'undo_whiteboard': case 'clear_whiteboard':
      return whiteboardTool(name, args, spokenText);
    default: return `Unknown tool ${name}.`;
  }
}

async function setScreenShare(on, spokenText) {
  // The router sometimes reads "next slide" as "stop sharing", so stopping needs the words.
  if (!on && !/\b(stop|turn off|end|quit|disable)\b.*\bshar/i.test(spokenText)) return 'Screen sharing stays on: nobody asked to stop it.';
  if (on && (await callWhiteboardOpen())) return 'The call whiteboard is open, which replaces screen sharing; close it first to share the screen.';
  await shareScreen(on);
  return `Screen sharing is now ${on ? 'on' : 'off'}.`;
}
