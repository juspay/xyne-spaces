import { describe, expect, it } from '@jest/globals';

import { rawHtmlTransformer } from '@/src/utils/rawHtmlTransformer';

describe('rawHtmlTransformer mentions', () => {
  it('escapes an entity in a mention attribute once, not twice', () => {
    const html = rawHtmlTransformer(
      '<p>hi <mention indicator="@" text="Tom &amp; Jerry" data-user-id="u&amp;1">@Tom &amp; Jerry</mention></p>',
    );
    expect(html).toMatch(/data-user-id="u&amp;1"/);
    expect(html).not.toMatch(/&amp;amp;/);
  });

  it('keeps a name with an apostrophe whole', () => {
    const html = rawHtmlTransformer(
      `<p>hi <mention indicator="@" text="Ines O'Brien" data-user-id="u2">@Ines O'Brien</mention></p>`,
    );
    expect(html).toMatch(/data-username="Ines O'Brien"/);
  });
});
