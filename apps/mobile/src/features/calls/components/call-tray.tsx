import * as Clipboard from 'expo-clipboard';
import { useRouter, type Href } from 'expo-router';
import { useMemo, useState, type ComponentType, type ReactElement, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar, useIsDark } from '@/src/design-system';
import { useAuth } from '@/src/contexts/AuthContext';
import { useQuery } from '@/src/hooks/useQuery';
import { useCurrentCallExternalId, useIsInCall } from '@/src/hooks/useRoomMachine';
import { useUser } from '@/src/hooks/useUsers';
import { callService } from '@/src/services/Call/callService';
import type { CallDisplayData } from '@/src/types/calls';
import { Avatar } from '@/src/ui';
import {
  ChevronLeftGlyph,
  LinkGlyph,
  MailGlyph,
  MessageGlyph,
  PencilGlyph,
  PhoneGlyph,
  RepeatGlyph,
  TrashGlyph,
  type GlyphProps,
} from '@/src/ui/icons';
import { Radio } from '@/src/ui/radio';
import { Switch } from '@/src/ui/switch';
import { toast } from '@/src/ui/toast';
import { Tray, useTray } from '@/src/ui/tray';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';
import { queries } from '@/src/zero/queries';
import { isScheduledCallJoinable } from '@/src/components/call-log/callHistoryItem.utils';

import { useNow } from '../hooks/use-now';
import { callTimeLabel, canManageCall, trayInvitees, type TrayInvitee } from '../model/call-tray';
import { parseRecurrenceRule, repeatLabel } from '../model/recurrence';
import { clockLabel } from '../model/schedule';
import { CallLeading } from './call-row';

/** "14:42", from epoch ms. */
const clockOf = (ms: number): string => {
  const date = new Date(ms);
  return clockLabel(date.getHours() * 60 + date.getMinutes());
};

const DETAILS_VIEW = 'details';
const CANCEL_VIEW = 'cancel';
const FACE = 32;

type CallTrayProps = {
  call: CallDisplayData | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

const DARK_BACKDROP_OPACITY = 0.6;

/**
 * A live or scheduled call, in a tray from the Calls screen: when, how it
 * repeats, who's invited, and what can be done with it. Join, Message and
 * the link for anyone; Edit, which opens the Schedule screen on it, and
 * Cancel for its organizer. Cancel turns the tray to a
 * confirm, asking for a call in a series whether to cancel just it or all of
 * them, as the web app does.
 */
export function CallTray({ call, open, onOpenChange }: CallTrayProps): ReactElement {
  const isDark = useIsDark();
  const pageColor = useCSSVariable(
    cssVar(isDark ? 'background' : 'background-secondary'),
  ) as string;

  return (
    <Tray.Root open={open} onOpenChange={onOpenChange} defaultView={DETAILS_VIEW}>
      <Tray.Content
        backgroundColor={pageColor}
        // A dark page is near black, so the usual dimming barely shows and the tray blends into it.
        {...(isDark ? { backdropOpacity: DARK_BACKDROP_OPACITY } : {})}
      >
        {/* Mounted per open, so a cancel left half-way doesn't greet the next call. */}
        {open && call ? <CallTrayViews call={call} /> : null}
      </Tray.Content>
    </Tray.Root>
  );
}

function CallTrayViews({ call }: { call: CallDisplayData }): ReactElement {
  const { user } = useAuth();
  const userId = user?.user_id as string | undefined;
  const [participants] = useQuery(queries.callParticipantsByCallId({ callId: call.id }));
  const [series] = useQuery(
    queries.recurringSeriesById({ seriesId: call.recurringSeriesId ?? '' }),
  );

  const invitees = useMemo(
    () => trayInvitees(participants ?? [], call.createdByUserId),
    [participants, call.createdByUserId],
  );
  const repeat = useMemo(
    () => (series ? parseRecurrenceRule(series.recurrenceRule, series.endsOn ?? null) : null),
    [series],
  );
  const start = new Date(call.startsAt ?? call.startedAt ?? Date.now());

  return (
    <Tray.Body>
      <Tray.View name={DETAILS_VIEW} style={{ flexShrink: 1 }}>
        <DetailsView
          call={call}
          invitees={invitees}
          repeatText={repeat ? repeatLabel(repeat, start) : null}
          manageable={canManageCall(call, userId)}
        />
      </Tray.View>
      <Tray.View name={CANCEL_VIEW} style={{ flexShrink: 1 }}>
        <CancelView call={call} inSeries={Boolean(series)} invitedCount={invitees.length - 1} />
      </Tray.View>
    </Tray.Body>
  );
}

function DetailsView({
  call,
  invitees,
  repeatText,
  manageable,
}: {
  call: CallDisplayData;
  invitees: TrayInvitee[];
  repeatText: string | null;
  manageable: boolean;
}): ReactElement {
  const router = useRouter();
  const { close, setView } = useTray();
  const isInCall = useIsInCall();
  const currentCallExternalId = useCurrentCallExternalId();
  const isOnThisCall = isInCall && currentCallExternalId === call.externalId;
  const danger = useCSSVariable(cssVar('danger')) as string;
  const nowMs = useNow(true);
  const now = useMemo(() => new Date(nowMs), [nowMs]);

  const live = call.isActive;
  // A DM or group DM is a channel too, but its people are listed one by one instead.
  const invitedChannel = call.isChannelCall ? call.channel : null;
  const joinable = live || isScheduledCallJoinable(call);
  const when = live
    ? `Live now · started ${clockOf(call.startedAt ?? nowMs)}`
    : call.startsAt
      ? callTimeLabel(call.startsAt, call.endsAt, now)
      : call.statusText;

  const afterClose = (go: () => void): void => {
    close();
    // The tray animates out first; the next screen then opens over the Calls screen.
    setTimeout(go, 250);
  };

  const join = (): void => {
    // On this very call, the button returns to it instead.
    if (isInCall && !isOnThisCall) {
      toast.warning({
        id: 'call-tray-busy',
        title: 'Already in a call',
        description: 'Leave it first.',
      });
      return;
    }
    afterClose(() =>
      router.push({
        pathname: '/native-call',
        params: { channelId: call.externalId, callType: call.callType, initiateCall: 'false' },
      }),
    );
  };

  const message = (): void => {
    if (!call.channelId) return;
    const channelId = call.channelId;
    afterClose(() => router.push({ pathname: '/chat/[channelId]', params: { channelId } }));
  };

  const edit = (): void => {
    afterClose(() =>
      router.push(`/schedule-call?edit=${encodeURIComponent(call.id)}` as Href, {
        dangerouslySingular: true,
      }),
    );
  };

  const copyLink = async (): Promise<void> => {
    if (!call.roomLink) return;
    await Clipboard.setStringAsync(call.roomLink);
    void haptics.success();
    toast.success({ id: 'call-tray-link', title: 'Link copied' });
  };

  return (
    <ScrollView className='px-4' contentContainerStyle={{ paddingBottom: 16 }} bounces={false}>
      <View className='flex-row items-center gap-3.5 pt-5'>
        {call.isChannelCall || call.participantAvatars.length > 0 ? (
          <CallLeading call={call} size={52} />
        ) : (
          <CallTile />
        )}
        <View className='min-w-0 flex-1 gap-0.5'>
          <Text
            numberOfLines={2}
            accessibilityRole='header'
            className='text-h3 font-spaces-semibold text-spaces-foreground'
          >
            {call.displayTitle}
          </Text>
          <Text
            className={cn(
              'text-body-sm font-spaces-normal',
              live ? 'text-spaces-success' : 'text-spaces-muted',
            )}
          >
            {when}
          </Text>
        </View>
      </View>

      <View className='mt-4 flex-row gap-2'>
        {joinable || isOnThisCall ? (
          <ActionTile
            icon={PhoneGlyph}
            label={isOnThisCall ? 'Return' : 'Join'}
            primary
            onPress={join}
          />
        ) : null}
        {call.channelId ? (
          <ActionTile icon={MessageGlyph} label='Message' onPress={message} />
        ) : null}
        {call.roomLink ? (
          <ActionTile icon={LinkGlyph} label='Copy link' onPress={() => void copyLink()} />
        ) : null}
        {manageable ? <ActionTile icon={PencilGlyph} label='Edit' onPress={edit} /> : null}
      </View>

      {repeatText ? (
        <View className='mt-3.5 overflow-hidden rounded-2xl bg-spaces-background dark:bg-spaces-surface'>
          <InfoRow icon={RepeatGlyph} text={repeatText} />
        </View>
      ) : null}

      <Text className='px-3.5 pb-2 pt-4 text-body-xs font-spaces-semibold uppercase tracking-wide text-spaces-muted'>
        {live ? 'Who' : 'Invited'}
      </Text>
      <View className='overflow-hidden rounded-2xl bg-spaces-background dark:bg-spaces-surface'>
        {invitedChannel ? (
          <InviteeLine
            leading={<CallLeading call={call} size={FACE} />}
            name={`#${invitedChannel.name}`}
            detail='Everyone in the channel'
          />
        ) : null}
        {invitees.map((invitee, index) =>
          invitee.kind === 'person' ? (
            <PersonLine
              key={invitee.userId}
              invitee={invitee}
              divided={index > 0 || invitedChannel !== null}
              live={live}
            />
          ) : (
            <InviteeLine
              key={invitee.email}
              leading={<GuestFace />}
              name={invitee.email}
              detail='Guest'
              divided
            />
          ),
        )}
      </View>

      {manageable ? (
        <View className='mt-3.5 overflow-hidden rounded-2xl bg-spaces-background dark:bg-spaces-surface'>
          <Pressable
            accessibilityRole='button'
            onPress={() => {
              void haptics.buttonTap();
              setView(CANCEL_VIEW);
            }}
            className='min-h-[48px] flex-row items-center gap-3 px-3.5 active:bg-spaces-fill'
          >
            <TrashGlyph size={ICON_SIZE.md} color={danger} />
            <Text className='text-body font-spaces-normal text-spaces-danger'>Cancel call</Text>
          </Pressable>
        </View>
      ) : null}
    </ScrollView>
  );
}

function CancelView({
  call,
  inSeries,
  invitedCount,
}: {
  call: CallDisplayData;
  inSeries: boolean;
  invitedCount: number;
}): ReactElement {
  const { close, goBack } = useTray();
  const isDark = useIsDark();
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const [wholeSeries, setWholeSeries] = useState(false);
  const [notify, setNotify] = useState(false);
  const [busy, setBusy] = useState(false);

  const confirm = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const options = { notifyParticipantsByEmail: notify };
    try {
      if (wholeSeries && call.recurringSeriesId) {
        await callService.cancelRecurringSeries(call.recurringSeriesId, options);
      } else {
        await callService.cancelScheduledCall(call.externalId, options);
      }
      void haptics.success();
      toast.success({
        id: 'call-tray-cancelled',
        title: wholeSeries ? 'Series cancelled' : 'Call cancelled',
        description: call.displayTitle,
      });
      close();
    } catch (error) {
      setBusy(false);
      toast.error({
        id: 'call-tray-cancel-failed',
        title: wholeSeries ? "Couldn't cancel the series" : "Couldn't cancel the call",
        description:
          error instanceof Error ? error.message : 'Check your connection and try again.',
      });
    }
  };

  return (
    <View className='px-4 pb-4 pt-3' style={{ flexShrink: 1 }}>
      <View className='flex-row items-center pb-3'>
        <Pressable
          accessibilityRole='button'
          accessibilityLabel='Back'
          hitSlop={8}
          onPress={goBack}
          className='h-9 w-9 items-center justify-center rounded-full bg-spaces-fill active:opacity-pressed'
        >
          <ChevronLeftGlyph size={ICON_SIZE.md} color={foreground} />
        </Pressable>
      </View>

      <Text className='px-1 pb-2 text-h2 font-spaces-semibold text-spaces-foreground'>
        {wholeSeries ? 'Cancel the series?' : 'Cancel this call?'}
      </Text>
      <Text className='px-1 pb-4 text-body font-spaces-normal text-spaces-muted'>
        “{call.displayTitle}” is called off for everyone invited. This can’t be undone.
      </Text>

      <View className='overflow-hidden rounded-2xl bg-spaces-background dark:bg-spaces-surface'>
        {inSeries ? (
          <>
            <ChoiceRow
              label='Just this call'
              checked={!wholeSeries}
              onPress={() => setWholeSeries(false)}
            />
            <ChoiceRow
              label='Every call in the series'
              checked={wholeSeries}
              onPress={() => setWholeSeries(true)}
              divided
            />
          </>
        ) : null}
        {invitedCount > 0 ? (
          <View
            className={cn(
              'min-h-[52px] flex-row items-center gap-3 px-3.5',
              inSeries ? 'border-t border-spaces-separator' : null,
            )}
          >
            <Text className='flex-1 text-body font-spaces-normal text-spaces-foreground'>
              Email everyone it’s off
            </Text>
            <Switch
              value={notify}
              onValueChange={setNotify}
              accessibilityLabel='Email everyone it’s off'
              offTrack={isDark ? 'outline' : 'surface'}
            />
          </View>
        ) : null}
      </View>

      <View className='mt-5 flex-row gap-3'>
        <PillButton label='Keep it' onPress={goBack} />
        <PillButton
          label={wholeSeries ? 'Cancel series' : 'Cancel call'}
          danger
          busy={busy}
          onPress={() => void confirm()}
        />
      </View>
    </View>
  );
}

function ActionTile(props: {
  icon: ComponentType<GlyphProps>;
  label: string;
  primary?: boolean;
  onPress: () => void;
}): ReactElement {
  const { icon: Icon, label, primary = false, onPress } = props;
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const onAccent = useCSSVariable(cssVar('accent-foreground')) as string;
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={label}
      onPress={() => {
        void haptics.buttonTap();
        onPress();
      }}
      className={cn(
        'h-16 flex-1 items-center justify-center gap-1 rounded-2xl active:opacity-pressed',
        primary ? 'bg-spaces-accent' : 'bg-spaces-background dark:bg-spaces-surface',
      )}
    >
      <Icon size={ICON_SIZE.md} color={primary ? onAccent : foreground} />
      <Text
        className={cn(
          'text-body-xs',
          primary
            ? 'font-spaces-semibold text-spaces-accent-foreground'
            : 'font-spaces-medium text-spaces-foreground',
        )}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function InfoRow(props: {
  icon: ComponentType<GlyphProps>;
  text: string;
  divided?: boolean;
}): ReactElement {
  const { icon: Icon, text, divided = false } = props;
  const muted = useCSSVariable(cssVar('muted')) as string;
  return (
    <View
      className={cn(
        'min-h-[44px] flex-row items-center gap-3 px-3.5 py-2',
        divided ? 'border-t border-spaces-separator' : null,
      )}
    >
      <Icon size={ICON_SIZE.sm} color={muted} />
      <Text className='flex-1 text-body font-spaces-normal text-spaces-foreground'>{text}</Text>
    </View>
  );
}

function InviteeLine({
  leading,
  name,
  detail,
  divided = false,
}: {
  leading: ReactNode;
  name: string;
  detail?: string | undefined;
  divided?: boolean;
}): ReactElement {
  return (
    <View
      className={cn(
        'min-h-[52px] flex-row items-center gap-3 px-3.5 py-2',
        divided ? 'border-t border-spaces-separator' : null,
      )}
    >
      {leading}
      <Text
        numberOfLines={1}
        className='flex-1 text-body font-spaces-normal text-spaces-foreground'
      >
        {name}
      </Text>
      {detail ? (
        <Text className='text-body-xs font-spaces-normal text-spaces-muted'>{detail}</Text>
      ) : null}
    </View>
  );
}

function PersonLine({
  invitee,
  divided,
  live,
}: {
  invitee: Extract<TrayInvitee, { kind: 'person' }>;
  divided: boolean;
  live: boolean;
}): ReactElement {
  const person = useUser(invitee.userId);
  const userIds = useMemo(() => [invitee.userId], [invitee.userId]);
  const detail = invitee.organizer
    ? 'Organizer'
    : live && invitee.inCall
      ? 'In the call'
      : undefined;
  return (
    <InviteeLine
      leading={<Avatar userIds={userIds} size={FACE} />}
      name={person?.name ?? ''}
      detail={detail}
      divided={divided}
    />
  );
}

/** A call with no one else on it yet: a phone on a tile. */
function CallTile(): ReactElement {
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  return (
    <View
      className='items-center justify-center rounded-full bg-spaces-surface-secondary'
      style={{ width: 52, height: 52 }}
    >
      <PhoneGlyph size={ICON_SIZE.lg} color={foreground} />
    </View>
  );
}

function GuestFace(): ReactElement {
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  return (
    <View
      className='items-center justify-center rounded-full bg-spaces-surface-secondary'
      style={{ width: FACE, height: FACE }}
    >
      <MailGlyph size={ICON_SIZE.sm} color={foreground} />
    </View>
  );
}

function ChoiceRow({
  label,
  checked,
  onPress,
  divided = false,
}: {
  label: string;
  checked: boolean;
  onPress: () => void;
  divided?: boolean;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole='radio'
      accessibilityState={{ checked }}
      onPress={() => {
        void haptics.selection();
        onPress();
      }}
      className={cn(
        'min-h-[52px] flex-row items-center gap-3 px-3.5 active:bg-spaces-fill',
        divided ? 'border-t border-spaces-separator' : null,
      )}
    >
      <Text className='flex-1 text-body font-spaces-normal text-spaces-foreground'>{label}</Text>
      <Radio checked={checked} />
    </Pressable>
  );
}

function PillButton({
  label,
  onPress,
  danger = false,
  busy = false,
}: {
  label: string;
  onPress: () => void;
  danger?: boolean;
  busy?: boolean;
}): ReactElement {
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const onAccent = useCSSVariable(cssVar('accent-foreground')) as string;
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={label}
      accessibilityState={{ busy }}
      disabled={busy}
      onPress={onPress}
      className={cn(
        'h-12 flex-1 items-center justify-center rounded-full active:opacity-pressed',
        danger ? 'bg-spaces-accent' : 'bg-spaces-fill',
        busy ? 'opacity-60' : null,
      )}
    >
      {/* The colour goes in a style, as in the section tray's pill buttons. */}
      <Text
        className='text-h4 font-spaces-semibold'
        style={{ color: danger ? onAccent : foreground }}
      >
        {busy ? 'Cancelling…' : label}
      </Text>
    </Pressable>
  );
}
