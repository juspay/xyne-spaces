import { NotificationLevel } from '@xyne/shared';
import type { ComponentType, ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { ThreadsIcon } from '@/src/features/bottom-navigation/icons';
import { PillTabs } from '@/src/features/calls/components/pill-tabs';
import {
  nextChannelOverrideLevel,
  resolveChannelNotificationViewState,
} from '@/src/features/chat/channel-settings/channel-notifications';
import { useGetChannelUserStatus } from '@/src/hooks/useChannels';
import { useGlobalNotificationSettings } from '@/src/hooks/useGlobalNotificationSettings';
import { useQuery } from '@/src/hooks/useQuery';
import { useZero } from '@/src/hooks/useZero';
import { AtGlyph, ComputerGlyph, SmartphoneGlyph, type GlyphProps } from '@/src/ui/icons';
import { Switch } from '@/src/ui/switch';
import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';

import { CHANNEL_INFO_ROW_ICON_SIZE } from '../../constants/channel-info';
import { colorOf } from '../../model/token-color';
import { ChannelInfoGroup } from '../channel-info/channel-info-group';
import { SETTINGS_TEXT_INSET, SettingsRow } from './settings-row';

const LEVEL_OPTIONS = [
  { value: NotificationLevel.ALL, label: 'Everything' },
  { value: NotificationLevel.MENTIONS_ONLY, label: 'Mentions only' },
] as const;

type Device = 'desktop' | 'mobile';

type NotificationsGroupProps = {
  channelId: string;
  isDM: boolean;
  isGroupDM: boolean;
};

/**
 * Where this conversation's notifications go and what they're for: a switch
 * a device, with, in a channel or group, whether it hears everything or only
 * mentions; then thread replies and @channel. The same settings the classic
 * card writes, drawn as the info screen's card.
 */
export function NotificationsGroup({
  channelId,
  isDM,
  isGroupDM,
}: NotificationsGroupProps): ReactElement {
  const zero = useZero();
  const foreground = colorOf(useCSSVariable(cssVar('foreground')));
  const global = useGlobalNotificationSettings();
  const statusFromHook = useGetChannelUserStatus(channelId);
  const [statusFromQuery, statusDetails] = useQuery(queries.getChannelUserStatus({ channelId }), {
    enabled: statusFromHook === undefined && Boolean(channelId),
  });

  const stored = statusFromHook ?? statusFromQuery ?? null;
  const isReady = statusFromHook !== undefined || statusDetails.type !== 'unknown';

  const {
    desktopEnabled,
    mobileEnabled,
    pickedDesktopLevel,
    pickedMobileLevel,
    displayedThreadReply,
    displayedChannelWideMentions,
    splitDeliveryHint,
  } = resolveChannelNotificationViewState({ isGroupDM, stored, global });

  if (!stored && isReady) {
    return (
      <ChannelInfoGroup title='Notifications'>
        <Text
          key='join'
          className='text-body-sm font-spaces-normal text-spaces-muted'
          style={styles.note}
        >
          Join this channel to manage notification settings.
        </Text>
      </ChannelInfoGroup>
    );
  }

  const deliversAnywhere = desktopEnabled || mobileEnabled;
  const withHint = (text: string): string =>
    splitDeliveryHint ? `${text} · ${splitDeliveryHint}` : text;

  const setLevel = (device: Device, level: NotificationLevel | null): void => {
    void zero.mutate(
      mutators.notificationSettings.setChannelNotificationLevel({
        channelId,
        ...(device === 'desktop'
          ? { desktopNotificationLevel: level }
          : { mobileNotificationLevel: level }),
        timestamp: Date.now(),
      }),
    );
  };

  const setFlag = (
    field: 'threadReplyNotificationsEnabled' | 'channelWideMentionsEnabled',
    on: boolean,
  ): void => {
    void zero.mutate(
      mutators.notificationSettings.setChannelNotificationLevel({
        channelId,
        [field]: on,
        timestamp: Date.now(),
      }),
    );
  };

  const icon = (glyph: ComponentType<GlyphProps>): ReactElement => {
    const Glyph = glyph;
    return <Glyph size={CHANNEL_INFO_ROW_ICON_SIZE} color={foreground} />;
  };

  const device = (
    which: Device,
    label: string,
    description: string,
    glyph: ComponentType<GlyphProps>,
    enabled: boolean,
    level: NotificationLevel,
  ): ReactElement => (
    <View key={which}>
      <SettingsRow
        leading={icon(glyph)}
        label={label}
        description={description}
        trailing={
          <Switch
            value={enabled}
            disabled={!isReady}
            accessibilityLabel={`${label} notifications`}
            onValueChange={on => setLevel(which, nextChannelOverrideLevel(on))}
          />
        }
      />
      {/* What the device hears, under its switch while it's on; a DM is all mentions. */}
      {!isDM && enabled ? (
        <View style={styles.levels}>
          <PillTabs
            options={LEVEL_OPTIONS}
            value={level}
            onValueChange={next => setLevel(which, next)}
            accessibilityLabel={`${label} notifications`}
            capsuleClassName='bg-spaces-surface'
          />
        </View>
      ) : null}
    </View>
  );

  return (
    <ChannelInfoGroup title='Notifications' dividerInset={SETTINGS_TEXT_INSET}>
      {device(
        'desktop',
        'Desktop',
        'Notifications on your computer',
        ComputerGlyph,
        desktopEnabled,
        pickedDesktopLevel,
      )}
      {device(
        'mobile',
        'Mobile',
        'Notifications on this device',
        SmartphoneGlyph,
        mobileEnabled,
        pickedMobileLevel,
      )}
      {isDM ? null : (
        <SettingsRow
          key='threads'
          leading={
            <ThreadsIcon
              width={CHANNEL_INFO_ROW_ICON_SIZE}
              height={CHANNEL_INFO_ROW_ICON_SIZE}
              color={foreground}
              strokeWidth={1.5}
            />
          }
          label='Thread replies'
          description={withHint('Replies in threads you follow')}
          trailing={
            <Switch
              value={displayedThreadReply}
              disabled={!isReady || !deliversAnywhere}
              accessibilityLabel='Thread replies'
              onValueChange={on => setFlag('threadReplyNotificationsEnabled', on)}
            />
          }
        />
      )}
      {isDM ? null : (
        <SettingsRow
          key='mentions'
          leading={icon(AtGlyph)}
          label='@channel and @here'
          description={withHint('Notify when @channel or @here is used')}
          trailing={
            <Switch
              value={displayedChannelWideMentions}
              disabled={!isReady || !deliversAnywhere}
              accessibilityLabel='@channel and @here'
              onValueChange={on => setFlag('channelWideMentionsEnabled', on)}
            />
          }
        />
      )}
    </ChannelInfoGroup>
  );
}

const styles = StyleSheet.create({
  levels: { paddingLeft: SETTINGS_TEXT_INSET, paddingBottom: 12 },
  note: { paddingHorizontal: 18, paddingVertical: 14 },
});
