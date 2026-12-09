import { describe, expect, it } from '@jest/globals';

import { storedHtmlToComposerFragment } from '@/src/utils/storedHtmlToComposerHtml';

const userMention = (picture: string, name = 'Kenji'): string =>
  `<p>hi <span data-mention="" data-mention-type="user" data-user-id="u1" data-username="${name}" data-user-picture="${picture}" class="chat-input-mention">@${name}</span></p>`;

describe('storedHtmlToComposerFragment mention attributes', () => {
  it('escapes a stored &amp; once when loading a message to edit', () => {
    const html = storedHtmlToComposerFragment(userMention('https://a.io/?x=1&amp;y=2'));
    expect(html).toMatch(/data-user-picture="https:\/\/a\.io\/\?x=1&amp;y=2"/);
    expect(html).not.toMatch(/&amp;amp;/);
  });

  it('keeps an email with an apostrophe whole', () => {
    const html = storedHtmlToComposerFragment(
      userMention('').replace(
        'data-user-id="u1"',
        `data-user-id="u1" data-user-email="o'brien@a.io"`,
      ),
    );
    expect(html).toMatch(/data-user-email="o'brien@a\.io"/);
  });
});
