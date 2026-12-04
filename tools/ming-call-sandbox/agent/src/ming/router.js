// Turns what someone said into tool calls. Ming's realtime voice session can't call tools, so
// every transcribed turn that sounds like a request goes through a separate text call with the
// tool list, and the voice model is told about the result afterwards.
import { workPage } from '../browsers.js';
import { TOOL_SCHEMAS } from '../tools/schemas.js';
import { log } from '../util.js';
import { chat, parseToolArgs } from './client.js';

// A cheap first filter: only turns containing one of these words are routed at all, so music and
// small talk never reach the router (which then sometimes acts on them).
export const COMMAND_WORDS = /\b(ming|open\w*|show\w*|search\w*|look\w* up|google|bing|go(ing)? (to|back)|back|pull\w* up|shar\w*|screen|click\w*|scroll\w*|(continue|move|go)\w*( to)? (down|up)|tab|link|result|page|website|site|url|draw\w*|diagram\w*|whiteboard|excalidraw|sketch\w*|flow\w*|note\w*|sticky|undo|clear|type|typ\w*|write|read|summar\w*|box\w*|arrow\w*)\b/i;
const DRAW_WORDS = /\b(draw\w*|diagram\w*|flow ?chart\w*|flow|sketch\w*)\b/i;

const ROUTER_PROMPT = [
  'You control a web browser shown on a shared screen in a video call.',
  'If the latest words clearly ask to open, show, or search for something, open a result or link on the current page, or start or stop screen sharing, call the matching tool.',
  'You can also draw on a whiteboard (diagrams, flowcharts, notes): the call\'s own whiteboard by default, or Excalidraw only when it is asked for by name, and read or interact with the page.',
  '"Click the first link" means open_result; for any other named link or button use click_text.',
  'Any request to draw, create or show a diagram or flowchart must call draw_diagram with the nodes (short labels) and edges; if the steps are not spelled out, use your own knowledge to choose 4-8 sensible ones. draw_diagram opens the whiteboard itself, so do not call open_whiteboard for it.',
  'Only turn screen sharing off when someone explicitly asks to stop or turn off sharing; talk about slides or other people\'s screens is not a request. If someone says your screen is not visible, turn sharing on.',
  'Otherwise answer "none".',
  // Speech-to-text mishears names, so spell out the common ones.
  'Speech is transcribed and names get misheard: "justpay"/"jus pay" means Juspay (juspay.in) and "zine"/"xine"/"zyne" means Xyne (xyne.ai); "dot" means "."; so "spaces dot justpay dot zine dot ai" is spaces.juspay.xyne.ai.',
].join(' ');

export async function route(text, recent = '') {
  const context = ` The shared browser is on: ${workPage?.url() || 'nothing yet'}.` + (recent ? `\nRecent conversation:\n${recent}` : '');
  // Diagram arguments are long (every node and arrow), so leave plenty of room for them.
  const reply = await chat({ max_tokens: 1500, tools: TOOL_SCHEMAS, tool_choice: 'auto', messages: [
    { role: 'system', content: ROUTER_PROMPT + context },
    { role: 'user', content: text }] });
  let calls = reply?.tool_calls || [];

  // Backstop for drawing requests that didn't come back as a drawing (only open_whiteboard, or a
  // draw_diagram with no nodes). This server doesn't enforce a forced tool_choice, so the diagram
  // is asked for as plain JSON instead, keeping any target the router picked.
  const drew = (c) => c.function.name === 'add_note' || (c.function.name === 'draw_diagram' && parseToolArgs(c.function.arguments).nodes?.length);
  if (DRAW_WORDS.test(text) && !calls.some(drew)) {
    const target = calls.map((c) => parseToolArgs(c.function.arguments).target).find(Boolean);
    const diagram = await extractDiagram(text, recent);
    calls = calls.filter((c) => !['open_whiteboard', 'draw_diagram'].includes(c.function.name));
    if (diagram?.nodes?.length) calls.push({ type: 'function', function: { name: 'draw_diagram', arguments: JSON.stringify(target ? { ...diagram, target } : diagram) } });
  }
  return calls;
}

// The diagram for a drawing request, as JSON. The reply is pre-started with '{' so it has to be JSON.
async function extractDiagram(text, recent) {
  const m = await chat({ max_tokens: 1200, messages: [
    { role: 'system', content: 'Turn the drawing request into a diagram. Reply with JSON only, in this shape: {"direction":"right","nodes":[{"id":"a","label":"Short label","shape":"rectangle"}],"edges":[{"from":"a","to":"b","label":"optional"}]}. Use 4 to 8 nodes with labels of at most 4 words; shape is rectangle, ellipse (start/end) or diamond (decision). If the steps are not spelled out, choose sensible ones from your own knowledge.' + (recent ? `\nRecent conversation:\n${recent}` : '') },
    { role: 'user', content: text },
    { role: 'assistant', content: '{' }] });
  const out = (m?.content || '').trim();
  const body = out.startsWith('{') ? out : '{' + out;      // some replies repeat the pre-filled '{'
  try { return JSON.parse(body.slice(0, body.lastIndexOf('}') + 1)); }
  catch { log('[route] diagram JSON unreadable:', body.slice(0, 200)); return null; }
}
