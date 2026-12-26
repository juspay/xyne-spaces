import { imagesAsLinks } from '@/src/utils/markdownImages';
import { memo, useMemo, type ReactElement } from 'react';
import { View } from 'react-native';
import { EnrichedMarkdownText, type MarkdownStyle } from 'react-native-enriched-markdown';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';

import {
  buildComposerMarkdownStyle,
  COMPOSER_MD4C_FLAGS,
} from '@/src/features/chat/v2/components/conversation-composer/utils/markdownStyle';
import { htmlToMD } from '@/src/features/chat/v2/components/conversation-composer/utils/htmlToMD';
import { prepareChatMarkdownForMd4c } from '@/src/utils/htmlParagraphsToMarkdown';

import { callSummaryFormat } from '../utils/call-detail-format';

const CLASSIC_COLORS = [
  '--color-foreground',
  '--color-secondary-foreground',
  '--color-card',
  '--color-brand',
  '--color-action-primary',
];
const SPACES_COLORS = [
  cssVar('foreground'),
  cssVar('muted'),
  cssVar('background'),
  cssVar('accent'),
  cssVar('link'),
];

function resolveColor(value: string | number | undefined, fallback: string): string {
  return typeof value === 'string' && value.trim().length > 0 && !value.startsWith('var(')
    ? value
    : fallback;
}

/** The call's short AI summary (markdown or legacy HTML) as enriched markdown. */
export const MarkdownSummary = memo(function MarkdownSummary({
  summary,
  palette = 'classic',
}: {
  summary: string;
  /** The redesigned screens' colours, or the classic ones. */
  palette?: 'classic' | 'spaces';
}): ReactElement {
  const [foreground, muted, cardBg, brand, link] = useCSSVariable(
    palette === 'spaces' ? SPACES_COLORS : CLASSIC_COLORS,
  );

  const markdown = useMemo(() => {
    const source = callSummaryFormat(summary) === 'html' ? htmlToMD(summary) : summary;
    return prepareChatMarkdownForMd4c(source.trim());
  }, [summary]);

  const style = useMemo<MarkdownStyle>(() => {
    const base = buildComposerMarkdownStyle({
      foreground: resolveColor(foreground, '#202124'),
      foregroundMuted: resolveColor(muted, '#5f6368'),
      cardBg: resolveColor(cardBg, '#ffffff'),
      brand: resolveColor(brand, '#1B8755'),
      linkColor: resolveColor(link, '#1a73e8'),
      variant: 'activity',
    });
    const accentMarks = palette === 'spaces' ? resolveColor(brand, '#1B8755') : null;
    return {
      ...base,
      paragraph: { ...base.paragraph, marginBottom: 10, fontSize: 15, lineHeight: 23 },
      // The redesigned screens give the list marks the accent, a touch of colour in the text.
      ...(accentMarks
        ? { list: { ...base.list, bulletColor: accentMarks, markerColor: accentMarks } }
        : {}),
    };
  }, [foreground, muted, cardBg, brand, link, palette]);

  return (
    <View>
      <EnrichedMarkdownText
        md4cFlags={COMPOSER_MD4C_FLAGS}
        markdown={imagesAsLinks(markdown)}
        markdownStyle={style}
        selectable
      />
    </View>
  );
});
