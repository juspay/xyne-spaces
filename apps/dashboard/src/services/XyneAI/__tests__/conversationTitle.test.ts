import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../../packages/xyne-claw-shared/browser/device', () => ({
  currentDevice: vi.fn(() => Promise.resolve(undefined)),
  openSignature: vi.fn(),
}));

import {
  openedTitleMatches,
  sealedTitleOf,
  sealedTitleRow,
  sealedTitleText,
  TITLE_FALLBACK_CHARS,
  UNTITLED_CHAT,
} from '../conversationTitle';
import type { ConversationHistory } from '../../../components/Chat/XyneAISidebar/utils/XyneAITypes';

// A private reference's id starts with a hex character from 8 to f.
const PRIVATE_ID = `r_8${'0'.repeat(23)}`;
const OTHER_ID = `r_1${'0'.repeat(23)}`;
const FIRST_MESSAGE_ID = `r_9${'a'.repeat(23)}`;
const marker = (id: string): string => `⟦ref:${id}⟧`;
const reads = (texts: Record<string, string>) => ({ text: (id: string) => texts[id] });

describe('sealedTitleOf', () => {
  it('leaves a plain title alone', () => {
    expect(sealedTitleOf({ title: 'Quarterly plan', agentSlug: 'ask-ai' })).toBeUndefined();
    expect(sealedTitleOf({ title: '', agentSlug: 'ask-ai' })).toBeUndefined();
    expect(
      sealedTitleOf({ title: `About ${marker(PRIVATE_ID)}`, agentSlug: 'ask-ai' }),
    ).toBeUndefined();
  });

  it('takes a private marker as the title, for the agent the row names', () => {
    expect(
      sealedTitleOf({
        title: marker(PRIVATE_ID),
        titleAgentSlug: 'helper',
        titleFallback: marker(FIRST_MESSAGE_ID),
        agentSlug: 'ask-ai',
      }),
    ).toEqual({ slug: 'helper', titleId: PRIVATE_ID, fallbackId: FIRST_MESSAGE_ID });
  });

  it('does not take any other marker as a title, and keeps the first message', () => {
    expect(
      sealedTitleOf({ title: marker(OTHER_ID), titleFallback: ' hello there ', agentSlug: 'a' }),
    ).toEqual({ slug: 'a', fallbackText: 'hello there' });
  });
});

describe('sealedTitleRow', () => {
  it('opens the title and the first message together, and only the title again', () => {
    expect(
      sealedTitleRow({ slug: 'a', titleId: PRIVATE_ID, fallbackId: FIRST_MESSAGE_ID }, 'chat-1'),
    ).toEqual({
      slug: 'a',
      conversationId: 'chat-1',
      ids: [PRIVATE_ID, FIRST_MESSAGE_ID],
      retryIds: [PRIVATE_ID],
    });
    expect(sealedTitleRow({ slug: 'a', fallbackText: 'hi' }, 'chat-1').ids).toEqual([]);
  });
});

describe('sealedTitleText', () => {
  const sealed = { slug: 'a', titleId: PRIVATE_ID, fallbackId: FIRST_MESSAGE_ID };

  it('shows the opened title', () => {
    expect(
      sealedTitleText(sealed, reads({ [PRIVATE_ID]: ' Plan review ', [FIRST_MESSAGE_ID]: 'x' })),
    ).toBe('Plan review');
  });

  it('shows the start of the first message until the title is written', () => {
    const first = `first line\nthen ${'more '.repeat(40)}`;
    const shown = sealedTitleText(sealed, reads({ [FIRST_MESSAGE_ID]: first }));
    expect(shown.startsWith('first line then more')).toBe(true);
    expect(shown.length).toBe(TITLE_FALLBACK_CHARS);
    expect(sealedTitleText({ slug: 'a', fallbackText: 'typed in plain' }, reads({}))).toBe(
      'typed in plain',
    );
  });

  it('shows the untitled name when nothing is opened', () => {
    expect(sealedTitleText(sealed, reads({}))).toBe(UNTITLED_CHAT);
  });
});

describe('openedTitleMatches', () => {
  const row = (id: string, extra: Partial<ConversationHistory>): ConversationHistory => ({
    id,
    sessionId: id,
    channelId: '',
    title: UNTITLED_CHAT,
    messages: [],
    createdAt: new Date(0),
    lastUpdated: new Date(0),
    ...extra,
  });
  const opened = reads({ [PRIVATE_ID]: 'Budget Review' });
  const loaded = [
    row('sealed', { sealedTitle: { slug: 'a', titleId: PRIVATE_ID } }),
    row('unopened', { sealedTitle: { slug: 'a', titleId: `r_a${'1'.repeat(23)}` } }),
    row('plain', { title: 'Budget notes' }),
  ];

  it('finds the chats whose opened title holds the search text', () => {
    expect(openedTitleMatches(loaded, ' budget ', opened).map(r => r.id)).toEqual(['sealed']);
  });

  it('leaves plain titles to the server, and finds nothing for no search', () => {
    expect(openedTitleMatches(loaded, 'notes', opened)).toEqual([]);
    expect(openedTitleMatches(loaded, '  ', opened)).toEqual([]);
  });
});
