import { useValue } from '@legendapp/state/react';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { ChannelScopeType, ChannelVisibility } from '@xyne/shared';
import { useActiveUsers } from '@xyne/shared/hooks';
import { useCSSVariable } from 'uniwind';

import { FONTS, ICON_SIZE, TEXT_STYLE, cssVar } from '@/src/design-system';
import { useAuth } from '@/src/contexts/AuthContext';
import { StepButton } from '@/src/features/people-picker';
import { useAllVisibleChannels } from '@/src/hooks/useChannels';
import { useQuery } from '@/src/hooks/useQuery';
import { callService } from '@/src/services/Call/callService';
import { Avatar } from '@/src/ui';
import { MailGlyph, PlusGlyph } from '@/src/ui/icons';
import { SegmentedControl } from '@/src/ui/segmented-control';
import { toast } from '@/src/ui/toast';
import { WheelPicker } from '@/src/ui/wheel-picker';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';
import { queries } from '@/src/zero/queries';

import { useNow } from '../hooks/use-now';
import { editPrefill, type EditPrefill } from '../model/edit-call';
import { parseGuests } from '../model/guests';
import { parseRecurrenceRule, repeatLabel } from '../model/recurrence';
import {
  HOUR_ITEMS,
  MINUTE_ITEMS,
  QUICK_STARTS,
  SCHEDULE_DAY_COUNT,
  SCHEDULE_DURATIONS,
  atMinutes,
  clockLabel,
  dayChipLabel,
  defaultStart,
  deviceTimezone,
  editRequest,
  fromWheels,
  quickStart,
  scheduleDays,
  editProblem,
  scheduleProblem,
  scheduleRequest,
  startOfDay,
  whenLabel,
  wheelIndexes,
} from '../model/schedule';
import { scheduleSelection } from '../state/callee-selection';
import { scheduleDraft } from '../state/schedule-draft';
import { ChannelTile, type CallableChannel } from './channel-row';
import {
  Card,
  Footnote,
  InviteeRow,
  NavRow,
  SchedulePage,
  SectionLabel,
  ToggleRow,
} from './schedule-parts';

const INVITE_HREF = '/schedule-call/invite' as Href;
const UPDATES_CHANNEL_HREF = '/schedule-call/updates-channel' as Href;
const ROW_FACE = 36;

const DURATION_OPTIONS: { id: string; label: string }[] = SCHEDULE_DURATIONS.map(minutes => ({
  id: String(minutes),
  label: minutes === 60 ? '1h' : `${minutes}m`,
}));

const DAY_MS = 24 * 60 * 60_000;

/** Whole days from today to `day`, both midnights local. */
const daysFrom = (now: Date, day: Date): number =>
  Math.round((day.getTime() - startOfDay(now).getTime()) / DAY_MS);

/**
 * Scheduling a call, on its own screen: a name, when and how often, and who.
 *
 * Who is people and at most one channel, picked on the New call screen in
 * its invite mode, plus guests by email. How it repeats and where its
 * updates go are picked on screens of their own. Those picks live in the
 * flow's state, emptied by its layout as it closes. The round button
 * schedules it, once or as a series, and the Calls screen shows it under
 * Next once it syncs.
 */
export function ScheduleCallScreen(): ReactElement {
  const { edit } = useLocalSearchParams<{ edit?: string }>();
  return edit ? <EditCallLoader callId={edit} /> : <ScheduleForm />;
}

/** What the form needs to edit a call rather than make one. */
type EditSetup = {
  prefill: EditPrefill;
  externalId: string;
  seriesId: string | null;
};

/**
 * Edits a scheduled call: loads it, its participants and its series, fills
 * the flow's picks from them once, then opens the form on them.
 */
function EditCallLoader({ callId }: { callId: string }): ReactElement {
  const { user } = useAuth();
  const me = (user?.user_id as string | undefined) ?? '';
  const [call, callDetails] = useQuery(queries.callById({ callId }));
  const [participants, participantDetails] = useQuery(queries.callParticipantsByCallId({ callId }));
  const [series, seriesDetails] = useQuery(
    queries.recurringSeriesById({ seriesId: call?.recurringSeriesId ?? '' }),
  );
  const allChannels = useAllVisibleChannels();
  const [setup, setSetup] = useState<EditSetup | null>(null);

  const loaded =
    callDetails.type === 'complete' &&
    participantDetails.type === 'complete' &&
    (!call?.recurringSeriesId || seriesDetails.type === 'complete');

  useEffect(() => {
    if (setup || !loaded || !call) return;
    const callable = (id: string | null | undefined): CallableChannel | null => {
      const found = id ? allChannels.find(c => c.id === id) : undefined;
      return found && found.scopeType === ChannelScopeType.DEFAULT
        ? {
            id: found.id,
            name: found.name,
            scopeType: found.scopeType,
            private: found.visibility === ChannelVisibility.PRIVATE,
          }
        : null;
    };
    const channel = callable(call.channelId);
    const prefill = editPrefill(call, participants ?? [], me, channel !== null);
    scheduleSelection.reset();
    scheduleSelection.channel$.set(channel);
    for (const id of prefill.personIds) scheduleSelection.people.togglePerson(id);
    scheduleDraft.updatesChannel$.set(callable(prefill.updatesChannelId));
    scheduleDraft.repeat$.set(
      series ? parseRecurrenceRule(series.recurrenceRule, series.endsOn ?? null) : null,
    );
    setSetup({ prefill, externalId: call.externalId, seriesId: call.recurringSeriesId ?? null });
  }, [setup, loaded, call, participants, series, allChannels, me]);

  if (loaded && !call) {
    return (
      <SchedulePage title='Edit call'>
        <Footnote>This call is no longer around to edit.</Footnote>
      </SchedulePage>
    );
  }
  return setup ? (
    <ScheduleForm edit={setup} />
  ) : (
    <SchedulePage title='Edit call'>{null}</SchedulePage>
  );
}

/**
 * The form itself, for a new call or, given `edit`, a saved one. Editing
 * saves just that call, or with "Apply to all calls in this series" on, its
 * series, as the web app does; how it repeats can change only with the series.
 */
function ScheduleForm({ edit }: { edit?: EditSetup }): ReactElement {
  const router = useRouter();
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const muted = useCSSVariable(cssVar('muted')) as string;
  const accent = useCSSVariable(cssVar('accent')) as string;
  const nowMs = useNow(true);
  const now = useMemo(() => new Date(nowMs), [nowMs]);

  const prefill = edit?.prefill;
  const [opened] = useState(() => prefill ?? defaultStart(new Date()));
  const [title, setTitle] = useState(prefill?.title ?? '');
  const [day, setDay] = useState(opened.day);
  const [startMinutes, setStartMinutes] = useState(opened.startMinutes);
  const [startOpen, setStartOpen] = useState(false);
  const openedDuration = prefill?.duration ?? 30;
  const [duration, setDuration] = useState<number>(openedDuration);
  const [guests, setGuests] = useState<readonly string[]>(prefill?.guests ?? []);
  const [guestText, setGuestText] = useState('');
  const [guestError, setGuestError] = useState<string | null>(null);
  const [ring, setRing] = useState(prefill?.ring ?? true);
  const [email, setEmail] = useState(false);
  const [postUpdates, setPostUpdates] = useState(prefill?.postUpdates ?? false);
  const [applyToSeries, setApplyToSeries] = useState(false);
  const [busy, setBusy] = useState(false);
  // A new call may repeat; an edited one changes its pattern only with its series.
  const showRepeat = !edit || (edit.seriesId !== null && applyToSeries);

  const personIds = useValue(scheduleSelection.people.state$.order);
  const channel = useValue(scheduleSelection.channel$);
  const repeat = useValue(scheduleDraft.repeat$);
  const updatesChannel = useValue(scheduleDraft.updatesChannel$);

  // An edited call can be further out than the strip's usual days; the strip reaches it.
  const days = useMemo(
    () => scheduleDays(now, Math.max(SCHEDULE_DAY_COUNT, daysFrom(now, opened.day) + 1)),
    [now, opened.day],
  );
  const durationOptions = useMemo(
    () =>
      (SCHEDULE_DURATIONS as readonly number[]).includes(openedDuration)
        ? DURATION_OPTIONS
        : [...DURATION_OPTIONS, { id: String(openedDuration), label: `${openedDuration}m` }],
    [openedDuration],
  );
  const isToday = day.getTime() === days[0]?.getTime();
  const start = atMinutes(day, startMinutes);
  const isPast = start.getTime() <= now.getTime();
  const wheels = wheelIndexes(startMinutes);
  const invitedCount = personIds.length + (channel ? 1 : 0) + guests.length;

  /** Adds what's typed in the guest field, and leaves in it what isn't an address. */
  const commitGuests = (text: string): readonly string[] => {
    const { added, invalid } = parseGuests(text, guests);
    const next = added.length > 0 ? [...guests, ...added] : guests;
    if (added.length > 0) setGuests(next);
    setGuestText(invalid.join(', '));
    setGuestError(
      invalid.length === 0
        ? null
        : invalid.length === 1
          ? `“${invalid[0]}” isn’t an email address`
          : `${invalid.length} entries aren’t email addresses`,
    );
    return next;
  };

  const onGuestTextChange = (text: string): void => {
    // A comma, a semicolon, a new line, or a space after an address ends an entry, as on the web.
    const ended = /[,;\n]$/.test(text) || (/\s$/.test(text) && /@\S*\s$/.test(text));
    if (ended) commitGuests(text);
    else {
      setGuestText(text);
      if (guestError) setGuestError(null);
    }
  };

  const submit = async (): Promise<void> => {
    if (busy) return;
    const finalGuests = guestText.trim() ? commitGuests(guestText) : guests;
    const form = {
      title,
      day,
      startMinutes,
      duration,
      personIds,
      channelId: channel?.id ?? null,
      guests: finalGuests,
      ring,
      email,
      repeat: showRepeat ? repeat : null,
      postUpdates,
      updatesChannelId: updatesChannel?.id ?? null,
    };
    const problem =
      guestText.trim() && parseGuests(guestText, guests).invalid.length > 0
        ? 'Fix the guest emails'
        : (scheduleProblem(form, new Date()) ??
          (edit
            ? editProblem(form, {
                externalId: edit.externalId,
                seriesId: edit.seriesId,
                applyToSeries,
              })
            : null));
    if (problem) {
      void haptics.error();
      toast.warning({ id: 'schedule-call-problem', title: problem });
      return;
    }
    setBusy(true);
    if (edit) {
      try {
        const saved = editRequest(form, deviceTimezone(), {
          externalId: edit.externalId,
          seriesId: edit.seriesId,
          applyToSeries,
        });
        if (saved.kind === 'series') {
          await callService.updateRecurringSeries(saved.id, saved.request);
        } else {
          await callService.updateScheduledCall(saved.id, saved.request);
        }
        void haptics.success();
        toast.success({
          id: 'schedule-call-saved',
          title: saved.kind === 'series' ? 'Series updated' : 'Call updated',
          description: saved.kind === 'series' ? title.trim() : whenLabel(form, new Date()),
        });
        router.back();
      } catch (error) {
        setBusy(false);
        toast.error({
          id: 'schedule-call-save-failed',
          title: "Couldn't save the changes",
          description:
            error instanceof Error ? error.message : 'Check your connection and try again.',
        });
      }
      return;
    }
    try {
      const submission = scheduleRequest(form, deviceTimezone());
      if (submission.kind === 'series') {
        await callService.createRecurringSeries(submission.request);
      } else {
        await callService.scheduleCall(submission.request);
      }
      void haptics.success();
      toast.success({
        id: 'schedule-call-done',
        title: `Scheduled “${title.trim()}”`,
        description: repeat
          ? `${repeatLabel(repeat, start)}, ${clockLabel(startMinutes)}`
          : whenLabel(form, new Date()),
      });
      router.back();
    } catch (error) {
      setBusy(false);
      toast.error({
        id: 'schedule-call-failed',
        title: "Couldn't schedule the call",
        description:
          error instanceof Error ? error.message : 'Check your connection and try again.',
      });
    }
  };

  return (
    <SchedulePage
      title={edit ? 'Edit call' : 'Schedule call'}
      footer={
        <StepButton
          icon='done'
          accessibilityLabel={edit ? 'Save changes' : 'Schedule call'}
          busy={busy}
          onPress={() => void submit()}
        />
      }
    >
      <Card>
        <TextInput
          accessibilityLabel='Call name'
          value={title}
          onChangeText={setTitle}
          placeholder='Name this call'
          placeholderTextColor={muted}
          selectionColor={accent}
          cursorColor={accent}
          maxLength={200}
          returnKeyType='done'
          style={{
            ...TEXT_STYLE.body,
            fontFamily: FONTS.medium,
            color: foreground,
            minHeight: 52,
            paddingHorizontal: 16,
          }}
        />
      </Card>

      <SectionLabel>When</SectionLabel>
      <Card>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          accessibilityRole='radiogroup'
          accessibilityLabel='Day'
          contentContainerStyle={{ padding: 12, gap: 6 }}
        >
          {days.map(option => {
            const selected = option.getTime() === day.getTime();
            return (
              <Pressable
                key={option.getTime()}
                accessibilityRole='radio'
                accessibilityState={{ checked: selected }}
                accessibilityLabel={option.toDateString()}
                onPress={() => {
                  void haptics.selection();
                  setDay(option);
                }}
                className={cn(
                  'h-[60px] w-[52px] items-center justify-center rounded-xl active:opacity-pressed',
                  selected ? 'bg-spaces-accent' : 'bg-spaces-fill',
                )}
              >
                <Text
                  className={cn(
                    'text-body-2xs font-spaces-semibold',
                    selected ? 'text-spaces-accent-foreground' : 'text-spaces-muted',
                  )}
                >
                  {dayChipLabel(option, now)}
                </Text>
                <Text
                  className={cn(
                    'text-h4 font-spaces-semibold',
                    selected ? 'text-spaces-accent-foreground' : 'text-spaces-foreground',
                  )}
                >
                  {option.getDate()}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        <Pressable
          accessibilityRole='button'
          accessibilityState={{ expanded: startOpen }}
          accessibilityLabel={`Starts at ${clockLabel(startMinutes)}`}
          onPress={() => {
            void haptics.selection();
            setStartOpen(open => !open);
          }}
          className='min-h-[52px] flex-row items-center border-t border-spaces-separator px-4 active:bg-spaces-fill'
        >
          <Text className='flex-1 text-body font-spaces-normal text-spaces-foreground'>Starts</Text>
          <View
            className={cn(
              'h-8 justify-center rounded-lg px-3',
              startOpen ? 'bg-spaces-accent-soft' : 'bg-spaces-fill',
            )}
          >
            <Text
              className={cn(
                'text-body font-spaces-medium',
                startOpen ? 'text-spaces-accent-soft-foreground' : 'text-spaces-foreground',
              )}
            >
              {clockLabel(startMinutes)}
            </Text>
          </View>
        </Pressable>
        {isPast ? (
          <Text className='px-4 pb-2 text-body-xs font-spaces-normal text-spaces-danger'>
            That’s earlier than now. Pick a later time.
          </Text>
        ) : null}
        {startOpen ? (
          <View className='gap-2.5 px-4 pb-3'>
            {isToday ? (
              <View className='flex-row flex-wrap gap-1.5'>
                {QUICK_STARTS.map(minutes => (
                  <Pressable
                    key={minutes}
                    accessibilityRole='button'
                    onPress={() => {
                      void haptics.selection();
                      const next = quickStart(new Date(), minutes);
                      setDay(next.day);
                      setStartMinutes(next.startMinutes);
                    }}
                    className='h-8 justify-center rounded-full bg-spaces-fill px-3 active:opacity-pressed'
                  >
                    <Text className='text-body-sm font-spaces-medium text-spaces-foreground'>
                      In {minutes} min
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            <WheelPicker>
              <WheelPicker.Column
                accessibilityLabel='Hour'
                items={HOUR_ITEMS}
                value={wheels.hour}
                onValueChange={hour => setStartMinutes(fromWheels(hour, wheels.minute))}
                textOffset={24}
              />
              <WheelPicker.Column
                accessibilityLabel='Minute'
                items={MINUTE_ITEMS}
                value={wheels.minute}
                onValueChange={minute => setStartMinutes(fromWheels(wheels.hour, minute))}
                textOffset={-24}
              />
            </WheelPicker>
          </View>
        ) : null}

        <View className='min-h-[52px] flex-row items-center gap-3 border-t border-spaces-separator pl-4 pr-3'>
          <Text className='flex-1 text-body font-spaces-normal text-spaces-foreground'>
            Duration
          </Text>
          <View style={{ width: 200 }}>
            <SegmentedControl
              options={durationOptions}
              value={String(duration)}
              onValueChange={id => setDuration(Number(id))}
              accessibilityLabel='Duration'
            />
          </View>
        </View>

        {showRepeat ? (
          <NavRow
            label='Repeat'
            value={repeatLabel(repeat, start)}
            onPress={() =>
              router.push(`/schedule-call/repeat?start=${start.getTime()}` as Href, {
                dangerouslySingular: true,
              })
            }
          />
        ) : null}
      </Card>
      {edit?.seriesId ? (
        <Card className='mt-3'>
          <ToggleRow
            label='Apply to all calls in this series'
            detail={applyToSeries ? 'Every call in it changes' : 'Only this call changes'}
            value={applyToSeries}
            onValueChange={setApplyToSeries}
          />
        </Card>
      ) : null}

      <SectionLabel trailing={invitedCount || undefined}>Who</SectionLabel>
      <Card>
        {channel ? (
          <InviteeRow
            leading={<ChannelTile channel={channel} size={ROW_FACE} />}
            name={`#${channel.name}`}
            detail='Everyone in the channel'
            onRemove={() => scheduleSelection.channel$.set(null)}
          />
        ) : null}
        {personIds.map(id => (
          <PersonInvitee key={id} id={id} />
        ))}
        {guests.map(guest => (
          <InviteeRow
            key={guest}
            leading={<GuestTile />}
            name={guest}
            detail='Guest · joins from the emailed link'
            onRemove={() => setGuests(current => current.filter(g => g !== guest))}
          />
        ))}
        <Pressable
          accessibilityRole='button'
          onPress={() => {
            void haptics.buttonTap();
            router.push(INVITE_HREF, { dangerouslySingular: true });
          }}
          // Rows above it draw the line between.
          className='min-h-[52px] flex-row items-center gap-3 px-4 active:bg-spaces-fill'
        >
          <PlusGlyph size={ICON_SIZE.md} color={accent} />
          <Text className='text-body font-spaces-medium text-spaces-link'>
            Add people or a channel
          </Text>
        </Pressable>
        <View className='min-h-[52px] flex-row items-center gap-3 border-t border-spaces-separator px-4'>
          <MailGlyph size={ICON_SIZE.md} color={muted} />
          <TextInput
            accessibilityLabel='Guest emails'
            value={guestText}
            onChangeText={onGuestTextChange}
            onSubmitEditing={() => commitGuests(guestText)}
            onBlur={() => {
              if (guestText.trim()) commitGuests(guestText);
            }}
            placeholder='Guest emails'
            placeholderTextColor={muted}
            selectionColor={accent}
            cursorColor={accent}
            keyboardType='email-address'
            autoCapitalize='none'
            autoCorrect={false}
            returnKeyType='done'
            submitBehavior='submit'
            style={{
              ...TEXT_STYLE.body,
              flex: 1,
              color: foreground,
              minHeight: 52,
            }}
          />
        </View>
      </Card>
      <Footnote tone={guestError ? 'danger' : 'muted'}>
        {guestError ?? 'Guests get an email invite and join from its link.'}
      </Footnote>

      <Card className='mt-[18px]'>
        <ToggleRow
          label='Ring when it starts'
          detail='Everyone invited gets a call as it begins'
          value={ring}
          onValueChange={setRing}
        />
        <ToggleRow
          label='Email the invite'
          detail='Everyone invited gets the details by email'
          value={email}
          onValueChange={setEmail}
          divided
        />
        <ToggleRow
          label='Post call updates'
          detail='The summary and action items go to a channel'
          value={postUpdates}
          onValueChange={setPostUpdates}
          divided
        />
        {postUpdates ? (
          <NavRow
            label='Channel'
            value={updatesChannel ? `#${updatesChannel.name}` : 'Pick a channel'}
            placeholder={!updatesChannel}
            onPress={() => router.push(UPDATES_CHANNEL_HREF, { dangerouslySingular: true })}
          />
        ) : null}
      </Card>
      <Footnote>
        Everyone gets a reminder 10 minutes before. If your Google Calendar is connected, the call
        is added to it.
      </Footnote>
    </SchedulePage>
  );
}

function PersonInvitee({ id }: { id: string }): ReactElement | null {
  const people = useActiveUsers();
  const person = people.find(user => user.id === id);
  const userIds = useMemo(() => [id], [id]);
  if (!person) return null;
  return (
    <InviteeRow
      leading={<Avatar userIds={userIds} size={ROW_FACE} />}
      name={person.name}
      detail={person.email ?? undefined}
      onRemove={() => scheduleSelection.people.removePerson(id)}
    />
  );
}

function GuestTile(): ReactElement {
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  return (
    <View
      className='items-center justify-center rounded-full bg-spaces-surface-secondary'
      style={{ width: ROW_FACE, height: ROW_FACE }}
    >
      <MailGlyph size={ICON_SIZE.sm} color={foreground} />
    </View>
  );
}
