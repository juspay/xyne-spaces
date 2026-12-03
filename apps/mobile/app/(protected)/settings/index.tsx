import { useMemo, type ReactElement } from 'react';
import * as Clipboard from 'expo-clipboard';
import { Stack, useRouter, type Href } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  BatteryMedium,
  Bell,
  Camera,
  ChevronLeft,
  Copy,
  EllipsisVertical,
  FlaskConical,
  LogOut,
  MessageCircle,
  Palette,
  Signal,
  SmilePlus,
  UserCheck,
  UserPlus,
  UserRound,
  Vibrate,
  X,
} from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';

import Avatar from '@/src/components/ui/avatar';
import { PresenceDot } from '@/src/components/ui/presence-dot';
import { haptics } from '@/src/utils/haptics';
import { ReactionEmojiDisplay } from '@/src/components/chat/message/reactions/reaction-emoji-display';
import { IS_COMMUNITY_APP } from '@/src/config';
import { useAuth } from '@/src/contexts/AuthContext';
import { FLAG_KEYS } from '@/src/flags';
import { useClearOwnStatus } from '@/src/hooks/useClearOwnStatus';
import { useQuery } from '@/src/hooks/useQuery';
import { useUserPresence } from '@/src/hooks/usePresence';
import { useUser } from '@/src/hooks/useUsers';
import { setSetting, useSetting } from '@/src/machines/settingsMachine';
import { Switch } from '@/src/components/ui/switch';
import { queries } from '@/src/zero/queries';
import {
  getActiveUserStatusContent,
  getActiveUserStatusEmoji,
  hasActiveCustomStatus,
} from '@/src/utils/statusUtils';
import { showMessageToast } from '@/src/utils/toast';
import { APP_VERSION_LABEL } from '@/src/utils/appVersion';
import { cssVar, useThemeMode } from '@/src/design-system';
import {
  SETTINGS_AVATAR_SIZE,
  SETTINGS_AVATAR_TOP,
  SETTINGS_FOOTER_TEXT_SIZE,
  SETTINGS_NAME_LINE_HEIGHT,
  SETTINGS_NAME_SIZE,
  SETTINGS_NAME_TOP,
  SETTINGS_PAGE_PADDING_X,
  SETTINGS_PAGE_TOP,
  SETTINGS_PROFILE_HEIGHT,
  SETTINGS_PROFILE_SUBTITLE_SIZE,
} from '@/src/features/settings/constants';
import { SettingsCard, SettingsIconTile, SettingsRow } from '@/src/features/settings/settings-list';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { DropdownMenu } from '@/src/ui/dropdown-menu';
import { GlassIconButton } from '@/src/ui/glass-button';
import { GlassHeader, useGlassHeaderHeight, useGlassHeaderReveal } from '@/src/ui/glass-header';

import { formatDateTime, resolveAssignmentUnavailableUntil } from './utils';

export default function AccountSettingsScreen(): ReactElement {
  const router = useRouter();
  const clearOwnStatus = useClearOwnStatus();
  const { user, signOut } = useAuth();
  const userId = user?.user_id ?? '';
  const userData = useUser(userId);
  const [usersWithPresence] = useQuery(queries.getUsers());
  const { isOnline } = useUserPresence(userId);
  const selectedTheme = useThemeMode();

  const hasCustomStatus = hasActiveCustomStatus(userData);
  const statusEmoji = getActiveUserStatusEmoji(userData);
  const statusContent = getActiveUserStatusContent(userData);
  const themeLabel = selectedTheme.charAt(0).toUpperCase() + selectedTheme.slice(1);
  const hapticsEnabled = useSetting('appearance.haptics');
  // Hide the row when this build has no flags to toggle.
  const showBetaSettings = FLAG_KEYS.length > 0;

  const handleHapticsToggle = (next: boolean): void => {
    setSetting('appearance.haptics', next);
    // The Switch fires its own haptic before calling this, so when enabling it
    // fired while the setting was still off and was swallowed by the gate.
    // Confirm explicitly, otherwise turning haptics on produces no feedback at
    // the one moment the user expects it. Disabling needs no such handling —
    // its haptic already landed before the setting flipped.
    if (next) {
      void haptics.toggleOn();
    }
  };

  const userWithPresence = useMemo(
    () => usersWithPresence.find(candidate => candidate.id === userId),
    [usersWithPresence, userId],
  );
  const assignmentUnavailableUntil = resolveAssignmentUnavailableUntil(
    userData?.assignmentUnavailableUntil,
    userWithPresence?.assignmentUnavailableUntil,
    userWithPresence?.presenceStatus?.assignmentUnavailableUntil,
  );
  const assignmentAvailabilityLabel = assignmentUnavailableUntil
    ? `Paused until ${formatDateTime(assignmentUnavailableUntil)}`
    : 'Available for ticket assignment';

  const clearStatus = (): void => {
    clearOwnStatus();
    showMessageToast('Status cleared', 'success');
  };

  const insets = useSafeAreaInsets();
  const headerHeight = useGlassHeaderHeight();
  const { reveal, onScroll, setRevealOffset } = useGlassHeaderReveal();
  const background = useCSSVariable(cssVar('grouped-background')) as string;
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const muted = useCSSVariable(cssVar('muted')) as string;

  const signOutWithWarning = (): void => {
    // Sign-out is destructive and has no confirmation step, so it gets
    // the heavier warning haptic rather than a plain tap.
    void haptics.warning();
    void signOut();
  };

  const copyEmail = async (): Promise<void> => {
    const email = user?.email?.trim();
    if (!email) return;

    try {
      await Clipboard.setStringAsync(email);
      showMessageToast(`Copied ${email}`, 'success');
    } catch {
      showMessageToast('Unable to copy email', 'error');
    }
  };

  // Community app only; and only org owners/admins can list or review join requests server-side.
  const canReviewJoinRequests =
    IS_COMMUNITY_APP && (user?.orgRole === 'OWNER' || user?.orgRole === 'ADMIN');

  const name = userData?.name ?? user?.name ?? 'User';

  return (
    <View style={{ flex: 1, backgroundColor: background }}>
      <Stack.Screen
        options={{ headerShown: false, contentStyle: { backgroundColor: background } }}
      />

      {/* The header blurs the list, so the list sits in a target and the header outside it. */}
      <BlurTarget style={{ flex: 1 }}>
        <Animated.ScrollView
          onScroll={onScroll}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingTop: insets.top + SETTINGS_PAGE_TOP,
            paddingHorizontal: SETTINGS_PAGE_PADDING_X,
            paddingBottom: insets.bottom + 16,
          }}
        >
          {/* The avatar starts between the header's buttons; they float over the page. */}
          <View style={styles.profile}>
            <Pressable
              onPress={() => router.push('/settings/profile-photo' as Href)}
              accessibilityRole='button'
              accessibilityLabel='Preview profile photo'
              className='rounded-full active:opacity-80'
              style={styles.avatar}
            >
              <Avatar userIds={userId ? [userId] : []} size={SETTINGS_AVATAR_SIZE} />
              {/* 1px in, the 24px dot centres on the circle's rim at 45°. */}
              {userId ? (
                <PresenceDot
                  userId={userId}
                  className='bottom-px right-px size-6 border-[3px] border-spaces-grouped-background'
                />
              ) : null}
            </Pressable>
            <View
              style={styles.nameRow}
              onLayout={event => {
                // The title comes into the header as the name slides under the bar.
                const nameTop = insets.top + SETTINGS_PAGE_TOP + event.nativeEvent.layout.y;
                setRevealOffset(nameTop - headerHeight);
              }}
            >
              <Text numberOfLines={1} style={[styles.name, { color: foreground }]}>
                {name}
              </Text>
              {hasCustomStatus && statusEmoji ? (
                <View
                  accessibilityRole='text'
                  accessibilityLabel={`Status: ${statusContent || 'Status set'}`}
                >
                  <ReactionEmojiDisplay emojiName={statusEmoji} size={18} />
                </View>
              ) : null}
            </View>
            {user?.email ? (
              <Pressable
                onPress={() => {
                  void copyEmail();
                }}
                accessibilityRole='button'
                accessibilityLabel={`Copy email ${user.email}`}
                hitSlop={8}
                className='active:opacity-60'
              >
                <Text numberOfLines={1} style={[styles.email, { color: muted }]}>
                  {user.email}
                </Text>
              </Pressable>
            ) : null}
          </View>

          <SettingsCard>
            <SettingsRow
              leading={<SettingsIconTile icon={UserRound} color='blue' />}
              title='Account'
              subtitle='Display name, phone, birthday'
              onPress={() => router.push('/profile')}
            />
            <SettingsRow
              leading={
                hasCustomStatus && statusEmoji ? (
                  <ReactionEmojiDisplay emojiName={statusEmoji} size={22} />
                ) : (
                  <SettingsIconTile icon={SmilePlus} color='orange' />
                )
              }
              title={hasCustomStatus ? statusContent || 'Status set' : 'Set status'}
              subtitle={
                hasCustomStatus ? 'Tap to update your status' : 'Let people know what you’re doing'
              }
              onPress={() => router.push('/settings/status' as Href)}
              trailing={
                hasCustomStatus ? (
                  <Pressable
                    onPress={event => {
                      event.stopPropagation();
                      clearStatus();
                    }}
                    accessibilityRole='button'
                    accessibilityLabel='Remove status'
                    hitSlop={10}
                    className='rounded-full p-1.5 active:opacity-60'
                  >
                    <X size={18} color={muted} />
                  </Pressable>
                ) : null
              }
            />
            <SettingsRow
              leading={<SettingsIconTile icon={Signal} color='green' />}
              title='Online status'
              subtitle={isOnline ? 'Active' : 'Inactive'}
              onPress={() => router.push('/settings/online-status' as Href)}
            />
            <SettingsRow
              leading={<SettingsIconTile icon={UserCheck} color='cyan' />}
              title='Availability'
              subtitle={assignmentAvailabilityLabel}
              onPress={() => router.push('/settings/availability' as Href)}
            />
          </SettingsCard>

          <SettingsCard>
            <SettingsRow
              leading={<SettingsIconTile icon={Palette} color='purple' />}
              title='Theme'
              subtitle={themeLabel}
              onPress={() => router.push('/settings/theme' as Href)}
            />
            <SettingsRow
              leading={<SettingsIconTile icon={MessageCircle} color='blueDeep' />}
              title='Chat bubble'
              subtitle='Colour of your messages'
              onPress={() => router.push('/settings/chat-theme/chat-bubble')}
            />
            <SettingsRow
              leading={<SettingsIconTile icon={Bell} color='red' />}
              title='Notifications'
              subtitle='Preferences, sound, pause'
              onPress={() => router.push('/settings/notifications')}
            />
            <SettingsRow
              leading={<SettingsIconTile icon={Vibrate} color='orangeDeep' />}
              title='Haptic feedback'
              onPress={() => handleHapticsToggle(!hapticsEnabled)}
              trailing={
                <Switch isSelected={hapticsEnabled} onSelectedChange={handleHapticsToggle} />
              }
            />
            <SettingsRow
              leading={<SettingsIconTile icon={BatteryMedium} color='orange' />}
              title='Power saving'
              subtitle='Blur and liquid glass'
              onPress={() => router.push('/settings/power-saving' as Href)}
            />
          </SettingsCard>

          {showBetaSettings || canReviewJoinRequests ? (
            <SettingsCard>
              {showBetaSettings ? (
                <SettingsRow
                  leading={<SettingsIconTile icon={FlaskConical} color='gray' />}
                  title='Beta'
                  subtitle='Try unfinished features'
                  onPress={() => router.push('/settings/beta')}
                />
              ) : null}
              {canReviewJoinRequests ? (
                <SettingsRow
                  leading={<SettingsIconTile icon={UserPlus} color='green' />}
                  title='Workspace join requests'
                  onPress={() => router.push('/settings/join-requests' as Href)}
                />
              ) : null}
            </SettingsCard>
          ) : null}

          <SettingsCard>
            <SettingsRow
              leading={<SettingsIconTile icon={LogOut} color='red' />}
              title='Sign out'
              destructive
              onPress={signOutWithWarning}
            />
          </SettingsCard>

          {APP_VERSION_LABEL ? (
            <Text style={[styles.footer, { color: muted }]}>App Version {APP_VERSION_LABEL}</Text>
          ) : null}
        </Animated.ScrollView>
      </BlurTarget>

      <GlassHeader reveal={reveal} backgroundColor={background}>
        <GlassHeader.Leading>
          <GlassIconButton accessibilityLabel='Back' onPress={() => router.back()}>
            <ChevronLeft size={24} color={foreground} strokeWidth={2.2} />
          </GlassIconButton>
        </GlassHeader.Leading>
        <GlassHeader.Title>Settings</GlassHeader.Title>
        <GlassHeader.Trailing>
          <DropdownMenu>
            <DropdownMenu.Trigger accessibilityLabel='More options'>
              <EllipsisVertical size={22} color={foreground} strokeWidth={2.2} />
            </DropdownMenu.Trigger>
            <DropdownMenu.Content>
              {user?.email ? (
                <DropdownMenu.Item icon={Copy} onSelect={() => void copyEmail()}>
                  Copy email
                </DropdownMenu.Item>
              ) : null}
              <DropdownMenu.Item
                icon={Camera}
                onSelect={() => router.push('/settings/profile-photo' as Href)}
              >
                Profile photo
              </DropdownMenu.Item>
              <DropdownMenu.Separator />
              <DropdownMenu.Item icon={LogOut} destructive onSelect={signOutWithWarning}>
                Sign out
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu>
        </GlassHeader.Trailing>
      </GlassHeader>
    </View>
  );
}

const styles = StyleSheet.create({
  profile: {
    height: SETTINGS_PROFILE_HEIGHT,
    alignItems: 'center',
  },
  avatar: {
    marginTop: SETTINGS_AVATAR_TOP,
  },
  nameRow: {
    marginTop: SETTINGS_NAME_TOP - SETTINGS_AVATAR_TOP - SETTINGS_AVATAR_SIZE,
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
  },
  name: {
    flexShrink: 1,
    fontSize: SETTINGS_NAME_SIZE,
    lineHeight: SETTINGS_NAME_LINE_HEIGHT,
    fontWeight: '500',
    textAlign: 'center',
  },
  email: {
    fontSize: SETTINGS_PROFILE_SUBTITLE_SIZE,
    textAlign: 'center',
  },
  footer: {
    paddingHorizontal: 21,
    paddingVertical: 10,
    fontSize: SETTINGS_FOOTER_TEXT_SIZE,
    textAlign: 'center',
  },
});
