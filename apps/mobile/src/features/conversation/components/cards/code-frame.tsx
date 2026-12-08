import * as Clipboard from 'expo-clipboard';
import { LinearGradient } from 'expo-linear-gradient';
import { memo, useMemo, useState, type ComponentProps, type ReactElement } from 'react';
import { Pressable, Share, StyleSheet, Text, View } from 'react-native';

import { useConversationComposer } from '@/src/features/chat/v2/components/conversation-composer';
import { MessageType } from '@xyne/shared';

import { ConversationComposerMarkdownBody } from '@/src/features/chat/v2/components/conversation-composer/conversation-composer-markdown-body';
import { MONO_FONT } from '@/src/features/chat/v2/components/conversation-composer/utils/markdownStyle';
import { withAlpha } from '@/src/utils/color';
import { Event, logger } from '@/src/utils/logger';
import { showMessageToast } from '@/src/utils/toast';

import {
  BODY_GUARD_LINE_HEIGHT,
  CODE_FADE_LOCATIONS,
  CODE_FOLD_ROWS,
  CODE_FOLD_STYLE,
  CODE_FRAME_FONT_SIZE,
  CODE_FRAME_STYLE,
  CODE_HEADER_BUTTON_SIZE,
  CODE_HEADER_STYLE,
  CODE_LINE_HEIGHT,
  CODE_NAME_TEXT_STYLE,
  CODE_NUMBER_GAP,
  CODE_PANEL_PADDING_RIGHT,
  CODE_PANEL_PADDING_Y,
  CODE_PANEL_RADIUS,
  CODE_SHOW_MORE_STYLE,
  CODE_SHOW_MORE_TEXT_STYLE,
  FACE_HIT_SLOP,
} from '../../constants/message-rows';
import { ROW_SHADOW } from '../../constants/interaction';
import { runEndsWithGuardLine } from '../../model/body-end-guard';
import {
  bodyPartsOf,
  codeLines,
  codeRows,
  codePanelHeight,
  foldBodyParts,
  partGap,
  proseLineCount,
  splitBodyParts,
  splitCodeFences,
  tokenizeCode,
  type BodyPart,
  type FoldedPart,
} from '../../model/code-block';
import { ChevronBigDownIcon, CopyIcon, DownloadIcon } from '../conversation-icons';
import { useConversationBodyWidth, useConversationPalette } from '../conversation-palette';
import { IconButton } from '../icon-button';
import { SmartLinkLine } from './smart-link';

type MarkdownBodyProps = ComponentProps<typeof ConversationComposerMarkdownBody>;

/**
 * The flat row's markdown body: the words through the shared renderer, each
 * fenced block as a `CodeFrame`, each line with a smart link as a
 * `SmartLinkLine`. A folded message spends its lines on the words only and
 * never cuts a frame or a chip line (see `foldBodyParts`).
 */
export function ConversationMarkdownBody(props: MarkdownBodyProps): ReactElement {
  const { markdown, collapsedNumberOfLines, ...rest } = props;
  const bodyWidth = useConversationBodyWidth();
  const { item, summary, paintRow } = useConversationComposer();
  // A forward's words are its note, not the paint body the row's card is
  // judged by (see `FlatMessageLayout`), so they keep their plain links.
  const isForward = summary?.msgType === MessageType.FORWARDED;
  const parts = useMemo<readonly BodyPart[]>(
    () =>
      // The row's own body was split already (see `bodyPartsOf`); other words are split here.
      paintRow && markdown === paintRow.body.markdown
        ? bodyPartsOf(paintRow, !isForward)
        : isForward
          ? splitCodeFences(markdown)
          : splitBodyParts(markdown),
    [isForward, markdown, paintRow],
  );
  const shown = useMemo<readonly FoldedPart[]>(
    () =>
      collapsedNumberOfLines
        ? foldBodyParts(parts, collapsedNumberOfLines, words => proseLineCount(words, bodyWidth))
        : parts,
    [bodyWidth, collapsedNumberOfLines, parts],
  );

  if (parts.every(part => part.kind === 'prose')) {
    return <ConversationComposerMarkdownBody {...props} />;
  }

  return (
    <View style={rest.containerStyle}>
      {shown.map((part, index) => {
        const previous = shown[index - 1];
        // Words ending in a list carry the renderer's empty guard line; the gap is measured from the list.
        const guard =
          previous?.kind === 'prose' && runEndsWithGuardLine(previous.markdown)
            ? BODY_GUARD_LINE_HEIGHT
            : 0;
        const marginTop = partGap(previous, part) - guard;
        // Keyed by message, so a recycled row never keeps another message's unfolded block.
        const key = `${item.conversationId}:${index}`;
        if (part.kind === 'links') {
          return (
            <SmartLinkLine key={key} segments={part.segments} marginTop={marginTop} body={rest} />
          );
        }
        return part.kind === 'code' ? (
          <CodeFrame key={key} code={part.code} language={part.language} marginTop={marginTop} />
        ) : (
          <View key={key} style={{ marginTop }}>
            <ConversationComposerMarkdownBody
              {...rest}
              markdown={part.markdown}
              {...(part.lines ? { collapsedNumberOfLines: part.lines } : {})}
            />
          </View>
        );
      })}
    </View>
  );
}

const CodeFrame = memo(function CodeFrame({
  code,
  language,
  marginTop,
}: {
  code: string;
  language: string | null;
  marginTop: number;
}): ReactElement {
  const { muted, subtle, background, syntax } = useConversationPalette();
  const [frameWidth, setFrameWidth] = useState(useConversationBodyWidth());
  const [expanded, setExpanded] = useState(false);

  const lines = useMemo(() => codeLines(code), [code]);
  // Folded, the frame lays out only what it shows: 12 rows and a sliver of the
  // 13th under the fade, which also tells that it folds. Unfolded, every row.
  const { numberWidth, rows } = useMemo(
    () => codeRows(lines, frameWidth, expanded ? Infinity : CODE_FOLD_ROWS + 1),
    [expanded, lines, frameWidth],
  );
  const folded = !expanded && rows.length > CODE_FOLD_ROWS;
  // Colours run top down (a block comment carries on), so the shown lines are coloured as a prefix.
  const shownLineCount = (rows[rows.length - 1]?.line ?? -1) + 1;
  const tokens = useMemo(
    () => tokenizeCode(lines.slice(0, shownLineCount), language),
    [language, lines, shownLineCount],
  );
  const fadeColors = useMemo(
    () => [withAlpha(background, 0), background, background] as const,
    [background],
  );
  const numberStyle = [styles.number, { width: numberWidth, color: subtle }];
  const codeStyle = [styles.code, { color: syntax.plain }];

  return (
    <View
      className='bg-spaces-surface'
      style={[CODE_FRAME_STYLE, { marginTop }]}
      onLayout={event => setFrameWidth(event.nativeEvent.layout.width)}
    >
      <View className='flex-row items-center' style={CODE_HEADER_STYLE}>
        <Text
          className='min-w-0 flex-1 font-medium text-spaces-foreground'
          style={CODE_NAME_TEXT_STYLE}
          numberOfLines={1}
        >
          {language ?? 'Code'}
        </Text>
        <IconButton
          label='Download code'
          size={CODE_HEADER_BUTTON_SIZE}
          onPress={() => {
            Share.share({ message: code }).catch((error: unknown) => {
              logger.logError(Event.FRONTEND_ERROR, error, { context: 'conversation_code_share' });
            });
          }}
        >
          <DownloadIcon color={muted} />
        </IconButton>
        <IconButton
          label='Copy code'
          size={CODE_HEADER_BUTTON_SIZE}
          onPress={() => {
            Clipboard.setStringAsync(code)
              .then(() => showMessageToast('Copied'))
              .catch((error: unknown) => {
                logger.logError(Event.FRONTEND_ERROR, error, { context: 'conversation_code_copy' });
              });
          }}
        >
          <CopyIcon color={muted} />
        </IconButton>
      </View>
      <View className='overflow-hidden bg-spaces-background' style={styles.panel}>
        <View
          accessible
          accessibilityLabel={`${[
            'Code',
            language,
            `${lines.length} line${lines.length === 1 ? '' : 's'}`,
          ]
            .filter(Boolean)
            .join(', ')}. ${code}`}
          style={[styles.rows, { height: codePanelHeight(rows.length, expanded) }]}
        >
          {rows.map(row => {
            const line = lines[row.line] ?? '';
            return (
              <View key={`${row.line}:${row.start}`} className='flex-row' style={styles.row}>
                <Text style={numberStyle} allowFontScaling={false}>
                  {row.number ?? ''}
                </Text>
                <Text
                  style={codeStyle}
                  numberOfLines={1}
                  ellipsizeMode='clip'
                  allowFontScaling={false}
                >
                  {' '.repeat(row.indent)}
                  {(tokens[row.line] ?? []).map(token => {
                    const text = line.slice(
                      Math.max(token.start, row.start),
                      Math.min(token.end, row.end),
                    );
                    if (!text) return null;
                    return token.kind === 'plain' ? (
                      text
                    ) : (
                      <Text key={token.start} style={{ color: syntax[token.kind] }}>
                        {text}
                      </Text>
                    );
                  })}
                </Text>
              </View>
            );
          })}
        </View>
        {folded ? (
          <View pointerEvents='box-none' style={CODE_FOLD_STYLE}>
            <LinearGradient
              pointerEvents='none'
              colors={fadeColors}
              locations={CODE_FADE_LOCATIONS}
              style={StyleSheet.absoluteFill}
            />
            <Pressable
              accessibilityRole='button'
              accessibilityLabel='Show more'
              hitSlop={FACE_HIT_SLOP}
              onPress={() => setExpanded(true)}
              className='flex-row items-center bg-spaces-background active:opacity-60'
              style={styles.showMore}
            >
              <ChevronBigDownIcon color={muted} />
              <Text
                className='font-medium text-spaces-foreground'
                style={CODE_SHOW_MORE_TEXT_STYLE}
              >
                Show more
              </Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    </View>
  );
});

const mono = {
  fontFamily: MONO_FONT,
  fontSize: CODE_FRAME_FONT_SIZE,
  lineHeight: CODE_LINE_HEIGHT,
};

const styles = StyleSheet.create({
  panel: { borderRadius: CODE_PANEL_RADIUS },
  rows: { paddingVertical: CODE_PANEL_PADDING_Y },
  row: { height: CODE_LINE_HEIGHT, paddingRight: CODE_PANEL_PADDING_RIGHT },
  number: { ...mono, paddingRight: CODE_NUMBER_GAP, textAlign: 'right' },
  code: { ...mono, flex: 1 },
  showMore: { ...CODE_SHOW_MORE_STYLE, boxShadow: ROW_SHADOW },
});
