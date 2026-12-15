import test from 'node:test';
import assert from 'node:assert/strict';
import { runComposeTemplate } from '../dist/index.js';
import { NOTIFICATION_PREVIEW_MAX_CHARS, buildKeywordMatches, buildNotificationPreview } from '../dist/utils/notificationPreview.js';
import { createForwardedMessageXml } from '../dist/utils/forwardedMessage.js';

const asFlowMessage = flow => `<div data-flow-json="${JSON.stringify(flow).replace(/"/g, '&quot;')}">Flow JSON</div>`;
const preview = (content, extra = {}) => buildNotificationPreview({ content, msgType: 'TEXT', hasAttachment: false, ...extra });

test('a message previews as its plain text', () => {
  assert.equal(preview('<p>Hello <strong>team</strong></p><p>second line</p>'), 'Hello team second line');
  assert.equal(preview('<p>ship it <img class="custom-emoji" alt=":rocket:" src="x"></p>'), 'ship it :rocket:');
});

test('a long message is cut and marked', () => {
  const long = 'a'.repeat(NOTIFICATION_PREVIEW_MAX_CHARS + 50);
  assert.equal(preview(`<p>${long}</p>`), `${'a'.repeat(NOTIFICATION_PREVIEW_MAX_CHARS)}...`);
  assert.equal(preview(`<p>${'a'.repeat(NOTIFICATION_PREVIEW_MAX_CHARS)}</p>`), 'a'.repeat(NOTIFICATION_PREVIEW_MAX_CHARS));
});

test('a message with no text names its attachment, and is empty without one', () => {
  assert.equal(preview('', { hasAttachment: true }), 'Sent an attachment');
  assert.equal(preview('', { hasAttachment: true, msgType: 'FORWARDED' }), 'Forwarded an attachment');
  assert.equal(preview(''), '');
});

test('a forward previews as its note and the original', () => {
  const xml = createForwardedMessageXml({
    originalMessageId: 'm1',
    originalSenderId: 'u1',
    originalSenderName: 'Asha',
    originalChannelId: 'c1',
    originalConversationId: 'cv1',
    originalCreatedAt: 1,
    originalMsgType: 'TEXT',
    content: '<p>the original</p>',
    optionalText: '<p>see this</p>',
  });
  assert.equal(preview(xml, { msgType: 'FORWARDED' }), 'see this Forwarded from Asha: the original');
});

test('a flow message previews as the text of its components', () => {
  const flow = { version: '2.0', screenId: 's', components: [{ id: 'c1', type: 'text', props: { content: 'Build <userid:u1> passed' } }] };
  assert.equal(preview(asFlowMessage(flow)), 'Build passed');
});

test('keywords match whole words of the message text, per user', () => {
  const matches = buildKeywordMatches({
    content: '<p>Please <b>deploy</b> the redeployment fix</p>',
    keywordsByUser: { u1: ['deploy', 'rollback'], u2: ['rollback'], u3: ['redeployment fix'] },
  });
  assert.deepEqual(matches, { u1: ['deploy'], u3: ['redeployment fix'] });
});

test('both run as compose templates', () => {
  assert.equal(runComposeTemplate('notificationPreview', { content: '<p>hi</p>', msgType: 'TEXT', hasAttachment: false }), 'hi');
  assert.equal(runComposeTemplate('keywordMatches', { content: '<p>deploy now</p>', keywordsByUser: { u1: ['deploy'] } }), '{"u1":["deploy"]}');
});
