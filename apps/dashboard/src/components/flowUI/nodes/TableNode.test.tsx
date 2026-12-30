import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-router-dom', () => ({ useNavigate: () => () => {} }));
vi.mock('../../Chat/RenderMessageWithHTML/RenderMessageWithHTML', () => ({
  MentionRenderer: () => null,
  ChannelMentionRenderer: () => null,
  GroupMentionRenderer: () => null,
}));
vi.mock('../../ui/GenericMentionPopover/GenericMentionPopover', () => ({
  GenericMentionHoverPopover: () => null,
}));
vi.mock('../../../hooks/useChannels', () => ({ useChannel: () => undefined }));
vi.mock('../../../hooks/useCustomEmojis', () => ({ useCustomEmojis: () => ({ data: [] }) }));
vi.mock('../../../hooks/useUserGroup', () => ({ useUserGroupById: () => undefined }));
vi.mock('../../../utils/emojiLookup', () => ({
  findUnicodeEmoji: () => undefined,
  preloadEmojiData: () => {},
}));
vi.mock('../../../utils/emojiSearch', () => ({ unifiedToNative: () => '' }));
vi.mock('./WidgetPreview', async () => {
  const { createContext } = await vi.importActual<typeof import('react')>('react');
  return { InsideWidgetPreviewContext: createContext(false), WidgetPreview: () => null };
});
vi.mock('../../../hooks/useCopyButton', () => ({
  useCopyButton: () => ({ copied: false, copy: () => {} }),
}));

import { TableNode, tableAsText } from './TableNode';
import { TextNode } from './TextNode';

describe('TableNode cell numbering', () => {
  it('renders numbered cell text literally instead of as a one-item list', () => {
    const html = renderToStaticMarkup(
      <TableNode
        node={{
          id: 't',
          type: 'table',
          props: {
            rows: [
              ['1. rapido', 'Jul 30'],
              ['8. Amazon', 'Jul 30'],
              ['27. Coco Koramangala', 'Jul 29'],
            ],
          },
        }}
      />,
    );
    expect(html).not.toContain('<ol');
    expect(html).toContain('8. Amazon');
    expect(html).toContain('27. Coco Koramangala');
  });
});

describe('TextNode ordered lists', () => {
  it('keeps the starting number of an ordered list', () => {
    const html = renderToStaticMarkup(
      <TextNode
        node={{ id: 'x', type: 'text', props: { content: 'Intro\n8. Amazon\n9. Instamart' } }}
      />,
    );
    expect(html).toContain('<ol start="8"');
  });

  it('omits start for lists beginning at 1', () => {
    const html = renderToStaticMarkup(
      <TextNode node={{ id: 'x', type: 'text', props: { content: 'Intro\n1. a\n2. b' } }} />,
    );
    expect(html).toContain('<ol class=');
    expect(html).not.toContain('start=');
  });
});

describe('tableAsText', () => {
  it('joins cells with tabs and rows with new lines so it pastes into a sheet', () => {
    expect(
      tableAsText([
        ['Sprint', 'Owner'],
        ['W49', 'Siraj\tS.'],
        ['W50', 'Aryan\nP.'],
      ]),
    ).toBe('Sprint\tOwner\nW49\tSiraj S.\nW50\tAryan P.');
  });
});

describe('TextNode status marks', () => {
  const render = (content: string, variant: string): string =>
    renderToStaticMarkup(
      <TextNode node={{ id: 'x', type: 'text', props: { content, variant } }} />,
    );

  it('shows the icon in place of the mark when the text has several blocks', () => {
    const html = render('❌ Deploy failed\n- step one\n- step two', 'danger');
    expect(html).toContain('<svg');
    expect(html).not.toContain('❌');
    expect(html).toContain('<ul');
  });

  it('shows the success icon for a multi-block success text', () => {
    const html = render('✅ Done\n\nAll checks passed', 'success');
    expect(html).toContain('<svg');
    expect(html).not.toContain('✅');
  });

  it('keeps the mark as text for a variant without an icon', () => {
    expect(render('❌ Deploy failed\n- step one', 'default')).toContain('❌');
  });
});

it('keeps shorter fences inside a text code block', () => {
  const content = '````\nfirst\n```\n*literal*\n`````\nafter';
  const html = renderToStaticMarkup(
    <TextNode node={{ id: 'x', type: 'text', props: { content } }} />,
  );
  expect(html).toContain('first\n```\n*literal*');
  expect(html).toContain('after');
});
