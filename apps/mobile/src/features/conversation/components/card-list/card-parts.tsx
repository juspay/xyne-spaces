import { ChannelScopeType } from '@xyne/shared';
import { MessagesSquare } from 'lucide-react-native';
import type { ComponentType, ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar, type SemanticRole } from '@/src/design-system';
import { messageActionLink } from '@/src/features/chat/v3/overlays/messageActionLink';
import { MENU_ICON_SIZE } from '@/src/ui/context-menu/constants';
import { FileGlyph, HashGlyph, PeopleGlyph, PersonGlyph, type GlyphProps } from '@/src/ui/icons';
import { toast } from '@/src/ui/toast';
import { getActiveWorkspaceId } from '@/src/utils/activeWorkspace';
import { copyToClipboard } from '@/src/utils/clipboard';
import { cn } from '@/src/utils/cn';
import { normalizeWorkspaceIdForLink } from '@/src/utils/deepLinkWorkspace';

import { colorOf } from '../../model/token-color';

/** A strip's place icon: the thread, the person or people, or the channel. */
export const placeIconOf = (
  scopeType: ChannelScopeType | undefined,
  isThread: boolean,
): ComponentType<GlyphProps> => {
  if (isThread) return MessagesSquare;
  if (scopeType === ChannelScopeType.DM) return PersonGlyph;
  if (scopeType === ChannelScopeType.GROUP_DM) return PeopleGlyph;
  return HashGlyph;
};

export const isDmScope = (scopeType: ChannelScopeType | undefined): boolean =>
  scopeType === ChannelScopeType.DM || scopeType === ChannelScopeType.GROUP_DM;

/**
 * Where a message was sent, as a strip says it: "# eng · thread", or a DM's
 * name. `withHash` is off where the strip draws the place's icon instead.
 */
export const placeText = (
  name: string,
  scopeType: ChannelScopeType | undefined,
  isThread: boolean,
  withHash: boolean,
): string =>
  `${withHash && !isDmScope(scopeType) ? '# ' : ''}${name}${isThread ? ' · thread' : ''}`;

/** Copies a card's message link, in a thread when `threadId` is set. */
export const copyMessageLink = ({
  channelId,
  conversationId,
  messageId,
  threadId,
}: {
  channelId: string;
  conversationId: string;
  messageId: string;
  threadId?: string | undefined;
}): void => {
  const workspaceId = normalizeWorkspaceIdForLink(getActiveWorkspaceId());
  copyToClipboard(
    messageActionLink({
      channelId,
      conversationId,
      messageId,
      ...(threadId ? { threadId } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      isThread: !!threadId,
    }),
    () => toast.success('Link copied', { duration: 'short' }),
  );
};

/** A message shows two lines, as an Activity row does. */
export const CARD_BODY_LINES = 2;

/** A card's strip: one 36-pt row on the frame, above the panel. */
export const CARD_STRIP_CLASS = 'h-9 flex-row items-center gap-2 px-3';

function StripIcon({
  icon,
  token,
}: {
  icon: ComponentType<GlyphProps>;
  token: SemanticRole;
}): ReactElement {
  const Icon = icon;
  return <Icon size={ICON_SIZE.sm} color={colorOf(useCSSVariable(cssVar(token)))} />;
}

/** A strip that says where: the place's icon and name, and a time (or a control) at the end. */
export function PlaceStrip({
  icon,
  place,
  trailing,
  iconToken = 'muted',
}: {
  icon: ComponentType<GlyphProps>;
  place: string;
  trailing?: string | ReactElement | undefined;
  /** The icon's colour, for a strip that is a heading rather than a place. */
  iconToken?: SemanticRole;
}): ReactElement {
  return (
    <View className={CARD_STRIP_CLASS}>
      <StripIcon icon={icon} token={iconToken} />
      <Text numberOfLines={1} className='flex-1 text-body-sm font-spaces-medium text-spaces-muted'>
        {place}
      </Text>
      {typeof trailing === 'string' ? (
        trailing ? (
          <Text className='shrink-0 text-body-xs font-spaces-normal text-spaces-muted'>
            {trailing}
          </Text>
        ) : null
      ) : (
        (trailing ?? null)
      )}
    </View>
  );
}

type TimeStripProps = {
  icon: ComponentType<GlyphProps>;
  /** The time, large: it never truncates. */
  time: string;
  /** Beside the time: "in 1h 10m", "3h ago"; or nothing. */
  relative: string;
  /** In place of `relative`, a warning pill: "Sending soon". */
  badge?: string | undefined;
  /** Takes what the time leaves, at the end, and gives way first. */
  place: string;
  /** Overdue, or about to send: the time and its icon in the warning colour. */
  isWarning: boolean;
};

/** A strip that says when: a reminder's, or a scheduled message's. */
export function TimeStrip({
  icon,
  time,
  relative,
  badge,
  place,
  isWarning,
}: TimeStripProps): ReactElement {
  return (
    <View className={CARD_STRIP_CLASS}>
      <StripIcon icon={icon} token={isWarning ? 'warning-soft-foreground' : 'foreground'} />
      <Text
        numberOfLines={1}
        className={cn(
          'shrink-0 text-h4 font-spaces-semibold tabular-nums',
          isWarning ? 'text-spaces-warning-soft-foreground' : 'text-spaces-foreground',
        )}
      >
        {time}
      </Text>
      {badge ? (
        <View className='h-5 shrink-0 justify-center rounded-full bg-spaces-warning-soft px-2'>
          <Text className='text-body-xs font-spaces-medium text-spaces-warning-soft-foreground'>
            {badge}
          </Text>
        </View>
      ) : (
        <Text
          numberOfLines={1}
          className={cn(
            'shrink-0 text-body-xs font-spaces-normal',
            isWarning ? 'text-spaces-warning-soft-foreground' : 'text-spaces-muted',
          )}
        >
          {relative}
        </Text>
      )}
      <Text
        numberOfLines={1}
        className='flex-1 text-right text-body-xs font-spaces-normal text-spaces-muted'
      >
        {place}
      </Text>
    </View>
  );
}

type CardButtonProps = {
  label: string;
  icon: ComponentType<GlyphProps>;
  /** The icon's colour; the foreground by default. */
  iconRole?: SemanticRole;
  onPress: () => void;
};

/** One of a card's side-by-side buttons under its message: Done, In 1 hour, Review, Dismiss. */
export function CardButton({
  label,
  icon,
  iconRole = 'foreground',
  onPress,
}: CardButtonProps): ReactElement {
  return (
    <Pressable
      accessibilityRole='button'
      onPress={onPress}
      className='h-9 flex-1 flex-row items-center justify-center gap-2 rounded-xl bg-spaces-surface active:opacity-pressed'
    >
      <StripIcon icon={icon} token={iconRole} />
      <Text className='text-body-sm font-spaces-medium text-spaces-foreground'>{label}</Text>
    </Pressable>
  );
}

/** A message's file, under its text: the name, and its size when known. */
export function AttachmentPill({ name, size }: { name: string; size: string }): ReactElement {
  return (
    <View className='mt-3 h-8 max-w-full flex-row items-center gap-2 self-start rounded-xl bg-spaces-surface pl-2 pr-3'>
      <StripIcon icon={FileGlyph} token='muted' />
      <Text
        numberOfLines={1}
        className='shrink text-body-sm font-spaces-medium text-spaces-foreground'
      >
        {name}
      </Text>
      {size ? (
        <Text className='shrink-0 text-body-xs font-spaces-normal text-spaces-muted'>{size}</Text>
      ) : null}
    </View>
  );
}

export function MenuGlyph({
  icon,
  token = 'foreground',
}: {
  icon: ComponentType<GlyphProps>;
  token?: SemanticRole;
}): ReactElement {
  const Icon = icon;
  return <Icon size={MENU_ICON_SIZE} color={colorOf(useCSSVariable(cssVar(token)))} />;
}
