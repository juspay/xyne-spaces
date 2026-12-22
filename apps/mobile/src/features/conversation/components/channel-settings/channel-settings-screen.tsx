import {
  ChannelAddUserPolicy,
  ChannelRole,
  ChannelScopeType,
  ChannelVisibility,
} from '@xyne/shared';
import * as Clipboard from 'expo-clipboard';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft, Globe } from 'lucide-react-native';
import { useMemo, useRef, useState, type ReactElement } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import { useAuthContextValues } from '@/src/contexts/AuthContext';
import { PillTabs } from '@/src/features/calls/components/pill-tabs';
import { useCachedQuery } from '@/src/hooks/useCachedQuery';
import { useVisibleChannelById } from '@/src/hooks/useChannels';
import { useUsers } from '@/src/hooks/useUsers';
import { useZero } from '@/src/hooks/useZero';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { Dialog } from '@/src/ui/dialog';
import { GlassIconButton, useGlassColors } from '@/src/ui/glass-button';
import { GlassHeader, useGlassHeaderHeight, useGlassHeaderReveal } from '@/src/ui/glass-header';
import {
  ArchiveGlyph,
  ArchiveRestoreGlyph,
  CopyGlyph,
  MailGlyph,
  UserCogGlyph,
} from '@/src/ui/icons';
import { haptics } from '@/src/utils/haptics';
import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';

import {
  CHANNEL_INFO_CARD_INSET_X,
  CHANNEL_INFO_PADDING_BOTTOM,
  CHANNEL_INFO_ROW_ICON_SIZE,
} from '../../constants/channel-info';
import { colorOf } from '../../model/token-color';
import { ChannelInfoGroup } from '../channel-info/channel-info-group';
import { NotificationsGroup } from './notifications-group';
import { SETTINGS_TEXT_INSET, SettingsFootnote, SettingsRow } from './settings-row';

const POLICY_OPTIONS = [
  { value: ChannelAddUserPolicy.EVERYONE, label: 'Everyone' },
  { value: ChannelAddUserPolicy.ADMINS_ONLY, label: 'Admins only' },
] as const;

type ArchiveStep = 'archive' | 'unarchive';

/** What the archive dialog says, for each way it can go. */
const ARCHIVE_COPY = {
  archive: {
    action: 'Archive',
    description:
      'The channel will be hidden from the sidebar, but its contents will still be browsable and searchable.',
    tone: 'destructive',
  },
  unarchive: {
    action: 'Unarchive',
    description: 'The channel will be restored and members will be able to send messages again.',
    tone: 'accent',
  },
} as const satisfies Record<
  ArchiveStep,
  { action: string; description: string; tone: 'accent' | 'destructive' }
>;

/** Lucide's icons, drawn at the glyphs' weight so they sit with them. */
const LUCIDE_STROKE = 1.5;

/**
 * A conversation's settings, opened from its info screen's more menu: the
 * info screen's grey with white cards, under a glass header of back and the
 * title. Notifications for everyone; for a channel, who may add people,
 * copying the members, making it public and archiving it.
 */
export function ChannelSettingsScreen(): ReactElement {
  const { channelId = '' } = useLocalSearchParams<{ channelId: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const zero = useZero();
  const glass = useGlassColors();
  const background = useCSSVariable(cssVar('background-secondary')) as string;
  const foreground = colorOf(useCSSVariable(cssVar('foreground')));
  const danger = colorOf(useCSSVariable(cssVar('danger')));
  const headerHeight = useGlassHeaderHeight();
  const { reveal, onScroll } = useGlassHeaderReveal(0);

  const channel = useVisibleChannelById(channelId);
  const { userID: currentUserId } = useAuthContextValues();
  const [participants] = useCachedQuery(queries.channelParticipants({ channelId }));
  const allUsers = useUsers();

  const usersById = useMemo(() => {
    const map = new Map<string, { name: string; email: string }>();
    for (const user of allUsers) map.set(user.id, { name: user.name, email: user.email ?? '' });
    return map;
  }, [allUsers]);

  const isAdmin =
    participants?.some(p => p.userId === currentUserId && p.role === ChannelRole.ADMIN) ?? false;
  const isChannel = channel?.scopeType === ChannelScopeType.DEFAULT;
  const isDM = channel?.scopeType === ChannelScopeType.DM;
  const isGroupDM = channel?.scopeType === ChannelScopeType.GROUP_DM;
  const isPrivate = channel?.visibility === ChannelVisibility.PRIVATE;
  const isArchived = !!channel?.isArchived;
  const name = channel?.name ?? '';

  const storedPolicy = channel?.channelStats?.addUserPolicy ?? ChannelAddUserPolicy.EVERYONE;
  const [policy, setPolicy] = useState<ChannelAddUserPolicy>(storedPolicy);

  const changePolicy = (next: ChannelAddUserPolicy): void => {
    if (!isAdmin || next === policy) return;
    const previous = policy;
    setPolicy(next);
    try {
      zero.mutate(mutators.channel.updateAddUserPolicy({ channelId, policy: next }));
    } catch {
      setPolicy(previous);
    }
  };

  const copyMembers = async (field: 'name' | 'email'): Promise<void> => {
    const values = (participants ?? [])
      .map(p => usersById.get(p.userId)?.[field])
      .filter((value): value is string => !!value)
      .join(', ');
    if (!values) return;
    await Clipboard.setStringAsync(values);
    void haptics.success();
  };

  const confirm = (
    title: string,
    message: string,
    action: { label: string; destructive?: boolean; run: () => void },
  ): void => {
    void haptics.warning();
    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: action.label,
        ...(action.destructive ? { style: 'destructive' as const } : {}),
        onPress: (): void => {
          action.run();
          void haptics.success();
        },
      },
    ]);
  };

  const makePublic = (): void =>
    confirm(
      `Make #${name} public?`,
      'Anyone in your workspace will be able to find and join this channel.',
      {
        label: 'Make public',
        run: () => void zero.mutate(mutators.channel.makeChannelPublic({ channelId })),
      },
    );

  // Archiving and unarchiving confirm in the app's own dialog. The screen goes
  // back once the dialog has closed, so the two don't animate over each other.
  // Which of the two it asks stays set while it closes, so its words don't
  // change on the way out.
  const [archiveStep, setArchiveStep] = useState<ArchiveStep>('archive');
  const [isArchiveOpen, setArchiveOpen] = useState(false);
  const confirmed = useRef(false);
  const askArchive = (step: ArchiveStep): void => {
    void haptics.warning();
    confirmed.current = false;
    setArchiveStep(step);
    setArchiveOpen(true);
  };
  const confirmArchiveStep = (): void => {
    void zero.mutate(
      archiveStep === 'archive'
        ? mutators.channel.archiveChannel({ channelId })
        : mutators.channel.unarchiveChannel({ channelId }),
    );
    void haptics.success();
    confirmed.current = true;
    setArchiveOpen(false);
  };
  const archiveCopy = ARCHIVE_COPY[archiveStep];

  const lucide = (icon: typeof Globe, color = foreground): ReactElement => {
    const Icon = icon;
    return <Icon size={CHANNEL_INFO_ROW_ICON_SIZE} color={color} strokeWidth={LUCIDE_STROKE} />;
  };
  const iconSize = CHANNEL_INFO_ROW_ICON_SIZE;

  return (
    <View style={[styles.fill, { backgroundColor: background }]}>
      {/* The header frosts the content, so the content sits in a target and the header outside it. */}
      <BlurTarget style={styles.fill}>
        <Animated.ScrollView
          onScroll={onScroll}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingTop: headerHeight,
            paddingHorizontal: CHANNEL_INFO_CARD_INSET_X,
            paddingBottom: CHANNEL_INFO_PADDING_BOTTOM + insets.bottom,
          }}
        >
          <NotificationsGroup channelId={channelId} isDM={isDM} isGroupDM={isGroupDM} />

          {isChannel ? (
            <>
              <ChannelInfoGroup title='Permissions'>
                <View key='policy'>
                  <SettingsRow
                    leading={<UserCogGlyph size={iconSize} color={foreground} />}
                    label='Who can add users'
                    {...(isAdmin ? {} : { value: policyLabel(policy) })}
                  />
                  {isAdmin ? (
                    <View style={styles.underRow}>
                      <PillTabs
                        options={POLICY_OPTIONS}
                        value={policy}
                        onValueChange={changePolicy}
                        accessibilityLabel='Who can add users'
                        capsuleClassName='bg-spaces-surface'
                      />
                    </View>
                  ) : null}
                </View>
              </ChannelInfoGroup>
              {isAdmin ? null : (
                <SettingsFootnote>
                  Only channel admins can change who is allowed to add users.
                </SettingsFootnote>
              )}

              <ChannelInfoGroup title='Members' dividerInset={SETTINGS_TEXT_INSET}>
                <SettingsRow
                  key='names'
                  leading={<CopyGlyph size={iconSize} color={foreground} />}
                  label='Copy member names'
                  onPress={() => void copyMembers('name')}
                />
                <SettingsRow
                  key='emails'
                  leading={<MailGlyph size={iconSize} color={foreground} />}
                  label='Copy member email addresses'
                  onPress={() => void copyMembers('email')}
                />
              </ChannelInfoGroup>

              {isPrivate ? (
                <>
                  <ChannelInfoGroup title='Visibility'>
                    <SettingsRow
                      key='public'
                      leading={lucide(Globe)}
                      label='Change to public channel'
                      {...(isAdmin ? { onPress: makePublic } : {})}
                    />
                  </ChannelInfoGroup>
                  <SettingsFootnote>
                    {isAdmin
                      ? 'Anyone in your workspace will be able to find and join this channel.'
                      : "You don't have permission to change this channel to public."}
                  </SettingsFootnote>
                </>
              ) : null}

              {isAdmin ? (
                <>
                  <ChannelInfoGroup style={styles.lastCard}>
                    {isArchived ? (
                      <SettingsRow
                        key='unarchive'
                        leading={<ArchiveRestoreGlyph size={iconSize} color={foreground} />}
                        label='Unarchive channel'
                        onPress={() => askArchive('unarchive')}
                      />
                    ) : (
                      <SettingsRow
                        key='archive'
                        leading={<ArchiveGlyph size={iconSize} color={danger} />}
                        label='Archive channel'
                        destructive
                        onPress={() => askArchive('archive')}
                      />
                    )}
                  </ChannelInfoGroup>
                  <SettingsFootnote>
                    {isArchived
                      ? 'Restores the channel so members can send messages again.'
                      : 'Archived channels are hidden from the channel list but stay browsable and searchable. You can unarchive later.'}
                  </SettingsFootnote>
                </>
              ) : null}
            </>
          ) : null}
        </Animated.ScrollView>
      </BlurTarget>

      <GlassHeader reveal={reveal} backgroundColor={background}>
        <GlassHeader.Leading>
          <GlassIconButton accessibilityLabel='Back' onPress={() => router.back()}>
            <ChevronLeft size={ICON_SIZE.lg} color={glass.foreground} strokeWidth={2.2} />
          </GlassIconButton>
        </GlassHeader.Leading>
        <GlassHeader.Title alwaysVisible>Settings</GlassHeader.Title>
      </GlassHeader>

      <Dialog
        open={isArchiveOpen}
        onOpenChange={setArchiveOpen}
        onClosed={() => {
          if (confirmed.current) router.back();
        }}
        accessibilityLabel={`${archiveCopy.action} #${name}?`}
      >
        <Dialog.Title>{`${archiveCopy.action} #${name}?`}</Dialog.Title>
        <Dialog.Description>{archiveCopy.description}</Dialog.Description>
        <Dialog.Actions>
          <Dialog.Close>Cancel</Dialog.Close>
          <Dialog.Action tone={archiveCopy.tone} onPress={confirmArchiveStep}>
            {archiveCopy.action}
          </Dialog.Action>
        </Dialog.Actions>
      </Dialog>
    </View>
  );
}

function policyLabel(policy: ChannelAddUserPolicy): string {
  return POLICY_OPTIONS.find(option => option.value === policy)?.label ?? 'Everyone';
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  underRow: { paddingLeft: SETTINGS_TEXT_INSET, paddingBottom: 12 },
  // The archive card has no title, so it keeps a group's gap from the one above.
  lastCard: { marginTop: 20 },
});
