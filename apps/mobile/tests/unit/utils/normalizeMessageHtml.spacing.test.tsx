import { describe, expect, it } from '@jest/globals';

import { normalizeMessageHtmlForSend } from '@/src/utils/normalizeMessageHtml';
import { ensureSpacesBetweenMentionSpans } from '@/src/utils/mentionHtmlToMarkdown';

describe('normalizeMessageHtmlForSend spacing', () => {
  it('keeps the space between a mention and bold text', () => {
    expect(
      normalizeMessageHtmlForSend(
        '<p>hi <mention text="@Kenji">@Kenji</mention> <b>bold</b> end</p>',
      ),
    ).toBe('<p>hi <mention text="@Kenji">@Kenji</mention> <b>bold</b> end</p>');
  });

  it('keeps one space between two inline styles', () => {
    expect(normalizeMessageHtmlForSend('<p><b>a</b>  <i>b</i></p>')).toBe(
      '<p><b>a</b> <i>b</i></p>',
    );
  });

  it('still drops whitespace around blocks', () => {
    expect(normalizeMessageHtmlForSend('<p>one</p>\n  <p>two</p>\n<ul>\n <li>x</li>\n</ul>')).toBe(
      '<p>one</p><p>two</p><ul><li>x</li></ul>',
    );
  });

  it('stores two spaced mentions with one nbsp, as before', () => {
    const sent = ensureSpacesBetweenMentionSpans(
      normalizeMessageHtmlForSend(
        '<p><span data-mention="">@A</span> <span data-mention="">@B</span></p>',
      ),
    );
    expect(sent).toBe(
      '<p><span data-mention="">@A</span>&nbsp;<span data-mention="">@B</span></p>',
    );
  });
});
