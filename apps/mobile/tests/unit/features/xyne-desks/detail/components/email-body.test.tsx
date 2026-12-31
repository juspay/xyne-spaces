import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render } from '@testing-library/react-native';
import { Alert, Linking, Platform } from 'react-native';
import { EmailType } from '@xyne/shared';

import { EmailBody } from '@/src/features/xyne-desks/detail/components/email-tab/email-body';

type BodyProps = { markdown: string; onLinkPress?: (event: { url: string }) => void };
const mockOpenBrowser = jest.fn<(url: string) => Promise<void>>(() => Promise.resolve());
const mockMarkdownBody = jest.fn<(props: BodyProps) => null>(() => null);

// The package's index loads the Zero client, which jest cannot read.
jest.mock('@xyne/shared', () => {
  const path = require('node:path');
  return {
    ...jest.requireActual<object>(
      path.join(path.dirname(require.resolve('@xyne/shared')), 'zero/types'),
    ),
    isCiphertextValue: () => false,
  };
});
jest.mock('@/src/machines/stateMachine', () => ({
  stateMachineActor: { getSnapshot: () => ({ context: { users: [] } }) },
}));
jest.mock(
  '@/src/features/chat/v2/components/conversation-composer/conversation-composer-markdown-body',
  () => ({
    ConversationComposerMarkdownBody: (props: BodyProps) => mockMarkdownBody(props),
  }),
);
jest.mock('@/src/features/chat/v2/components/conversation-composer/utils/markdownStyle', () => ({
  buildComposerMarkdownStyle: () => ({ paragraph: {} }),
}));
jest.mock('@/src/features/chat/v2/components/conversation-composer/utils/useMentionPress', () => ({
  useMentionPress: () => {
    throw new Error('mail links must not use the in-app link handling');
  },
}));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: (url: string) => mockOpenBrowser(url) }));
jest.mock('@/src/config', () => ({
  PUBLIC_DEEP_LINK_ORIGIN: 'https://app.example.com',
  ALTERNATE_PUBLIC_DEEP_LINK_ORIGINS: ['https://old.example.com'],
}));
jest.mock('@/src/contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
jest.mock('@/src/hooks/useCustomEmojis', () => ({ useCustomEmojis: () => ({ data: [] }) }));
jest.mock('uniwind', () => ({ useCSSVariable: () => '#111' }));

const PILL =
  '<p>Hi <span data-recipient-pill="" data-user-id="u1" data-recipient-name="Priya">+Priya</span></p>';

const shown = (body: string, type: string | null): string | undefined => {
  render(<EmailBody body={body} type={type} />);
  return mockMarkdownBody.mock.calls.at(-1)?.[0].markdown;
};

beforeEach(() => {
  mockMarkdownBody.mockClear();
});

it.each([
  ['a recipient pill', PILL, 'Hi @Priya'],
  ['a mention', '<p><span data-user-id="u1">@Priya</span> hello</p>', '@Priya hello'],
  ['everyone', '<p><span data-mention-type="channel">@channel</span> hello</p>', '@channel hello'],
  ['a link', '<p><a href="xyne://user/u1">@Priya</a> hello</p>', '@Priya hello'],
  ['plain text', '[@Priya](xyne://user/u1) hello', '@Priya hello'],
  ['a backslash in the address', '[@Priya](xyne\\://user/u1) hello', '@Priya hello'],
  [
    'a link in a link',
    '[a [b](xyne://user/u1)](xyne://user/u1) hello',
    '[a b] (xyne://user/u1) hello',
  ],
  [
    'a link defined below',
    '[@Priya][1]\n\n[1]: xyne://user/u1',
    '[@Priya][1]\n\n[1] : xyne://user/u1',
  ],
])('shows %s in mail from outside as plain text', (_case, body, expected) => {
  expect(shown(body, EmailType.DEFAULT)).toBe(expected);
  expect(shown(body, null)).toBe(expected);
});

it('keeps web links in mail from outside', () => {
  const body = '<p><a href="https://example.com">site</a></p>';
  expect(shown(body, EmailType.DEFAULT)).toBe('[site](https://example.com)');
});

it.each([EmailType.REPLY, EmailType.REPLY_ALL, EmailType.COMPOSE])(
  'keeps the mention in a %s sent from the desk',
  type => {
    expect(shown(PILL, type)).toBe('Hi [@Priya](xyne://user/u1)');
  },
);

it('shows a mention in the mail quoted under a reply as plain text', () => {
  const quote = `<br><div class="gmail_quote gmail_quote_container"><blockquote class="gmail_quote">${PILL}</blockquote></div>`;
  const markdown = shown(PILL + quote, EmailType.REPLY);
  expect(markdown?.match(/xyne:/g)).toHaveLength(1);
  expect(markdown).toMatch(/^Hi \[@Priya\]\(xyne:\/\/user\/u1\)\n\n[^[]*Hi @Priya$/);
});

describe('a link pressed in a mail', () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  const press = (url: string): void => {
    render(<EmailBody body='<p>hi</p>' type={EmailType.DEFAULT} />);
    mockMarkdownBody.mock.calls.at(-1)?.[0].onLinkPress?.({ url });
  };
  const answer = (button: string): void =>
    alert.mock.calls
      .at(-1)?.[2]
      ?.find(({ text }) => text === button)
      ?.onPress?.();

  beforeEach(() => {
    [alert, open, mockOpenBrowser].forEach(mock => mock.mockClear());
    jest.replaceProperty(Platform, 'OS', 'android');
  });

  it('shows the address, and opens it only when asked to', () => {
    press('https://evil.test/pay?to=1');
    expect(alert.mock.calls[0]?.[1]).toBe('https://evil.test/pay?to=1');
    answer('Cancel');
    expect(open).not.toHaveBeenCalled();
    answer('Open');
    expect(open.mock.calls).toEqual([['https://evil.test/pay?to=1']]);
    expect(mockOpenBrowser).not.toHaveBeenCalled();
  });

  it.each([
    'https://app.example.com/chat/dir/user/u1',
    'https://APP.example.com:444/call/1',
    'https://old.example.com/chat/dir/c1',
  ])('opens %s, on our own site, in the browser itself on Android', url => {
    press(url);
    answer('Open');
    expect(mockOpenBrowser.mock.calls).toEqual([[new URL(url).href]]);
    expect(open).not.toHaveBeenCalled();
  });

  it('opens our own site in Safari on iOS, which does not come back to the app', () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    press('https://app.example.com/chat/dir/user/u1');
    answer('Open');
    expect(open).toHaveBeenCalledTimes(1);
    expect(mockOpenBrowser).not.toHaveBeenCalled();
  });

  it('opens a mail address or phone number at once, as the next screen shows it', () => {
    press('mailto:a@example.com');
    press('tel:+123456');
    expect(alert).not.toHaveBeenCalled();
    expect(open.mock.calls).toEqual([['mailto:a@example.com'], ['tel:+123456']]);
  });

  it('ignores in-app links', () => {
    press('xyne://user/u1');
    press('javascript:alert(1)');
    expect(alert).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });
});
