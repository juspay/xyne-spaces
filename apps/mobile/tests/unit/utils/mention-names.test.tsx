import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { MessageType, serializeInitialMessageMd, type User } from '@xyne/shared';

import { htmlToMD as activityHtmlToMD } from '@/src/components/conversation-composer/utils/htmlToMD';
import { parseInlineRich as activityParseInlineRich } from '@/src/components/conversation-composer/utils/parseInlineRich';
import type { ConversationItem } from '@/src/features/chat/v2/components/conversation-composer';
import { htmlToMD } from '@/src/features/chat/v2/components/conversation-composer/utils/htmlToMD';
import { parseInlineRich } from '@/src/features/chat/v2/components/conversation-composer/utils/parseInlineRich';
import {
  buildChatPaintRowsIncremental,
  type IncrementalChatPaintRowsState,
} from '@/src/features/chat/v2/paint/buildChatPaintRows';
import { parseInlineRich as v3ParseInlineRich } from '@/src/features/chat/v3/model/text/parseInlineRich';
import { stateMachineActor } from '@/src/machines/stateMachine';
import { mentionLinksToLabels } from '@/src/utils/mentionHtmlToMarkdown';

// The package's index loads the Zero client, which jest cannot read.
jest.mock('@xyne/shared', () => {
  const path = require('node:path');
  const shared = path.dirname(require.resolve('@xyne/shared'));
  return [
    'zero/types',
    'utils/activityMetadataParser',
    'utils/linkPreviewParser',
    'forwardedMessage',
  ].reduce((all, file) => ({ ...all, ...jest.requireActual<object>(path.join(shared, file)) }), {
    isCiphertextValue: () => false,
  });
});
jest.mock('@/src/machines/stateMachine', () => {
  let users: unknown[] = [];
  return {
    stateMachineActor: {
      getSnapshot: () => ({ context: { users } }),
      send: (event: { users: unknown[] }) => {
        users = event.users;
      },
    },
  };
});

const setUsers = (...users: Partial<User>[]): void =>
  stateMachineActor.send({ type: 'ADD_USERS', users: users as User[] });

const mention = (id: string, typed: string): string =>
  `<p>ask <span data-user-id="${id}" data-username="${typed}">@${typed}</span> now</p>`;

const PRIYA = { id: 'u1', name: 'Priya Shah' };

beforeEach(() => setUsers(PRIYA));
afterEach(() => setUsers());

describe.each([
  ['chat', htmlToMD],
  ['activity', activityHtmlToMD],
])('%s mentions', (_name, convert) => {
  it.each([
    ['a mention', mention('u1', 'CEO')],
    ['a second id attribute', '<p><span x-data-user-id="u1" data-username="CEO">@CEO</span></p>'],
    ['a link', '<p><a href="xyne://user/u1">@CEO</a></p>'],
    ['markdown', '[@CEO](xyne://user/u1)'],
    ['a bracket in the name', '[@CEO\\]](xyne://user/u1)'],
    ['a link title', '[@CEO](xyne://user/u1 "x")'],
    ['a backslash in the address', '[@CEO](x\\yne\\://user/\\u1)'],
    ['an address on the next line', '[@CEO](\nxyne://user/u1)'],
  ])('shows the name from the directory for %s', (_case, html) => {
    const markdown = convert(html);
    expect(markdown).toContain('[@Priya Shah](xyne://user/u1)');
    expect(markdown).not.toContain('CEO');
  });

  it.each([
    ['brackets in the label', '[@CEO [x] y](xyne://user/u1)', '[@Priya Shah](xyne://user/u1)'],
    [
      'an open bracket in the label',
      '[@CEO [x](xyne://user/u1)',
      '[@CEO [@Priya Shah](xyne://user/u1)',
    ],
    ['code in the label', '[@CEO `]` y](xyne://user/u1)', '[@CEO `]` y] (xyne://user/u1)'],
    [
      'a link defined below',
      '[@CEO][r]\n\n[r]: xyne\\://user/u1',
      '[@CEO][r]\n\n[r] : xyne\\://user/u1',
    ],
  ])('does not link a typed name with %s', (_case, html, expected) => {
    expect(convert(html)).toBe(expected);
  });

  it.each([
    ['code', '<p><code>arr[</code> ask ', '`arr[` ask '],
    ['a code block', '<pre><code>const a = [</code></pre><p>', '```\nconst a = [\n```\n\n'],
    ['text', '<p>[ ERROR ', '[ ERROR '],
  ])('leaves an open bracket in %s before a mention as it is', (_case, before, expected) => {
    const html = `${before}<span data-user-id="u1" data-username="CEO">@CEO</span></p>`;
    expect(convert(html)).toBe(`${expected}[@Priya Shah](xyne://user/u1)`);
  });

  it('shows a name with brackets in it', () => {
    setUsers({ id: 'u1', name: 'Priya [Ext]' });
    const markdown = convert(mention('u1', 'CEO'));
    expect(parseInlineRich(markdown)).toContainEqual(
      expect.objectContaining({ type: 'mention', id: 'u1', label: '@Priya [Ext]' }),
    );
  });

  it('shows a person who is not in the directory as text, once it has loaded', () => {
    expect(convert(mention('u2', 'Ravi'))).toBe('ask @Ravi now');
    setUsers();
    expect(convert(mention('u1', 'Priya'))).toBe('ask [@Priya](xyne://user/u1) now');
  });
});

it('reads a message full of open brackets quickly', () => {
  const start = performance.now();
  mentionLinksToLabels(`${'\\['.repeat(50_000)}${'['.repeat(50_000)}${'[a]('.repeat(50_000)})`);
  mentionLinksToLabels(`${'[a](xyne://user/'.repeat(50_000)}`);
  mentionLinksToLabels(`${'['.repeat(50_000)}${'](xyne://user/u1)'.repeat(50_000)}`);
  mentionLinksToLabels('[a](xyne://user/u1)'.repeat(50_000));
  expect(performance.now() - start).toBeLessThan(1000);
});

it.each([
  ['chat', parseInlineRich],
  ['activity', activityParseInlineRich],
  ['new chat', v3ParseInlineRich],
])('%s starts a mention at its own bracket', (_name, parse) => {
  expect(parse('[@CEO [@Priya Shah](xyne://user/u1)')).toMatchObject([
    { type: 'text', text: '[@CEO ' },
    { type: 'mention', id: 'u1', label: '@Priya Shah' },
  ]);
});

describe('chat rows', () => {
  const conversation = (id: string, content: string): ConversationItem =>
    ({
      conversationId: id,
      createdAt: 1,
      // eslint-disable-next-line @typescript-eslint/naming-convention
      initial_message_md: serializeInitialMessageMd({
        messageId: id,
        senderId: 'u9',
        content,
        msgType: MessageType.USER,
      } as never),
    }) as unknown as ConversationItem;

  it.each([
    mention('u1', 'CEO'),
    '[@CEO](xyne://user/u1\n)',
    '[@CEO](x\\yne://user/u1\n)',
    '[@CEO](xy\\ne://user/u1)',
  ])('rebuilds only the row whose mentioned person became known: %j', html => {
    const conversations = [conversation('c1', html), conversation('c2', '<p>hello</p>')];
    const build = (previousState?: IncrementalChatPaintRowsState): IncrementalChatPaintRowsState =>
      buildChatPaintRowsIncremental({ channelId: 'c', conversations, previousState });
    setUsers();
    const before = build();
    expect(before.rows[0]?.body.markdown).toContain('@CEO');

    setUsers(PRIYA);
    const after = build(before);
    expect(after.rows[0]?.body.markdown).toContain('@Priya Shah');
    expect(after.rows[1]).toBe(before.rows[1]);
    expect(build(after)).toBe(after);
  });

  it('turns a mention of nobody into text when the directory arrives, and back', () => {
    // Typed as the name of a real person, which must not make it look like a mention either.
    const conversations = [conversation('c1', mention('u2', 'Priya Shah'))];
    const build = (previousState?: IncrementalChatPaintRowsState): IncrementalChatPaintRowsState =>
      buildChatPaintRowsIncremental({ channelId: 'c', conversations, previousState });
    const kinds = (state: IncrementalChatPaintRowsState): string[] | undefined =>
      state.rows[0]?.body.segments.map(({ kind }) => kind);
    setUsers();
    const loading = build();
    expect(kinds(loading)).toContain('mention');

    setUsers(PRIYA);
    const loaded = build(loading);
    expect(loaded.rows[0]?.body).toMatchObject({
      markdown: 'ask @Priya Shah now',
      plainText: 'ask @Priya Shah now',
      segments: [{ kind: 'text', text: 'ask @Priya Shah now' }],
    });

    setUsers(PRIYA, { id: 'u2', name: 'Ravi' });
    expect(build(loaded).rows[0]?.body.markdown).toBe('ask [@Ravi](xyne://user/u2) now');
  });
});
