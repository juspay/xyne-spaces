import {
  createContext,
  useContext,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Pressable, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { useResolvedLinkPreview } from '@/src/features/chat/v2/components/chat/link-preview-card';
import { useConversationComposer } from '@/src/features/chat/v2/components/conversation-composer';
import { ConversationComposerMarkdownBody } from '@/src/features/chat/v2/components/conversation-composer/conversation-composer-markdown-body';
import { useQuery } from '@/src/hooks/useQuery';
import { parseTicketDeepLink } from '@/src/utils/ticketDeepLink';
import { queries } from '@/src/zero/queries';

import {
  SMART_LINK_DETAIL_TEXT_STYLE,
  SMART_LINK_GAP,
  SMART_LINK_NAME_TEXT_STYLE,
  SMART_LINK_STYLE,
} from '../../constants/message-rows';
import { LONG_PRESS_DELAY_MS } from '../../constants/interaction';
import { pullRequestTitle } from '../../model/pull-request';
import type { SmartLink, SmartLinkSegment } from '../../model/smart-link';
import { ticketStatusGlyph } from '../../model/ticket-card';
import { colorOf } from '../../model/token-color';
import { FigmaIcon, GitPullRequestIcon } from '../conversation-icons';
import { useConversationPalette } from '../conversation-palette';
import { StatusGlyph } from './ticket-card';

type MarkdownBodyProps = ComponentProps<typeof ConversationComposerMarkdownBody>;

/** The row's hold, so holding a chip opens the hold menu as holding the words does. */
export const SmartLinkHoldContext = createContext<(() => void) | undefined>(undefined);
// Without a row's hold (the hold menu's still copy) a hold does nothing: a
// pressable with no long press would open the link on release.
const NO_HOLD = (): void => undefined;

const LINE_STYLE = { columnGap: SMART_LINK_GAP, rowGap: SMART_LINK_GAP } as const;
const WORDS_STYLE = { flexShrink: 1 } as const;

/**
 * A line of words with its smart links (Figma "Embeds"): the words through
 * the shared renderer, wrapping with the chips. A chip opens its link as the
 * words' own links do (`body.onLinkPress`), so a ticket opens in the app.
 */
export function SmartLinkLine({
  segments,
  marginTop,
  body,
}: {
  segments: readonly SmartLinkSegment[];
  marginTop: number;
  body: Omit<MarkdownBodyProps, 'markdown' | 'collapsedNumberOfLines'>;
}): ReactElement {
  return (
    <View className='flex-row flex-wrap items-center' style={[LINE_STYLE, { marginTop }]}>
      {segments.map((segment, index) => {
        const key = `${segment.kind}:${index}`;
        if (segment.kind === 'text') {
          return (
            <ConversationComposerMarkdownBody
              key={key}
              {...body}
              markdown={segment.markdown}
              containerStyle={WORDS_STYLE}
            />
          );
        }
        const { url } = segment.link;
        return (
          <SmartLinkChip
            key={key}
            link={segment.link}
            onPress={() => body.onLinkPress?.({ url })}
          />
        );
      })}
    </View>
  );
}

function SmartLinkChip({ link, onPress }: { link: SmartLink; onPress: () => void }): ReactElement {
  const { foreground } = useConversationPalette();
  switch (link.kind) {
    case 'ticket':
      return <TicketChip link={link} onPress={onPress} />;
    case 'pullRequest':
      return <PullRequestChip link={link} onPress={onPress} />;
    case 'figma':
      // Figma's link names the file, not the frame, so there is no second part.
      return (
        <Chip
          icon={<FigmaIcon color={foreground} />}
          kind='Figma design'
          name={link.fileName}
          detail={null}
          onPress={onPress}
        />
      );
  }
}

/**
 * The ticket's number, title and stage, from its row in Zero; until it syncs,
 * "Ticket". A link from an untrusted host shows only that host: its id must
 * not draw a real ticket on a chip that opens somewhere else.
 */
function TicketChip({
  link,
  onPress,
}: {
  link: Extract<SmartLink, { kind: 'ticket' }>;
  onPress: () => void;
}): ReactElement {
  const isTrusted = parseTicketDeepLink(link.url) !== null;
  const [ticket] = useQuery(queries.ticketRowById({ ticketId: link.ticketId }), {
    enabled: isTrusted,
    ttl: '1m',
  });
  if (!isTrusted) {
    return (
      <Chip icon={null} kind='Link' name={new URL(link.url).host} detail={null} onPress={onPress} />
    );
  }
  return (
    <Chip
      icon={<StatusGlyph glyph={ticketStatusGlyph(ticket?.statusV2)} />}
      kind='Ticket'
      name={ticket?.xyneId || 'Ticket'}
      detail={ticket?.title || null}
      onPress={onPress}
    />
  );
}

/**
 * The number from the link; the title only for the message's previewed link
 * (the one whose page metadata the chat fetches), once that arrives.
 */
function PullRequestChip({
  link,
  onPress,
}: {
  link: Extract<SmartLink, { kind: 'pullRequest' }>;
  onPress: () => void;
}): ReactElement {
  const { paintRow } = useConversationComposer();
  const positive = colorOf(useCSSVariable('--color-spaces-success-soft-foreground'));
  const preview = paintRow?.linkPreview?.url === link.url ? paintRow.linkPreview : null;
  const resolved = useResolvedLinkPreview(preview);
  return (
    <Chip
      icon={<GitPullRequestIcon color={positive} />}
      kind='Pull request'
      name={`#${link.pullRequest.number}`}
      detail={resolved ? pullRequestTitle(resolved) : null}
      onPress={onPress}
    />
  );
}

function Chip({
  icon,
  kind,
  name,
  detail,
  onPress,
}: {
  icon: ReactNode;
  /** What the link is, for a screen reader. */
  kind: string;
  name: string;
  detail: string | null;
  onPress: () => void;
}): ReactElement {
  const onLongPress = useContext(SmartLinkHoldContext) ?? NO_HOLD;
  return (
    <Pressable
      accessibilityRole='link'
      accessibilityLabel={[kind, name, detail].filter(Boolean).join(', ')}
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={LONG_PRESS_DELAY_MS}
      className='max-w-full flex-row items-center bg-spaces-surface active:opacity-60'
      style={SMART_LINK_STYLE}
    >
      {icon}
      <Text
        className='shrink font-medium text-spaces-foreground'
        style={SMART_LINK_NAME_TEXT_STYLE}
        numberOfLines={1}
      >
        {name}
      </Text>
      {detail ? (
        <Text
          className='shrink text-spaces-muted'
          style={SMART_LINK_DETAIL_TEXT_STYLE}
          numberOfLines={1}
        >
          {detail}
        </Text>
      ) : null}
    </Pressable>
  );
}
