// The tools the router can pick from (OpenAI function-calling format). Each one is implemented in
// tools/index.js. To add a tool: describe it here, then handle it in runToolNow.
const fn = (name, description, properties = {}, required = []) =>
  ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });

const TARGET = { type: 'string', enum: ['call_whiteboard', 'excalidraw'],
  description: 'call_whiteboard (the call\'s own whiteboard, the default) or excalidraw (only when Excalidraw is asked for by name)' };

export const TOOL_SCHEMAS = [
  // Browsing (the work window, which is what screen sharing shows)
  fn('open_website', 'Open a web page in the browser on the shared screen.',
    { url: { type: 'string', description: 'Full URL including https://' } }, ['url']),
  fn('search_web', 'Search the web and show the results on the shared screen.', { query: { type: 'string' } }, ['query']),
  fn('open_result', 'Open the Nth search result or link on the page currently on the shared screen (1 = first).',
    { position: { type: 'integer' } }, ['position']),
  fn('click_text', 'Click a link, button or other element on the shared screen by its visible text.', { text: { type: 'string' } }, ['text']),
  fn('type_text', 'Type text into the text box on the shared screen (e.g. a search box), optionally pressing Enter.',
    { text: { type: 'string' }, press_enter: { type: 'boolean' } }, ['text']),
  fn('read_page', 'Read what the page on the shared screen says, to answer questions about it or summarise it.'),
  fn('scroll_page', 'Scroll the page on the shared screen.', { direction: { type: 'string', enum: ['down', 'up'] } }, ['direction']),
  fn('go_back', 'Go back to the previous page on the shared screen.'),

  // The call
  fn('set_screen_share', 'Start or stop sharing the screen in the call.', { on: { type: 'boolean' } }, ['on']),

  // Whiteboards (the call's own, or Excalidraw in the work window)
  fn('open_whiteboard', 'Open a whiteboard: the call\'s own whiteboard by default, or Excalidraw on the shared screen.', { target: TARGET }),
  fn('draw_diagram', 'Draw a diagram (flowchart, architecture, steps) as labelled boxes joined by arrows, on the call whiteboard or Excalidraw.', {
    target: TARGET,
    nodes: { type: 'array', items: { type: 'object', required: ['id', 'label'], properties: {
      id: { type: 'string' }, label: { type: 'string' },
      shape: { type: 'string', enum: ['rectangle', 'ellipse', 'diamond'] },
      color: { type: 'string', enum: ['blue', 'green', 'yellow', 'red', 'purple', 'gray'] } } } },
    edges: { type: 'array', items: { type: 'object', required: ['from', 'to'], properties: {
      from: { type: 'string' }, to: { type: 'string' }, label: { type: 'string' } } } },
    direction: { type: 'string', enum: ['right', 'down'] },
  }, ['nodes']),
  fn('add_note', 'Add a sticky note with text to the whiteboard.',
    { target: TARGET, text: { type: 'string' }, color: { type: 'string', enum: ['yellow', 'blue', 'green', 'red', 'purple'] } }, ['text']),
  fn('undo_whiteboard', 'Undo the last change on the whiteboard.', { target: TARGET }),
  fn('clear_whiteboard', 'Delete everything on the whiteboard.', { target: TARGET }),
];
