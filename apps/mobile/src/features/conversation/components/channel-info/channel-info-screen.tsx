import {
  ArrowUpCircle,
  Bell,
  BellOff,
  Bookmark,
  ChevronLeft,
  Clock,
  File,
  Info,
  NotebookText,
  Paperclip,
  Phone,
  Plus,
  Search,
  Settings,
  Star,
  Target,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react-native';
import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

// Deep imports, as the classic info screen does: the profile barrel drags in every sheet.
import { AddPeopleModal } from '@/src/components/profile/add-people-modal';
import { PromoteToChannelSheet } from '@/src/components/profile/promote-to-channel-sheet';
import { LayersIcon } from '@/src/features/bottom-navigation/icons';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { GlassIconButton, useGlassColors } from '@/src/ui/glass-button';
import { GlassHeader, useGlassHeaderHeight, useGlassHeaderReveal } from '@/src/ui/glass-header';
import { Switch } from '@/src/ui/switch';

import {
  CHANNEL_INFO_ACTION_GAP,
  CHANNEL_INFO_ACTION_ICON_SIZE,
  CHANNEL_INFO_ACTIONS_PADDING_TOP,
  CHANNEL_INFO_FACE_OVERLAP,
  CHANNEL_INFO_FACE_SIZE,
  CHANNEL_INFO_PADDING_BOTTOM,
  CHANNEL_INFO_PADDING_TOP,
  CHANNEL_INFO_PADDING_X,
  CHANNEL_INFO_ROW_ICON_SIZE,
} from '../../constants/channel-info';
import { useChannelInfo } from '../../hooks/use-channel-info';
import { useSelfFace } from '../../hooks/use-self-face';
import type { ChannelInfoActionId, ChannelInfoContentRowId } from '../../model/channel-info';
import { conversationTitle } from '../../model/conversation-title';
import { colorOf } from '../../model/token-color';
import { CallTray } from '../trays/call-tray';
import { ChannelInfoAction } from './channel-info-action';
import { ChannelInfoGroup } from './channel-info-group';
import { ChannelInfoIdentity } from './channel-info-identity';
import { ChannelInfoRow } from './channel-info-row';
import { ChannelSectionTray } from '../trays/channel-section-tray';
import { OverlappingAvatars } from '../overlapping-avatars';
import { PersonFace } from '../person-face';

const CONTENT_ROWS: Readonly<Record<ChannelInfoContentRowId, { label: string; icon: LucideIcon }>> =
  {
    files: { label: 'Files', icon: File },
    tickets: { label: 'Tickets', icon: Target },
    pinned: { label: 'Pinned', icon: Bookmark },
    canvas: { label: 'Canvases', icon: NotebookText },
    links: { label: 'Links', icon: Paperclip },
  };

type OpenSheet = 'add' | 'promote' | 'section' | 'call' | null;

/**
 * The redesigned conversation info (Figma "9 · Channel info"), opened from the
 * conversation title. Every destination and action of the classic screen is here:
 * Star and Section under "In your list", the classic About / Settings /
 * Promote rows with Leave in the last card. Figma draws a channel; a group
 * chat and a one-to-one chat use the same layout with what applies to them.
 */
export function ChannelInfoScreen(): ReactElement {
  const { channelId = '' } = useLocalSearchParams<{ channelId: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const info = useChannelInfo(channelId);
  const self = useSelfFace();
  const [openSheet, setOpenSheet] = useState<OpenSheet>(null);
  const foreground = colorOf(useCSSVariable('--color-spaces-foreground'));
  const background = useCSSVariable('--color-spaces-background') as string;
  const glass = useGlassColors();
  const isDm = info.kind === 'dm';
  // The glass header floats over the content; its title comes in once the name has gone under it.
  const headerHeight = useGlassHeaderHeight();
  const { reveal, onScroll, setRevealOffset } = useGlassHeaderReveal();

  const contentStyle = useMemo(
    () => [
      styles.content,
      {
        paddingTop: headerHeight + CHANNEL_INFO_PADDING_TOP,
        paddingBottom: CHANNEL_INFO_PADDING_BOTTOM + insets.bottom,
      },
    ],
    [headerHeight, insets.bottom],
  );

  const icon = (glyph: LucideIcon, color = foreground): ReactNode => {
    const Glyph = glyph;
    return <Glyph size={CHANNEL_INFO_ROW_ICON_SIZE} color={color} />;
  };

  const renderAction = (id: ChannelInfoActionId): ReactElement => {
    const size = CHANNEL_INFO_ACTION_ICON_SIZE;
    switch (id) {
      case 'search':
        return (
          <ChannelInfoAction
            key={id}
            icon={<Search size={size} color={foreground} />}
            label='Search'
            onPress={info.onSearch}
          />
        );
      case 'call':
        return (
          <ChannelInfoAction
            key={id}
            icon={<Phone size={size} color={foreground} />}
            label='Call'
            chevron
            onPress={() => setOpenSheet('call')}
          />
        );
      case 'mute':
        return (
          <ChannelInfoAction
            key={id}
            icon={
              info.isMuted ? (
                <BellOff size={size} color={foreground} />
              ) : (
                <Bell size={size} color={foreground} />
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
            icon={<Plus size={size} color={foreground} />}
            label='Add'
            onPress={() => setOpenSheet('add')}
          />
        );
    }
  };

  const membersLeading = isDm ? (
    info.dmUserId ? (
      <PersonFace userId={info.dmUserId} size={CHANNEL_INFO_FACE_SIZE} />
    ) : (
      icon(Users)
    )
  ) : info.memberFaces.length > 0 ? (
    <OverlappingAvatars
      userIds={info.memberFaces}
      size={CHANNEL_INFO_FACE_SIZE}
      overlap={CHANNEL_INFO_FACE_OVERLAP}
      self={self}
    />
  ) : (
    icon(Users)
  );

  return (
    <View className='flex-1 bg-spaces-background'>
      {/* The header blurs the content, so the content sits in a target and the header outside it. */}
      <BlurTarget style={styles.fill}>
        <Animated.ScrollView
          onScroll={onScroll}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={contentStyle}
        >
          <View
            onLayout={event => {
              const { y, height } = event.nativeEvent.layout;
              setRevealOffset(y + height - headerHeight);
            }}
          >
            <ChannelInfoIdentity
              kind={info.kind}
              name={info.name}
              subtitle={info.subtitle}
              description={info.description}
              isPrivateChannel={info.isPrivateChannel}
              dmUserId={info.dmUserId}
              isOnline={info.isOnline}
              dmStatusEmoji={info.dmStatusEmoji}
              dmStatusContent={info.dmStatusContent}
              color={foreground}
              onOpenAvatar={info.onOpenAvatar}
            />
          </View>

          <View className='flex-row' style={styles.actions}>
            {info.actions.map(renderAction)}
          </View>

          <ChannelInfoGroup title='In your list'>
            {info.canStar ? (
              <ChannelInfoRow
                leading={icon(Star)}
                label='Starred'
                trailing={
                  <Switch
                    size='compact'
                    offTrack='outline'
                    value={info.isStarred}
                    onValueChange={info.onToggleStar}
                    accessibilityLabel='Starred'
                  />
                }
              />
            ) : null}
            {info.section === null ? null : (
              <ChannelInfoRow
                leading={
                  <LayersIcon
                    width={CHANNEL_INFO_ROW_ICON_SIZE}
                    height={CHANNEL_INFO_ROW_ICON_SIZE}
                    color={foreground}
                  />
                }
                label='Section'
                value={info.section}
                onPress={() => setOpenSheet('section')}
              />
            )}
          </ChannelInfoGroup>

          <ChannelInfoGroup title={isDm ? 'Profile' : 'Members'}>
            <ChannelInfoRow
              leading={membersLeading}
              label={isDm ? info.name : info.membersLabel}
              caption={!isDm}
              accessibilityLabel={isDm ? `Profile, ${info.name}` : `Members, ${info.membersLabel}`}
              onPress={info.onOpenMembers}
            />
          </ChannelInfoGroup>

          <ChannelInfoGroup title={info.kind === 'channel' ? 'In this channel' : 'In this chat'}>
            {info.contentRows.map(id => (
              <ChannelInfoRow
                key={id}
                leading={icon(CONTENT_ROWS[id].icon)}
                label={CONTENT_ROWS[id].label}
                onPress={() => info.onOpenContent(id)}
              />
            ))}
          </ChannelInfoGroup>

          <ChannelInfoGroup title='About'>
            <ChannelInfoRow
              leading={icon(info.created === null || isDm ? Info : Clock)}
              label={info.created === null || isDm ? 'About' : info.created}
              accessibilityLabel={
                info.created === null || isDm ? 'About' : `About, ${info.created}`
              }
              onPress={info.onOpenAbout}
            />
            <ChannelInfoRow
              leading={icon(Settings)}
              label='Settings'
              onPress={info.onOpenSettings}
            />
            {info.canPromoteToChannel ? (
              <ChannelInfoRow
                leading={icon(ArrowUpCircle)}
                label='Promote to channel'
                onPress={() => setOpenSheet('promote')}
              />
            ) : null}
            {info.canLeaveChannel ? (
              <ChannelInfoRow
                leading={icon(X)}
                label='Leave channel'
                chevron={false}
                destructive
                onPress={info.onLeave}
              />
            ) : null}
          </ChannelInfoGroup>
        </Animated.ScrollView>
      </BlurTarget>

      <GlassHeader reveal={reveal} backgroundColor={background}>
        <GlassHeader.Leading>
          <GlassIconButton accessibilityLabel='Back' onPress={() => router.back()}>
            <ChevronLeft size={24} color={glass.foreground} strokeWidth={2.2} />
          </GlassIconButton>
        </GlassHeader.Leading>
        <GlassHeader.Title>{info.name}</GlassHeader.Title>
      </GlassHeader>

      {openSheet === 'call' ? (
        <CallTray
          conversationName={conversationTitle(info.name, info.kind, info.isPrivateChannel)}
          isDm={isDm}
          onConversationCall={info.onCall}
          onClosed={() => setOpenSheet(null)}
        />
      ) : null}
      <AddPeopleModal
        isOpen={openSheet === 'add'}
        onClose={() => setOpenSheet(null)}
        channelId={channelId}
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

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: CHANNEL_INFO_PADDING_X },
  actions: {
    paddingTop: CHANNEL_INFO_ACTIONS_PADDING_TOP,
    columnGap: CHANNEL_INFO_ACTION_GAP,
  },
});
