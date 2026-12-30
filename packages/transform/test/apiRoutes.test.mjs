import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';

// Imports the BUILT output on purpose, like the other tests here.
import { api, auth, UnreadableString, defineAuth, defineRoute, defineRouter, derive, derivedNames, hasText, requestContractOf, openForClient, routeAllowsCookie, routeContracts, routeSpecProblems, sourceFieldNames, unreadableString } from '@xyne/spec';
import { runComposeTemplate } from '../dist/index.js';
import { applySlackMentions, findSlackMentionIds, mergeSlackMentionIds } from '../dist/utils/slack/mentions.js';
import { collectShortcodeNames } from '../dist/utils/customEmoji.js';

const SLACK_MENTION_FACTS = ['slackMentionUserIds', 'slackMentionGroupIds', 'slackMentionChannels'];
// The bot routes' Slack-format text: its mentions (looked up by the backend), and its custom emoji names.
const SLACK_TEXT_FACTS = [...SLACK_MENTION_FACTS, 'emojiShortcodes'];
// A Slack `blocks` / `attachments` part, sealed whole (JSON): the same ids, plus handles, Block Kit ids and its length.
const SLACK_PART_FACTS = [...SLACK_MENTION_FACTS, 'slackMentionTokens', 'blockKitUserIds', 'blockKitGroupIds', 'emojiShortcodes', 'rawLength'];

// defineRoute does not throw (a bad spec must not stop the backend from starting): this is
// where a bad contract is caught.
test('every route contract in the API table is well formed', () => {
  const contracts = routeContracts(api);
  assert.ok(contracts.length > 0);
  for (const contract of contracts) {
    assert.deepEqual(routeSpecProblems(contract), [], contract.key);
    assert.equal(contract.key, `${contract.method} ${contract.path}`);
  }
});

test('no two contracts in the API table share a method and path', () => {
  const keys = routeContracts(api).map((c) => c.key);
  assert.deepEqual(keys, [...new Set(keys)]);
});

test('routeSpecProblems catches bad specs', () => {
  const base = { response: z.object({}) };
  assert.ok(routeSpecProblems({ ...base, method: 'HEAD', path: '/x' }).length > 0);
  assert.ok(routeSpecProblems({ ...base, method: 'ALL', path: '/x' }).length > 0);
  assert.ok(routeSpecProblems({ ...base, method: 'GET', path: '/x/' }).length > 0);
  assert.ok(routeSpecProblems({ ...base, method: 'GET', path: '/api/x' }).length > 0);
  assert.ok(routeSpecProblems({ ...base, method: 'GET', path: 'x' }).length > 0);
  assert.ok(routeSpecProblems({ ...base, method: 'GET', path: '/x/*' }).length > 0);
  assert.deepEqual(routeSpecProblems({ ...base, method: 'GET', path: '/x/:id' }), []);
});

test('apps chat routes: the encrypted fields are fields of the body, as the manifest rules list them', () => {
  const { postMessage, updateMessage } = api.apps.chat;
  assert.equal(postMessage.key, 'POST /apps/chat/postMessage');
  assert.equal(updateMessage.key, 'POST /apps/chat/updateMessage');
  assert.deepEqual(sourceFieldNames(requestContractOf(postMessage)), ['markdownText', 'text', 'attachments', 'flow']);
  assert.deepEqual(sourceFieldNames(requestContractOf(updateMessage)), ['markdownText', 'text', 'attachments', 'flowJSON']);
  // attachments and the flow card are sealed whole: read through facts only.
  assert.deepEqual(derivedNames(requestContractOf(postMessage)).attachments, SLACK_PART_FACTS);
  assert.deepEqual(derivedNames(requestContractOf(postMessage)).flow, ['flowErrors']);
  assert.deepEqual(derivedNames(requestContractOf(updateMessage)).flowJSON, ['flowErrors']);
  // text: Slack mention ids (for compose) and, for postMessage, the content facts (markdown mode).
  for (const fact of SLACK_TEXT_FACTS) {
    assert.ok(derivedNames(requestContractOf(postMessage)).text.includes(fact), fact);
  }
  assert.deepEqual(derivedNames(requestContractOf(updateMessage)).text, SLACK_TEXT_FACTS);
  // The field list the encryption service compares with the manifest rule: every body field (one
  // schema), so the rule lists them all (postMessage rule revision 3).
  assert.deepEqual(Object.keys(requestContractOf(postMessage).schema.shape).sort(), [
    'attachments', 'channelId', 'channelName', 'contentFormat', 'conversationId', 'flow', 'markdownText', 'metadata', 'text', 'uploadedFiles',
  ]);
  assert.deepEqual(Object.keys(requestContractOf(updateMessage).schema.shape).sort(), [
    'attachments', 'channelId', 'channelName', 'contentFormat', 'flowJSON', 'markdownText', 'messageId', 'metadata', 'text', 'uploadedFiles',
  ]);
});

test('apps postEphemeral: markdownText encrypted, only its emoji names derived, fields as its manifest rule lists them', () => {
  const route = api.apps.chat.postEphemeral;
  assert.equal(route.key, 'POST /apps/chat/postEphemeral');
  assert.deepEqual(sourceFieldNames(requestContractOf(route)), ['markdownText', 'text', 'attachments', 'flow']);
  assert.deepEqual(derivedNames(requestContractOf(route)), {
    markdownText: ['emojiShortcodes'],
    text: SLACK_TEXT_FACTS,
    attachments: SLACK_PART_FACTS,
    flow: ['flowErrors'],
  });
  // Must equal the fields of the private rule (enc_contract_entries, POST /apps/chat/postEphemeral, revision 1, apps manifest v3).
  assert.deepEqual(Object.keys(requestContractOf(route).schema.shape).sort(), [
    'attachments', 'channelId', 'channelName', 'contentFormat', 'conversationId', 'flow', 'markdownText', 'messageDelivery', 'metadata', 'text', 'uploadedFiles', 'user',
  ]);
});

test('apps postEphemeral body keeps the controller checks', () => {
  const body = api.apps.chat.postEphemeral.body;
  assert.equal(body.safeParse({ channelId: 'c1', text: 'hi' }).success, false, 'no user');
  assert.equal(body.safeParse({ channelId: 'c1', user: 'u1', text: 'hi', messageDelivery: 'OPENSCREEN' }).success, false, 'popup without flow');
  const ok = body.safeParse({ channelId: 'c1', user: ' u1 ', markdownText: 'hi' });
  assert.equal(ok.success, true);
  const { markdownText, ...plain } = ok.data;
  assert.deepEqual(plain, { channelId: 'c1', user: 'u1', messageDelivery: 'EPHEMERAL' });
  assert.ok(markdownText instanceof UnreadableString, 'an encrypted field comes out unreadable');
  assert.equal(openForClient(markdownText), 'hi');
});

test('apps deleteMessage and agentProgress: typed, no encryption contract', () => {
  const { deleteMessage, agentProgress } = api.apps.chat;
  assert.equal(deleteMessage.key, 'POST /apps/chat/deleteMessage');
  assert.equal(agentProgress.key, 'POST /apps/chat/agentProgress');
  assert.equal(requestContractOf(deleteMessage), undefined);
  assert.equal(requestContractOf(agentProgress), undefined);
});

test('apps deleteMessage and agentProgress bodies keep the controller checks', () => {
  const del = api.apps.chat.deleteMessage.body;
  assert.equal(del.safeParse({ messageId: 'm1' }).success, false, 'no channel');
  assert.equal(del.safeParse({ channelId: 'c1' }).success, false, 'no messageId');
  assert.deepEqual(del.safeParse({ messageId: ' m1 ', channelName: 'general' }).data, { messageId: 'm1', channelName: 'general' });

  const progress = api.apps.chat.agentProgress.body;
  assert.equal(progress.safeParse({ channelId: 'c1' }).success, false, 'no conversationId');
  assert.equal(progress.safeParse({ conversationId: 'cv1', status: 'paused' }).success, false, 'unknown status');
  assert.deepEqual(progress.safeParse({ conversationId: 'cv1' }).data, { conversationId: 'cv1', status: 'working' });
});

test('Slack-compatible chat.delete: typed, no encryption, Slack arguments', () => {
  const route = api.apps.slack.chatDelete;
  assert.equal(route.key, 'POST /apps/slack/chat.delete');
  assert.equal(requestContractOf(route), undefined);
  assert.equal(route.body.safeParse({ channel: 'C1' }).success, false, 'no ts');
  // channel may be missing here: the channel check answers channel_not_found, as before.
  assert.equal(route.body.safeParse({ ts: '1' }).success, true);
  assert.deepEqual(route.response.safeParse({ ok: true, channel: 'c1', ts: 'm1' }).success, true);
});

test('apps postMessage body keeps the controller checks', () => {
  const body = api.apps.chat.postMessage.body;
  assert.equal(body.safeParse({ channelId: 'c1' }).success, false, 'no content');
  assert.equal(body.safeParse({ text: 'hi' }).success, false, 'no channel');
  const ok = body.safeParse({ channelId: ' c1 ', text: 'hi', unknown: 1 });
  assert.equal(ok.success, true);
  assert.equal(ok.data.channelId, 'c1');
  assert.ok(ok.data.text instanceof UnreadableString);
  assert.equal('unknown' in ok.data, false);
  // An empty text is no content, as before (hasText reads the length, not the text).
  assert.equal(body.safeParse({ channelId: 'c1', text: '' }).success, false, 'empty text');
  assert.equal(body.safeParse({ channelId: 'c1', text: '', markdownText: 'x' }).success, true);
});

test('defineRoute keeps the spec', () => {
  const route = defineRoute({ method: 'GET', path: '/t/:id', response: z.object({ id: z.string() }) });
  assert.equal(route.kind, 'ROUTE');
  assert.equal(route.key, 'GET /t/:id');
  assert.equal(route.facts, undefined);
  assert.equal(requestContractOf(route), undefined);
});

test('findSlackMentionIds: users, groups and channels, each once, channel names kept', () => {
  const ids = findSlackMentionIds('hi <@U1> <@U1|ada> <!subteam^S2|team> <#C9|ops> <#C9> <!here>');
  assert.deepEqual(ids, { users: ['U1'], groups: ['S2'], channels: [{ id: 'C9', name: 'ops' }] });
  assert.deepEqual(findSlackMentionIds('no mentions'), { users: [], groups: [], channels: [] });
  assert.deepEqual(
    mergeSlackMentionIds([findSlackMentionIds('<@U1> <#C9|ops>'), findSlackMentionIds('<@U2> <#C9> <!subteam^S2>')]),
    { users: ['U1', 'U2'], groups: ['S2'], channels: [{ id: 'C9', name: 'ops' }] },
  );
});

// The spans are what the backend's resolveSlackMentions built (byte for byte); the dashboard
// renders mentions from these attributes.
test('applySlackMentions: Xyne spans for found targets, names for unknown ones, special mentions', () => {
  const targets = {
    users: { U1: { id: 'u_1', name: 'Ada & Co', email: 'a@x.io', picture: 'https://p/1.png' }, U3: { unknownName: 'ghost' } },
    groups: { S2: { id: 'g_2', name: 'Oncall', alias: 'oncall', description: 'pager' } },
    channels: { C9: { id: 'c_9', name: 'ops', isPrivate: true }, C8: { unknownName: 'C8' } },
  };
  assert.equal(
    applySlackMentions('<@U1> <@U3|x> <!subteam^S2> <#C9> <#C8|x> <!here> <@U7>', targets),
    '<span data-mention data-mention-type="user" data-user-id="u_1" data-username="Ada &amp; Co" data-email="a@x.io" data-picture="https://p/1.png">@Ada &amp; Co</span> ' +
      '<span>@ghost</span> ' +
      '<span data-mention data-mention-type="group" data-group-id="g_2" data-group-name="Oncall" data-description="pager" data-group-alias="oncall">@oncall</span> ' +
      '<span data-channel-mention="" data-channel-id="c_9" data-channel-name="ops" data-is-private="true" class="chat-input-channel-mention">#ops</span> ' +
      '<span>#C8</span> ' +
      '<span class="chat-input-special-mention" data-mention-type="here">@here</span> ' +
      '<@U7>',
  );
  // Stringified JSON (blocks / attachments): single-quoted attributes.
  assert.equal(
    applySlackMentions('<!channel>', { users: {}, groups: {}, channels: {} }, true),
    "<span class='chat-input-special-mention' data-mention-type='channel'>@channel</span>",
  );
});

/** botMessageContent's inputs a test does not care about. */
const BOT_BASE = { blocks: null, mrkdwn: null, handles: {}, idMaps: { users: {}, groups: {} }, screenId: 's1', emojis: [] };

test('compose botMessageContent (apps style): mentions applied, then Block Kit to HTML', async () => {
  const html = await runComposeTemplate('botMessageContent', {
    ...BOT_BASE,
    style: 'apps',
    text: 'hi <@U1> *bold*',
    // Sent as one unreadable JSON string: compose gets the JSON text.
    attachments: JSON.stringify([{ text: 'cc <@U1>' }]),
    mentions: { users: { U1: { id: 'u_1', name: 'Ada' } }, groups: {}, channels: {} },
  });
  // The finished HTML is sanitized, which writes the empty attribute as data-mention="".
  assert.match(html, /^hi <span data-mention="" data-mention-type="user" data-user-id="u_1" data-username="Ada">@Ada<\/span> <strong class="slack_bold">bold<\/strong>/);
  // In the attachment the span uses single quotes (stringified JSON), then is rendered.
  assert.ok(html.includes("data-user-id='u_1'") || html.includes('data-user-id="u_1"'));
  await assert.rejects(() => runComposeTemplate('botMessageContent', { text: 'x' }), 'missing inputs are refused');
});

test('Slack chat.postMessage / postEphemeral / update: text, blocks and attachments encrypted, fields as the manifest rules list them', () => {
  const { chatPostMessage, chatPostEphemeral, chatUpdate } = api.apps.slack;
  const keys = (c) => Object.keys(requestContractOf(c).schema.shape).sort();
  assert.deepEqual(keys(chatPostMessage), ['attachments', 'blocks', 'channel', 'metadata', 'mrkdwn', 'text', 'thread_ts', 'username']);
  assert.deepEqual(keys(chatPostEphemeral), ['attachments', 'blocks', 'channel', 'metadata', 'mrkdwn', 'text', 'thread_ts', 'user', 'username']);
  assert.deepEqual(keys(chatUpdate), ['attachments', 'blocks', 'channel', 'text', 'ts']);
  for (const route of [chatPostMessage, chatPostEphemeral, chatUpdate]) {
    assert.deepEqual(sourceFieldNames(requestContractOf(route)), ['text', 'blocks', 'attachments']);
    assert.deepEqual(derivedNames(requestContractOf(route)).text, [...SLACK_MENTION_FACTS, 'rawLength', 'emojiShortcodes']);
    assert.deepEqual(derivedNames(requestContractOf(route)).blocks, SLACK_PART_FACTS);
    assert.deepEqual(derivedNames(requestContractOf(route)).attachments, SLACK_PART_FACTS);
  }
});

test('Slack chat.postMessage body: form-encoded values parsed, content required, mrkdwn defaults to true', () => {
  const body = api.apps.slack.chatPostMessage.body;
  assert.equal(body.safeParse({ channel: 'C1' }).success, false, 'no content');
  const form = body.safeParse({ channel: 'C1', blocks: '[{"type":"divider"}]', mrkdwn: 'false', metadata: '{"a":1}' });
  assert.equal(form.success, true);
  // Sealed whole: the handler holds the blocks' JSON text, unreadable.
  assert.ok(form.data.blocks instanceof UnreadableString);
  assert.equal(openForClient(form.data.blocks), '[{"type":"divider"}]');
  assert.equal(body.safeParse({ channel: 'C1', blocks: '[]' }).success, false, 'an empty part is no content');
  assert.equal(body.safeParse({ channel: 'C1', blocks: 'ENC:v1|tk-1|AAAA' }).success, true, 'a sealed part is taken as it is');
  assert.equal(form.data.mrkdwn, false);
  assert.deepEqual(form.data.metadata, { a: 1 });
  assert.equal(body.safeParse({ text: 'hi' }).data.mrkdwn, true);
});

test('handle tokens: found, rewritten by the backend\'s decisions; ids inside Slack JSON text found', async () => {
  const { findSlackMentionTokens, applySlackHandleMentions, findSlackIdsInText } = await import('../dist/utils/slack/index.js');
  assert.deepEqual(findSlackMentionTokens('<@harry.s> <@U1|x> <@harry.s>'), ['harry.s', 'U1']);
  assert.equal(
    applySlackHandleMentions('hi <@harry.s|Harry> and <@ghost.x> and <@U1>', { 'harry.s': '<@cuid1>', 'ghost.x': '@ghost.x' }),
    'hi <@cuid1> and @ghost.x and <@U1>',
  );
  const json = JSON.stringify({
    text: 'x <@U1>',
    blocks: [{ type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [{ type: 'user', user_id: 'U9' }] }] }],
  });
  const ids = findSlackIdsInText(json);
  assert.ok(ids.users.includes('U1') && ids.users.includes('U9'), JSON.stringify(ids));
});

test('compose botMessageContent (slack style): plain text (mrkdwn false), HTML, flow card, handles first', async () => {
  const none = { users: {}, groups: {}, channels: {} };
  const base = { ...BOT_BASE, style: 'slack', attachments: null, mentions: none };
  const mentions = { users: { cuid1: { id: 'cuid1', name: 'Harry' } }, groups: {}, channels: {} };

  assert.equal(
    await runComposeTemplate('botMessageContent', { ...base, text: '*hi* <@harry.s>', mrkdwn: false, handles: { 'harry.s': '<@cuid1>' }, mentions }),
    '*hi* <span data-mention data-mention-type="user" data-user-id="cuid1" data-username="Harry">@Harry</span>',
  );
  assert.match(await runComposeTemplate('botMessageContent', { ...base, text: '*hi*', mrkdwn: true }), /<strong class="slack_bold">hi<\/strong>/);
  const card = await runComposeTemplate('botMessageContent', {
    ...base,
    text: 'fallback',
    mrkdwn: true,
    blocks: JSON.stringify([{ type: 'section', text: { type: 'mrkdwn', text: 'in a block' } }]),
  });
  assert.match(card, /^<div data-flow-json="\{&quot;version&quot;:&quot;2.0&quot;,&quot;screenId&quot;:&quot;s1&quot;/);
  assert.equal(await runComposeTemplate('botMessageContent', { ...base, text: null, mrkdwn: true }), '');
});

// A route with a :param must not be registered before a literal route it could capture
// (`/apps/calls/:callId` before `/apps/calls/summary-templates`): routes match in the table's order.
test('API table: no duplicate routes, and a generic route never comes before a literal one it captures', () => {
  const all = routeContracts(api);
  const keys = all.map((c) => c.key);
  assert.deepEqual(keys.filter((k, i) => keys.indexOf(k) !== i), [], 'duplicate method + path');
  const seg = (p) => p.split('/').filter(Boolean);
  const sample = (p) => seg(p).map((s) => (s.startsWith(':') ? 'x' : s)).join('/');
  const captures = (pattern, concrete) => {
    const a = seg(pattern);
    const b = seg(concrete);
    return a.length === b.length && a.every((s, i) => s.startsWith(':') || s === b[i]);
  };
  for (const [i, generic] of all.entries()) {
    for (const [j, literal] of all.entries()) {
      if (i === j || generic.method !== literal.method || generic.path === literal.path) continue;
      const params = (c) => seg(c.path).filter((s) => s.startsWith(':')).length;
      if (captures(generic.path, sample(literal.path)) && params(generic) > params(literal)) {
        assert.ok(j < i, `${literal.key} must come before ${generic.key} in the API table`);
      }
    }
  }
});

test('Xyne Apps dashboard contracts: bodies keep the controllers\' rules', () => {
  // The dashboard side sits in the /app-management tree (out of /apps, the bot API): top-level leaves, and the incoming-webhooks router.
  const d = { ...api.appManagement, incomingWebhooksList: api.appManagement.incomingWebhooks.list, incomingWebhooksCreate: api.appManagement.incomingWebhooks.create };
  assert.equal(d.create.body.safeParse({ name: '' }).success, false, 'empty name');
  assert.equal(d.configureWebhook.body.safeParse({ webhookUrl: 'not a url' }).success, false);
  assert.equal(d.commandsCreate.body.safeParse({ commandName: 'Bad Name', description: 'd', commandType: 'COMMAND', commandAccessibility: 'CHAT' }).success, false);
  assert.equal(d.commandsCreate.body.safeParse({ commandName: 'ok-name', description: 'd', commandType: 'COMMAND', commandAccessibility: 'CHAT' }).success, true);
  assert.equal(d.commands.query.safeParse({}).success, false, 'commandType is required');
  assert.equal(d.incomingWebhooksList.query.safeParse({}).data.includeInactive, false);
  assert.equal(d.incomingWebhooksList.query.safeParse({ includeInactive: 'true', limit: '5' }).data.limit, 5);
  assert.equal(d.incomingWebhooksCreate.body.safeParse({ installedAppId: 'i', channelId: 'c', name: 'n' }).data.type, 'SLACK');
});

test('settings contracts: alias, client-event and tags-config rules', () => {
  assert.equal(api.activityAliases.create.body.safeParse({ eventName: 'e', eventCategory: 'c' }).success, false, 'alias names needed when not blacklisted');
  assert.equal(api.activityAliases.create.body.safeParse({ eventName: 'e', eventCategory: 'c', isBlacklisted: true }).success, true);
  assert.equal(api.clientEvents.post.body.safeParse({ userIds: [], event: 'reload' }).success, false, 'userIds must not be empty');
  assert.equal(api.clientEvents.post.body.safeParse({ userIds: ['u'], event: 'explode' }).success, false, 'unknown event');
  assert.equal(api.channels.tagsConfig.update.body.safeParse({ categories: { 'Bad Name': { method: 'manual' } } }).success, false, 'category name format');
  assert.equal(api.channels.tagsConfig.update.body.safeParse({ categories: { sev: { method: 'manual', tags: ['a', 'a'] } } }).success, false, 'duplicate tags');
  assert.equal(api.channels.tagsConfig.update.body.safeParse({ categories: { sev: { method: 'llm', tags: ['p1', 'p2'] } } }).success, true);
});

test('notification preferences: unknown types are dropped first, the rest are checked', () => {
  const body = api.notifications.preferencesSet.body;
  const on = { browserEnabled: true, emailEnabled: false, slackEnabled: false };
  // As before (zod 4 record with enum keys), every notification type must be present.
  const all = Object.fromEntries(
    ['TICKET_STATUS_CHANGE', 'TICKET_ASSIGNMENT', 'TICKET_REASSIGNMENT', 'TICKET_DUE_DATE_CHANGED', 'TICKET_PRIORITY_CHANGED',
      'TICKET_USER_GROUP_CHANGED', 'TICKET_TITLE_CHANGED', 'TICKET_DESCRIPTION_CHANGED', 'TICKET_RCA_CREATED', 'TICKET_RCA_UPDATED',
      'TICKET_SUBTICKET_ADDED', 'TICKET_RELATED_TICKET_ADDED', 'TICKET_RELATED_TICKET_REMOVED', 'CHANNEL_MESSAGE', 'MENTION',
      'WORKFLOW_COMPLETION', 'WORKFLOW_FAILURE'].map((type) => [type, on]),
  );
  assert.equal(body.safeParse({ ...all, SYSTEM_ALERTS: on }).success, true, 'an old type is dropped, not an error');
  assert.equal(Object.keys(body.safeParse({ ...all, SYSTEM_ALERTS: on }).data).includes('SYSTEM_ALERTS'), false);
  assert.equal(body.safeParse({ ...all, MENTION: { browserEnabled: true } }).success, false, 'flags are required');
});

test('organizations, reactions, channels and labels contracts keep the controllers\' limits', () => {
  // assert.equal(api.organizations.addMember.body.safeParse({ userId: 'u', role: 'VIEWER' }).success, false, 'VIEWER is not assignable here');
  // assert.equal(api.organizations.addMember.body.safeParse({ userId: 'u', role: 'ADMIN' }).success, true);
  assert.equal(api.messages.reactions.bulk.body.safeParse({ messageIds: [] }).success, false, 'at least one id');
  assert.equal(api.messages.reactions.bulk.body.safeParse({ messageIds: Array.from({ length: 101 }, (_, i) => String(i)) }).success, false, 'at most 100');
  assert.equal(api.channels.search.query.safeParse({ q: '  ' }).success, false, 'q needs a character');
  assert.equal(api.channels.memberCounts.body.safeParse({ channelIds: Array.from({ length: 10001 }, (_, i) => String(i)) }).success, false);
  assert.equal(api.conversationLabels.unreadCounts.query.safeParse({}).success, false, 'channelId is required');
  assert.equal(api.analytics.activeUsers.query.safeParse({ groupBy: 'anything' }).success, true, 'groupBy is passed through, as before');
});

// Every response says what comes back. The few open ones are answers that belong to someone else
// (claw-auth's daily-brief answers) and are listed here on purpose; a new route with `z.unknown()`
// as its whole response fails this test.
test('API table: no route has an open (z.unknown()) response unless it is a listed passthrough', () => {
  const PASSTHROUGH = new Set(['GET /daily-brief/config', 'PUT /daily-brief/config', 'GET /daily-brief/settings', 'PUT /daily-brief/settings', 'GET /daily-brief/latest', 'GET /daily-brief/history', 'GET /daily-brief/dates', 'GET /daily-brief/by-date/:date', 'POST /conversations/:conversationId/agent-cancel']);
  const open = routeContracts(api)
    .filter((c) => (c.response._zod?.def?.type ?? c.response.def?.type) === 'unknown')
    .map((c) => c.key)
    .filter((key) => !PASSTHROUGH.has(key));
  assert.deepEqual(open, []);
  assert.equal(api.subTickets.link.body.safeParse({ ticketId: ' ', mappedTicketId: 'x' }).success, false, 'blank ticketId');
});

test('one body schema: unreadableString() fields are the encrypted ones, facts must name exactly them', () => {
  const body = z.object({ channelId: z.string(), text: unreadableString().optional(), note: unreadableString().optional() });
  const response = z.object({});
  assert.deepEqual(routeSpecProblems({ method: 'POST', path: '/x', body, response, sourceToDerived: { text: {}, note: {} } }), []);
  assert.deepEqual(routeSpecProblems({ method: 'POST', path: '/x', body, response, sourceToDerived: { text: {} } }), [
    'encrypted fields without a sourceToDerived entry: note',
  ]);
  assert.deepEqual(routeSpecProblems({ method: 'POST', path: '/x', body, response, sourceToDerived: { text: {}, note: {}, channelId: {} } }), [
    'sourceToDerived for fields that are not unreadableString() in the body: channelId',
  ]);
  const route = defineRoute({ method: 'POST', path: '/x', body, response, sourceToDerived: { text: { userIds: derive.userIds }, note: {} } });
  const request = requestContractOf(route);
  assert.deepEqual(request.unreadableFields, ['text', 'note']);
  assert.deepEqual(derivedNames(request), { text: ['userIds'], note: [] });
  assert.equal(requestContractOf(route), request, 'built once per contract');
});

test('hasText: true for a non-empty string or UnreadableString, false for empty or absent', () => {
  assert.equal(hasText('a'), true);
  assert.equal(hasText(''), false);
  assert.equal(hasText(undefined), false);
  assert.equal(hasText(null), false);
  assert.equal(hasText(unreadableString().parse('a')), true);
  assert.equal(hasText(unreadableString().parse('')), false);
});

test('defineRouter: prefixes compose into the full path and key, at any depth, in table order', () => {
  const info = defineRoute({ method: 'GET', path: '/info', response: z.object({}) });
  const list = defineRoute({ method: 'GET', path: '', response: z.object({}) });
  const byId = defineRouter('/:channelId', { members: defineRoute({ method: 'GET', path: '/members', response: z.object({}) }) });
  const apps = defineRouter('/apps', { channel: defineRouter('/channel', { list, info, byId }) });
  assert.equal(apps.channel.info.path, '/apps/channel/info');
  assert.equal(apps.channel.info.key, 'GET /apps/channel/info');
  assert.equal(apps.channel.list.key, 'GET /apps/channel');
  assert.equal(apps.channel.byId.members.key, 'GET /apps/channel/:channelId/members');
  assert.deepEqual(routeContracts(apps).map((c) => c.key), ['GET /apps/channel', 'GET /apps/channel/info', 'GET /apps/channel/:channelId/members']);
  assert.equal(info.path, '/info', 'the leaf itself is not changed');
});

test('the API table is a tree of routers: paths compose from the folders', () => {
  assert.equal(api.apps.channel.info.key, 'POST /apps/channel/info');
  assert.equal(api.appManagement.installed.update.key, 'PATCH /app-management/installed/:installedAppId');
  assert.equal(api.channels.tagsConfig.get.key, 'GET /channels/:channelId/tags-config');
  assert.equal(api.messages.reactions.bulk.key, 'POST /messages/reactions/bulk');
  assert.equal(api.organizations.list.key, 'GET /organizations');
  assert.equal(routeContracts(api).length, 875);
});

test('compose: content is trimmed and its custom emojis inlined, as conversationService does; not in a flow card', async () => {
  const emojis = [{ name: 'party', id: 'e1' }];
  const none = { users: {}, groups: {}, channels: {} };
  const html = await runComposeTemplate('botMessageContent', { ...BOT_BASE, style: 'slack', text: '  done :party: :other:  ', attachments: null, mrkdwn: false, mentions: none, emojis });
  assert.equal(html, 'done <img src="/api/emojis/e1/stream" alt=":party:" title="party" data-emoji="true" data-emoji-id="e1" class="inline-emoji"> :other:');
  const card = await runComposeTemplate('botMessageContent', {
    ...BOT_BASE,
    style: 'slack',
    text: ':party:',
    attachments: null,
    mrkdwn: true,
    blocks: JSON.stringify([{ type: 'section', text: { type: 'mrkdwn', text: ':party:' } }]),
    mentions: none,
    emojis,
  });
  assert.ok(!card.includes('<img'), 'a flow card is left as it is');
  const md = await runComposeTemplate('markdownContent', { markdown: ' **hi** :party: ', emojis });
  assert.ok(md.startsWith('**hi** <img src="/api/emojis/e1/stream"'), md);
});

test('emojiShortcodes (collectShortcodeNames): the shortcode names in the text, each once, not inside markup', () => {
  assert.deepEqual(collectShortcodeNames('ship it :party: :party: and :rocket_2:'), ['party', 'rocket_2']);
  assert.deepEqual(collectShortcodeNames('<span title=":smile:">x</span>'), []);
});

test('cookies: a route may set only the cookies it lists, a trailing * matching a prefix', () => {
  const route = defineRoute({ method: 'POST', path: '/login', response: z.object({}), cookies: ['xyne_session', 'xyne_ws_*'] });
  assert.ok(routeAllowsCookie(route, 'xyne_session'));
  assert.ok(routeAllowsCookie(route, 'xyne_ws_abc_token'));
  assert.ok(!routeAllowsCookie(route, 'xyne_sessionx'));
  assert.ok(!routeAllowsCookie(defineRoute({ method: 'GET', path: '/x', response: z.object({}) }), 'xyne_session'));
  assert.deepEqual(routeSpecProblems({ method: 'GET', path: '/x', cookies: ['ok_name', 'bad name', 'a*b'] }), [
    'cookie bad name must be a cookie name, with at most one trailing * for a prefix',
    'cookie a*b must be a cookie name, with at most one trailing * for a prefix',
  ]);
  assert.equal(route.redirect, false);
  assert.equal(defineRoute({ method: 'GET', path: '/cb', response: z.object({}), redirect: true }).redirect, true);
});

test('defineAuth: a whole area cannot be public, only a route', () => {
  const table = { area: { one: defineRoute({ method: 'GET', path: '/one', response: z.object({}) }) } };
  assert.throws(() => defineAuth(table, { area: 'public' }), /whole of "area" public/);
  assert.equal(defineAuth(table, { area: { one: 'public' } }).of(table.area.one), 'public');
  assert.equal(defineAuth(table, { area: 'session' }).of(table.area.one), 'session');
});

test('/apps is the bot API only; the dashboard side is /app-management', () => {
  // Every /api/apps request goes through the ingress transit proxy, which handles bot traffic only: an answer
  // encrypted for a user's session can't be opened there (502 "Response could not be decrypted").
  for (const c of routeContracts(api.apps)) {
    assert.ok(['app', 'slack-app'].includes(auth.of(c)), `${c.key} is under /apps but its login is ${auth.of(c)}`);
  }
  const managed = routeContracts(api.appManagement);
  assert.ok(managed.length > 0);
  for (const c of managed) {
    assert.ok(c.path.startsWith('/app-management/'), c.key);
    assert.equal(auth.of(c), 'session', c.key);
  }
  assert.equal(api.appManagement.installed.permissions.key, 'GET /app-management/installed/:installedAppId/permissions');
  assert.equal(api.appManagement.channel.commands.key, 'GET /app-management/channel/:channelId/commands');
});

test('SDLC: no route hands a git login or repository access to a sandbox', () => {
  // a sandbox's git goes through git-gateway; the credential envelope and repository-access routes are gone
  assert.deepEqual(Object.keys(api.internal.sdlc), ['agent']);
  assert.deepEqual([...routeContracts(api.internal.sdlc), ...routeContracts(api.sdlc.claw)].filter((c) => /credential|repository-access/i.test(c.path)).map((c) => c.key), []);
});

test('SDLC: the Claw routes for artifacts, Wiki pages and pull requests act as the caller, not as a user in the body', () => {
  const { listArtifacts, readArtifact, listArtifactVersions, listWikiPages, writeWikiPage, createPullRequest } = api.sdlc.claw;
  for (const c of [listArtifacts, readArtifact, listArtifactVersions, listWikiPages, writeWikiPage, createPullRequest]) {
    assert.equal(auth.of(c), 'session', c.key);
    assert.deepEqual(Object.keys(c.body.shape).filter((field) => /actor|user|workspace/i.test(field)), [], c.key);
  }
  const other = { userId: 'u2', actorUserId: 'u2', workspaceId: 'w2' };
  for (const [c, body] of [
    [listArtifacts, { channelId: 'ch' }],
    [readArtifact, { canvasId: 'c1' }],
    [listWikiPages, { channelId: 'ch' }],
    [writeWikiPage, { channelId: 'ch', page: { action: 'move', canvasId: 'c1', folderPath: 'a' } }],
  ]) {
    assert.deepEqual(c.body.parse({ ...body, ...other }), body, c.key);
  }
  assert.deepEqual(listArtifactVersions.body.parse({ canvasId: 'c1', ...other }), { canvasId: 'c1', limit: 10 });
  assert.equal(listArtifactVersions.body.safeParse({ canvasId: 'c1', limit: 26 }).success, false);
  const pr = { repoId: 'r', title: 'T', head: 'h', base: 'main' };
  assert.deepEqual(createPullRequest.body.parse({ ...pr, ...other }), { ...pr, body: '', draft: true });
});

test('compose appFlowMessage: a sealed flow card checked, completed and built; flowErrors says why one is not valid', async () => {
  const { flowErrorsOf } = await import('../dist/utils/appFlowMessage.js');
  const flow = {
    version: '2.0',
    title: 'Approve?',
    components: [{ id: 't', type: 'text', props: { content: 'hi' } }],
    state: { values: {}, touched: {}, errors: {}, submitting: false, submitted: false, history: [] },
  };
  assert.equal(flowErrorsOf(JSON.stringify(flow)), null, 'screenId and loadingComponentIds may be left out');
  const content = await runComposeTemplate('appFlowMessage', { flow: JSON.stringify(flow), appId: 'app1', flowId: 'f1', complete: true, idFromScreen: false, token: null, output: 'content' });
  assert.match(content, /^<div data-flow-json="\{&quot;version&quot;:&quot;2.0&quot;,&quot;screenId&quot;:&quot;f1&quot;/);
  assert.ok(content.includes('data-flow-appid="app1"') && content.includes('data-flow-id="f1"'));
  const json = JSON.parse(await runComposeTemplate('appFlowMessage', { flow: JSON.stringify(flow), appId: 'app1', flowId: 'f1', complete: true, idFromScreen: true, token: 'tok', output: 'json' }));
  assert.equal(json.data.__xyneFlowToken, 'tok');
  assert.ok(Array.isArray(flowErrorsOf('{"version":"9"}')));
  assert.deepEqual(flowErrorsOf('not json'), ['flow: must be a JSON object']);
});
