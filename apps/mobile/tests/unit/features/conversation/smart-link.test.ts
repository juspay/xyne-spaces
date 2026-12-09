import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  MESSAGE_BODY_LINE_HEIGHT as LINE,
  SMART_LINK_GAP as GAP,
  SMART_LINK_HEIGHT as CHIP,
} from '@/src/features/conversation/constants/message-rows';
import { chipsLink, splitBodyParts } from '@/src/features/conversation/model/code-block';
import {
  smartLinkLineHeight,
  smartLinkOf,
  splitSmartLinks,
  type SmartLink,
  type SmartLinkSegment,
} from '@/src/features/conversation/model/smart-link';

const PR = 'https://github.com/juspay/xyne/pull/5621';
const FIGMA = 'https://www.figma.com/design/vZAGTb/Checkout-v2?node-id=1927-26055';
const TICKET = 'https://spaces.xyne.ai/chat/dir/ch1/conv1/tk1?selectedTab=details';

const pr: SmartLink = {
  kind: 'pullRequest',
  url: PR,
  pullRequest: { owner: 'juspay', repo: 'xyne', number: 5621 },
};

describe('smartLinkOf', () => {
  it('reads a pull request, a Figma design and a ticket link', () => {
    assert.deepEqual(smartLinkOf(PR), pr);
    assert.deepEqual(smartLinkOf(FIGMA), { kind: 'figma', url: FIGMA, fileName: 'Checkout v2' });
    const branch = 'https://www.figma.com/design/KEY/branch/BKEY/My-File?node-id=1-2';
    assert.deepEqual(smartLinkOf(branch), { kind: 'figma', url: branch, fileName: 'My File' });
    assert.deepEqual(smartLinkOf('https://figma.com/file/abc'), {
      kind: 'figma',
      url: 'https://figma.com/file/abc',
      fileName: 'Figma',
    });
    assert.deepEqual(smartLinkOf(TICKET), { kind: 'ticket', url: TICKET, ticketId: 'tk1' });
  });

  it('leaves other links alone', () => {
    assert.equal(smartLinkOf('https://example.com/a'), null);
    assert.equal(smartLinkOf('https://www.figma.com/community/file/1'), null);
    // A message link (two segments after chat/dir) is not a ticket.
    assert.equal(smartLinkOf('https://spaces.xyne.ai/chat/dir/ch1/conv1'), null);
    assert.equal(smartLinkOf('http://spaces.xyne.ai/chat/dir/ch1/conv1/tk1'), null);
  });
});

describe('splitSmartLinks', () => {
  it('splits a line with a link out of the words, in order', () => {
    assert.deepEqual(splitSmartLinks(`Fix is up: ${PR}\nOne line, but it touches refunds.`), [
      {
        kind: 'links',
        segments: [
          { kind: 'text', markdown: 'Fix is up:' },
          { kind: 'link', link: pr },
        ],
      },
      { kind: 'prose', markdown: 'One line, but it touches refunds.' },
    ]);
  });

  it('chips a link written as [url](url), dropping punctuation round it', () => {
    const chipped = [
      {
        kind: 'links',
        segments: [
          { kind: 'text', markdown: 'see' },
          { kind: 'link', link: pr },
        ],
      },
    ];
    assert.deepEqual(splitSmartLinks(`see [${PR}](${PR}).`), chipped);
    assert.deepEqual(splitSmartLinks(`see (${PR})`), chipped);
    assert.deepEqual(splitSmartLinks(`see <${PR}>`), chipped);
  });

  it('keeps the links of a line longer than about a row, a right-to-left line, or one inside emphasis', () => {
    for (const markdown of [
      `${'lorem '.repeat(10)}${PR}`,
      `ראו ${PR}`,
      `انظر ${PR}`,
      `${PR} end**`,
    ]) {
      assert.deepEqual(splitSmartLinks(markdown), [{ kind: 'prose', markdown }], markdown);
    }
    assert.deepEqual(splitSmartLinks(`**bold\n${PR} end**`), [
      { kind: 'prose', markdown: `**bold\n${PR} end**` },
    ]);
  });

  it('chips several links on a line, and leaves the other links plain', () => {
    const [line] = splitSmartLinks(`${PR} and ${FIGMA} vs https://example.com`);
    assert.equal(line?.kind, 'links');
    if (line?.kind !== 'links') return;
    assert.deepEqual(
      line.segments.map(segment =>
        segment.kind === 'link' ? segment.link.kind : segment.markdown,
      ),
      ['pullRequest', 'and', 'figma', 'vs https://example.com'],
    );
  });

  it('keeps a link with its own words, in inline code or in emphasis plain', () => {
    for (const markdown of [
      `[the fix](${PR})`,
      `run \`${PR}\``,
      `**${PR}**`,
      `\`${PR}\` then ${PR}`,
    ]) {
      assert.deepEqual(splitSmartLinks(markdown), [{ kind: 'prose', markdown }], markdown);
    }
  });

  it('leaves words with block markdown to the shared renderer', () => {
    const markdown = `- ${PR}\n- next`;
    assert.deepEqual(splitSmartLinks(markdown), [{ kind: 'prose', markdown }]);
  });
});

describe('splitBodyParts', () => {
  it('keeps a link in a code block plain', () => {
    assert.deepEqual(splitBodyParts(`hi\n\`\`\`\n${PR}\n\`\`\``), [
      { kind: 'prose', markdown: 'hi' },
      { kind: 'code', code: PR, language: null },
    ]);
  });

  it('leaves a message that is only a link to its card', () => {
    assert.deepEqual(splitBodyParts(PR), [{ kind: 'prose', markdown: PR }]);
    assert.deepEqual(splitBodyParts(`<${PR}>.`), [{ kind: 'prose', markdown: `<${PR}>.` }]);
    assert.equal(chipsLink(splitBodyParts(PR), PR), false);
    assert.equal(chipsLink(splitBodyParts(`Fix: ${PR}`), PR), true);
  });
});

describe('smartLinkLineHeight', () => {
  it('is the chip on one row, and wraps rows 6 apart', () => {
    const line = [
      { kind: 'text', markdown: 'Fix is up:' },
      { kind: 'link', link: pr },
    ] as const;
    assert.equal(smartLinkLineHeight(line, 317), CHIP);
    assert.equal(smartLinkLineHeight(line, 200), LINE + GAP + CHIP);
  });

  it('sizes a chip by what its link tells', () => {
    // A pull request: 36 of frame, "#5621" and a full title (Figma: 202).
    const prWidth = 36 + 5 * 8 + 6 + 118;
    const words = (width: number): SmartLinkSegment => ({
      kind: 'text',
      markdown: 'x'.repeat(Math.floor(width / 7.8)),
    });
    const pad = (link: SmartLink, room: number): number =>
      smartLinkLineHeight([words(room), { kind: 'link', link }], 317);
    assert.equal(pad(pr, 317 - 6 - prWidth), CHIP);
    assert.equal(pad(pr, 317 - 6 - prWidth + 8), LINE + GAP + CHIP);
    const figma: SmartLink = { kind: 'figma', url: FIGMA, fileName: 'Checkout v2' };
    assert.equal(pad(figma, 317 - 6 - (36 + 11 * 8)), CHIP);
  });

  it('lets long words wrap in their own box', () => {
    const words = 'x'.repeat(60);
    assert.equal(
      smartLinkLineHeight(
        [
          { kind: 'link', link: pr },
          { kind: 'text', markdown: words },
        ],
        317,
      ),
      CHIP + GAP + 2 * LINE,
    );
  });
});
