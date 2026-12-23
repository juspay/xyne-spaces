import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Y from 'yjs';
import { runComposeTemplate } from '../dist/compose.js';
import { docOf, getServerEditor, replaceBodyDiff, YSWEET_XML_FRAGMENT } from '../dist/utils/canvas.js';

const base64 = bytes => Buffer.from(bytes).toString('base64');
const text = value => [{ type: 'text', text: value, styles: {} }];

/** The canvas after `edit` of its markdown, read back from the live doc. */
async function edited(blocks, edit) {
  const state = replaceBodyDiff(new Uint8Array(), blocks);
  const { markdown } = JSON.parse(await runComposeTemplate('canvasSealedYsweetDoc', { doc: base64(state) }));
  const out = JSON.parse(await runComposeTemplate('canvasMarkdownEdit', { markdown: edit(markdown), doc: base64(state) }));
  const live = docOf(state);
  Y.applyUpdate(live, Buffer.from(out.update, 'base64'));
  return { out, live: getServerEditor().yDocToBlocks(live, YSWEET_XML_FRAGMENT) };
}

test('an edit changes the text and keeps a whiteboard and a diagram', async () => {
  const board = { type: 'whiteboard', id: 'wb1', props: { title: 'Plan', data: '{"elements":[]}' } };
  const { out, live } = await edited(
    [{ type: 'paragraph', content: text('old line') }, board, { type: 'diagram', content: text('graph TD; A-->B') }],
    markdown => markdown.replace('old line', 'new line'),
  );
  assert.match(out.markdown, /new line/);
  assert.doesNotMatch(out.markdown, /old line/);
  for (const blocks of [live, out.blocks]) {
    assert.equal(blocks.find(b => b.type === 'whiteboard')?.props.data, board.props.data);
    assert.ok(blocks.some(b => b.type === 'diagram'), JSON.stringify(blocks));
  }
});

test('an edit of an empty canvas writes the text', async () => {
  const { live } = await edited([], () => '# Title');
  assert.equal(live[0].type, 'heading');
});
