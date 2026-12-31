import { ArrowUpCircle, ChevronLeft, EllipsisVertical, Users } from 'lucide-react-native';
import { useMemo, useState, type ComponentType, type ReactElement } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import Animated, {
  scrollTo,
  useAnimatedProps,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
} from 'react-native-reanimated';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';

// Deep import, as the classic info screen does: the profile barrel drags in every sheet.
import { PromoteToChannelSheet } from '@/src/components/profile/promote-to-channel-sheet';
import { ReactionEmojiDisplay } from '@/src/components/chat/message/reactions/reaction-emoji-display';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { DropdownMenu } from '@/src/ui/dropdown-menu';
import { GlassIconButton, useGlassColors } from '@/src/ui/glass-button';
import { GlassHeader } from '@/src/ui/glass-header';
import { GLASS_HEADER_BAR_HEIGHT } from '@/src/ui/glass-header/constants';
import {
  CanvasGlyph,
  BellGlyph,
  BellOffGlyph,
  CopyGlyph,
  FileGlyph,
  LayersUpGlyph,
  SettingsGlyph,
  SignOutGlyph,
  StarGlyph,
  StarOffGlyph,
  TicketGlyph,
  LinkGlyph,
  PhoneGlyph,
  PinGlyph,
  PlusGlyph,
  SearchGlyph,
  type GlyphProps,
} from '@/src/ui/icons';

import {
  CHANNEL_INFO_ACTION_GAP,
  CHANNEL_INFO_ACTIONS_PADDING_TOP,
  CHANNEL_INFO_ACTIONS_INSET_X,
  CHANNEL_INFO_CARD_INSET_X,
  CHANNEL_INFO_GROUP_GAP,
  CHANNEL_INFO_MEMBER_FACE_OVERLAP,
  CHANNEL_INFO_MEMBER_FACE_SIZE,
  CHANNEL_INFO_PADDING_BOTTOM,
  CHANNEL_INFO_STATUS_EMOJI_SIZE,
} from '../../constants/channel-info';
import { useChannelInfo } from '../../hooks/use-channel-info';
import { useSelfFace } from '../../hooks/use-self-face';
import {
  barProgress,
  collapseSnapTarget,
  faceProgress,
  COLLAPSE_ACTIONS_ZONE,
  COLLAPSE_FACE_ZONE,
  plateHeight,
  platesPin,
  platesTakeTouches,
} from '../../model/channel-info-collapse';
import type { ChannelInfoActionId, ChannelInfoContentRowId } from '../../model/channel-info';
import { conversationTitle } from '../../model/conversation-title';
import { colorOf } from '../../model/token-color';
import { AddPeopleTray } from '../trays/add-people-tray';
import { CallTray } from '../trays/call-tray';
import { ChannelInfoAction } from './channel-info-action';
import { ChannelInfoDetail } from './channel-info-detail';
import { ChannelInfoGroup } from './channel-info-group';
import { ChannelInfoIdentity } from './channel-info-identity';
import { ChannelInfoRow } from './channel-info-row';
import { OverlappingAvatars } from '../overlapping-avatars';
import { ChannelSectionTray } from '../trays/channel-section-tray';

const CONTENT_ROWS: Readonly<
  Record<ChannelInfoContentRowId, { label: string; icon: ComponentType<GlyphProps> }>
> = {
  files: { label: 'Files', icon: FileGlyph },
  tickets: { label: 'Tickets', icon: TicketGlyph },
  pinned: { label: 'Pinned', icon: PinGlyph },
  canvas: { label: 'Canvases', icon: CanvasGlyph },
  links: { label: 'Links', icon: LinkGlyph },
};

type OpenSheet = 'add' | 'promote' | 'section' | 'call' | null;

/**
 * The conversation info, opened from the conversation title: a grey screen
 * with white cards. Who this is sits centred under a bar of back and more,
 * with what it is about under the name, then the action plates and titled
 * cards: the members, and what it holds (files and the rest), each list
 * opening its own screen, so only the one opened is loaded. Who made it and
 * when closes the screen.
 *
 * Every destination and action of the classic screen is here, the ones used
 * least (star, section, copy ID, settings, promote, leave) in the more menu.
 * A group chat and a one-to-one chat use the same layout with what applies.
 */
export function ChannelInfoScreen(): ReactElement {
  const { channelId = '' } = useLocalSearchParams<{ channelId: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const info = useChannelInfo(channelId);
  const [openSheet, setOpenSheet] = useState<OpenSheet>(null);
  const foreground = colorOf(useCSSVariable('--color-spaces-foreground'));
  const background = useCSSVariable(cssVar('background-secondary')) as string;
  const self = useSelfFace();
  const glass = useGlassColors();
  const isDm = info.kind === 'dm';
  // One offset drives the whole header: the face folding away, the name rising
  // into the bar, and the bar's backdrop once the name is there.
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const scrollY = useSharedValue(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  // The description rises with the name, so its height lengthens the face's part of the fold.
  const [descriptionHeight, setDescriptionHeight] = useState(0);
  const faceZoneSize = COLLAPSE_FACE_ZONE + (info.description ? descriptionHeight : 0);
  const faceZone = useDerivedValue(() => faceZoneSize);
  // Let go part-way through the fold and the header settles in its nearest
  // state, once the scroll has come to rest. Android always ends a drag with
  // momentum events, even a slow one; iOS sends none when the drag ends still.
  const onScroll = useAnimatedScrollHandler({
    onScroll: event => {
      scrollY.set(event.contentOffset.y);
    },
    onEndDrag: event => {
      if (!IS_IOS || Math.abs(event.velocity?.y ?? 0) > SNAP_STILL_VELOCITY) return;
      const target = collapseSnapTarget(event.contentOffset.y, faceZone.get());
      if (target !== null) scrollTo(scrollRef, 0, target, true);
    },
    onMomentumEnd: event => {
      const target = collapseSnapTarget(event.contentOffset.y, faceZone.get());
      if (target !== null) scrollTo(scrollRef, 0, target, true);
    },
  });
  // The header's parts read values derived from the offset, each of which
  // stops changing once its part is done, so a part's style runs only while
  // that part moves, not on every frame of the scroll.
  const faceOpen = useDerivedValue(() => faceProgress(scrollY.get(), faceZone.get()));
  const overscroll = useDerivedValue(() => Math.max(0, -scrollY.get()));
  const reveal = useDerivedValue(() => barProgress(scrollY.get(), faceZone.get()));
  const platesHold = useDerivedValue(() => platesPin(scrollY.get(), faceZone.get()));
  // One height for the four plates as they fold.
  const foldHeight = useDerivedValue(() => plateHeight(scrollY.get(), faceZone.get()));
  const platesAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: platesHold.get() }],
  }));
  const platesAnimatedProps = useAnimatedProps(() => ({
    pointerEvents: platesTakeTouches(foldHeight.get()) ? ('box-none' as const) : ('none' as const),
  }));

  // The content's own height, measured without the room added for the fold.
  const [bodyHeight, setBodyHeight] = useState(0);
  const naturalHeight =
    insets.top +
    GLASS_HEADER_BAR_HEIGHT +
    faceZoneSize +
    CHANNEL_INFO_ACTIONS_PADDING_TOP +
    bodyHeight +
    CHANNEL_INFO_PADDING_BOTTOM +
    insets.bottom;
  const overflows = viewportHeight > 0 && naturalHeight > viewportHeight;

  const contentStyle = useMemo(
    () => ({
      // Room for the face and the name, which lie over the content.
      paddingTop:
        insets.top + GLASS_HEADER_BAR_HEIGHT + faceZoneSize + CHANNEL_INFO_ACTIONS_PADDING_TOP,
      paddingBottom: CHANNEL_INFO_PADDING_BOTTOM + insets.bottom,
      // Content that does not fit scrolls, and then the header can always fold
      // all the way, however little runs past the screen. Content that fits
      // does not scroll at all.
      minHeight: overflows ? viewportHeight + faceZoneSize + COLLAPSE_ACTIONS_ZONE : undefined,
    }),
    [faceZoneSize, insets.bottom, insets.top, overflows, viewportHeight],
  );

  const rowIcon = (glyph: ComponentType<GlyphProps>): ReactElement => {
    const Glyph = glyph;
    return <Glyph size={ICON_SIZE.md} color={foreground} />;
  };

  const renderAction = (id: ChannelInfoActionId): ReactElement => {
    const size = ICON_SIZE.md;
    switch (id) {
      case 'search':
        return (
          <ChannelInfoAction
            key={id}
            foldHeight={foldHeight}
            icon={<SearchGlyph size={size} color={foreground} />}
            label='Search'
            onPress={info.onSearch}
          />
        );
      case 'call':
        return (
          <ChannelInfoAction
            key={id}
            foldHeight={foldHeight}
            icon={<PhoneGlyph size={size} color={foreground} />}
            label='Call'
            chevron
            onPress={() => setOpenSheet('call')}
          />
        );
      case 'mute':
        return (
          <ChannelInfoAction
            key={id}
            foldHeight={foldHeight}
            icon={
              info.isMuted ? (
                <BellOffGlyph size={size} color={foreground} />
              ) : (
                <BellGlyph size={size} color={foreground} />
              )
            }
            label={info.isMuted ? 'Unmute' : 'Mute'}
            selected={info.isMuted}
            onPress={info.onToggleMute}
          />
        );
      case 'add':
        return (
          <ChannelInfoAction
            key={id}
            foldHeight={foldHeight}
            icon={<PlusGlyph size={size} color={foreground} />}
            label='Add'
            onPress={() => setOpenSheet('add')}
          />
        );
    }
  };

  const status =
    isDm && (info.dmStatusEmoji || info.dmStatusContent) ? (
      <View className='flex-row items-center gap-1.5'>
        {info.dmStatusEmoji ? (
          <ReactionEmojiDisplay
            emojiName={info.dmStatusEmoji}
            size={CHANNEL_INFO_STATUS_EMOJI_SIZE}
          />
        ) : null}
        {info.dmStatusContent ? (
          <Text className='shrink text-body font-spaces-normal text-spaces-foreground'>
            {info.dmStatusContent}
          </Text>
        ) : null}
      </View>
    ) : null;

  return (
    <View style={[styles.fill, { backgroundColor: background }]}>
      {/* The header blurs the content, so the content sits in a target and the header outside it. */}
      <BlurTarget style={styles.fill}>
        <Animated.ScrollView
          ref={scrollRef}
          onScroll={onScroll}
          onLayout={event => setViewportHeight(event.nativeEvent.layout.height)}
          showsVerticalScrollIndicator={false}
          // Android's stretch distorts the content without moving the offset,
          // so the face and name, which lie over the scroll and follow
          // the offset, would part from it. iOS's bounce moves the offset, and
          // they follow it.
          overScrollMode='never'
          scrollEnabled={overflows}
          alwaysBounceVertical={overflows}
          contentContainerStyle={contentStyle}
        >
          <View onLayout={event => setBodyHeight(event.nativeEvent.layout.height)}>
            {/* Above the cards: they scroll on under it while it folds. */}
            <Animated.View
              className='flex-row'
              style={[styles.actions, platesAnimatedStyle]}
              animatedProps={platesAnimatedProps}
            >
              {info.actions.map(renderAction)}
            </Animated.View>

            <View style={styles.cards}>
              <ChannelInfoGroup dividers={false}>
                {status ? <ChannelInfoDetail key='status' value={status} caption='Status' /> : null}
                {isDm ? (
                  <ChannelInfoDetail
                    key='profile'
                    value={info.name}
                    caption='Profile'
                    accessibilityLabel={`Profile, ${info.name}`}
                    onPress={info.onOpenMembers}
                  />
                ) : null}
              </ChannelInfoGroup>
            </View>

            <View style={styles.cards}>
              {/* A one-to-one chat's person is in the card above, as its profile. */}
              {isDm ? null : (
                <ChannelInfoGroup title='Members'>
                  <ChannelInfoRow
                    key='members'
                    leading={
                      info.memberFaces.length > 0 ? (
                        <OverlappingAvatars
                          userIds={info.memberFaces}
                          size={CHANNEL_INFO_MEMBER_FACE_SIZE}
                          overlap={CHANNEL_INFO_MEMBER_FACE_OVERLAP}
                          self={self}
                        />
                      ) : (
                        rowIcon(Users)
                      )
                    }
                    label={info.membersLabel}
                    caption
                    accessibilityLabel={`Members, ${info.membersLabel}`}
                    onPress={info.onOpenMembers}
                  />
                </ChannelInfoGroup>
              )}

              {/* What it holds; each list opens on its own screen, so only that one is loaded. */}
              <ChannelInfoGroup
                title={info.kind === 'channel' ? 'In this channel' : 'In this chat'}
              >
                {info.contentRows.map(id => (
                  <ChannelInfoRow
                    key={id}
                    leading={rowIcon(CONTENT_ROWS[id].icon)}
                    label={CONTENT_ROWS[id].label}
                    onPress={() => info.onOpenContent(id)}
                  />
                ))}
              </ChannelInfoGroup>
            </View>

            {/* Who made it and when, quietly, at the very end. */}
            {info.created === null || isDm ? null : (
              <Text
                className='text-center text-body-xs font-spaces-normal text-spaces-subtle'
                style={styles.meta}
              >
                {info.created}
              </Text>
            )}
          </View>
        </Animated.ScrollView>
      </BlurTarget>
      <GlassHeader reveal={reveal} backgroundColor={background}>
        <GlassHeader.Leading>
          <GlassIconButton accessibilityLabel='Back' onPress={() => router.back()}>
            <ChevronLeft size={ICON_SIZE.lg} color={glass.foreground} strokeWidth={2.2} />
          </GlassIconButton>
        </GlassHeader.Leading>
        <GlassHeader.Trailing>
          <DropdownMenu>
            <DropdownMenu.Trigger accessibilityLabel='More options'>
              <EllipsisVertical size={ICON_SIZE.lg} color={glass.foreground} strokeWidth={2.2} />
            </DropdownMenu.Trigger>
            <DropdownMenu.Content>
              {info.canStar ? (
                <DropdownMenu.Item
                  icon={info.isStarred ? StarOffGlyph : StarGlyph}
                  onSelect={info.onToggleStar}
                >
                  {info.isStarred ? 'Unstar' : 'Star'}
                </DropdownMenu.Item>
              ) : null}
              {info.section === null ? null : (
                <DropdownMenu.Item icon={LayersUpGlyph} onSelect={() => setOpenSheet('section')}>
                  Move to section
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Item icon={CopyGlyph} onSelect={info.onCopyId}>
                {info.kind === 'channel' ? 'Copy channel ID' : 'Copy chat ID'}
              </DropdownMenu.Item>
              <DropdownMenu.Item icon={SettingsGlyph} onSelect={info.onOpenSettings}>
                Settings
              </DropdownMenu.Item>
              {info.canPromoteToChannel ? (
                <DropdownMenu.Item icon={ArrowUpCircle} onSelect={() => setOpenSheet('promote')}>
                  Promote to channel
                </DropdownMenu.Item>
              ) : null}
              {info.canLeaveChannel ? (
                <>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item icon={SignOutGlyph} destructive onSelect={info.onLeave}>
                    Leave channel
                  </DropdownMenu.Item>
                </>
              ) : null}
            </DropdownMenu.Content>
          </DropdownMenu>
        </GlassHeader.Trailing>
      </GlassHeader>

      {/* Content too, for the glass over it: the menu blurs the face and name behind it. */}
      <BlurTarget pointerEvents='box-none' style={StyleSheet.absoluteFill}>
        <ChannelInfoIdentity
          kind={info.kind}
          name={info.name}
          subtitle={info.subtitle}
          subtitleKey='about'
          description={info.description}
          onDescriptionHeight={setDescriptionHeight}
          isPrivateChannel={info.isPrivateChannel}
          dmUserId={info.dmUserId}
          isOnline={info.isOnline}
          color={foreground}
          progress={faceOpen}
          overscroll={overscroll}
          onOpenAvatar={info.onOpenAvatar}
        />
      </BlurTarget>

      {openSheet === 'call' ? (
        <CallTray
          conversationName={conversationTitle(info.name, info.kind, info.isPrivateChannel)}
          isDm={isDm}
          onConversationCall={info.onCall}
          onClosed={() => setOpenSheet(null)}
        />
      ) : null}
      <AddPeopleTray
        open={openSheet === 'add'}
        onOpenChange={open => {
          if (!open) setOpenSheet(null);
        }}
        channelId={channelId}
        conversationName={conversationTitle(info.name, info.kind, info.isPrivateChannel)}
      />
      <PromoteToChannelSheet
        isOpen={openSheet === 'promote'}
        onClose={() => setOpenSheet(null)}
        channelId={channelId}
      />
      {info.section === null ? null : (
        <ChannelSectionTray
          open={openSheet === 'section'}
          channelName={info.name}
          sections={info.sections}
          currentSectionId={info.currentSectionId}
          onChoose={info.onMoveToSection}
          onClose={() => setOpenSheet(null)}
        />
      )}
    </View>
  );
}

const IS_IOS = Platform.OS === 'ios';
/** A drag let go slower than this (px/ms) has no momentum to wait for. */
const SNAP_STILL_VELOCITY = 0.05;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  actions: {
    zIndex: 1,
    paddingHorizontal: CHANNEL_INFO_ACTIONS_INSET_X,
    columnGap: CHANNEL_INFO_ACTION_GAP,
  },
  cards: { paddingHorizontal: CHANNEL_INFO_CARD_INSET_X },
  meta: { marginTop: CHANNEL_INFO_GROUP_GAP, paddingHorizontal: CHANNEL_INFO_CARD_INSET_X },
});
