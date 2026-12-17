import { useValue } from '@legendapp/state/react';
import { useRouter, type Href } from 'expo-router';
import { ChevronLeft, Plus, X } from 'lucide-react-native';
import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useActiveUsers } from '@xyne/shared/hooks';
import { useCSSVariable } from 'uniwind';

import { FONTS, ICON_SIZE, TEXT_STYLE, cssVar } from '@/src/design-system';
import { STEP_BUTTON_CLEARANCE, StepButton } from '@/src/features/people-picker';
import { callService } from '@/src/services/Call/callService';
import { Avatar } from '@/src/ui';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { GlassIconButton, useGlassColors } from '@/src/ui/glass-button';
import { GlassHeader, useGlassHeaderHeight, useGlassHeaderReveal } from '@/src/ui/glass-header';
import { SegmentedControl } from '@/src/ui/segmented-control';
import { Switch } from '@/src/ui/switch';
import { toast } from '@/src/ui/toast';
import { WheelPicker } from '@/src/ui/wheel-picker';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

import { useCallsSurface } from '../hooks/use-calls-surface';
import { useNow } from '../hooks/use-now';
import {
  HOUR_ITEMS,
  MINUTE_ITEMS,
  QUICK_STARTS,
  SCHEDULE_DURATIONS,
  atMinutes,
  clockLabel,
  dayChipLabel,
  defaultStart,
  fromWheels,
  quickStart,
  scheduleDays,
  scheduleProblem,
  scheduleRequest,
  whenLabel,
  wheelIndexes,
  type ScheduleDuration,
} from '../model/schedule';
import { scheduleSelection } from '../state/callee-selection';
import { ChannelTile } from './channel-row';

const INVITE_HREF = '/schedule-call/invite' as Href;
const ROW_FACE = 36;

const DURATION_OPTIONS = SCHEDULE_DURATIONS.map(minutes => ({
  id: String(minutes) as `${ScheduleDuration}`,
  label: minutes === 60 ? '1h' : `${minutes}m`,
}));

/**
 * Scheduling a one-off call, on its own screen: a name, when, and who.
 *
 * Who is people and at most one channel, picked on the New call screen in
 * its invite mode, which edits the flow's selection (emptied by the flow's
 * layout as it closes). The round button
 * schedules it, and the Calls screen shows it under Next once it syncs.
 */
export function ScheduleCallScreen(): ReactElement {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { isDark, page, card } = useCallsSurface();
  const pageColor = useCSSVariable(
    cssVar(isDark ? 'background' : 'background-secondary'),
  ) as string;
  const glass = useGlassColors();
  const headerHeight = useGlassHeaderHeight();
  const { reveal, onScroll } = useGlassHeaderReveal(0);
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const muted = useCSSVariable(cssVar('muted')) as string;
  const accent = useCSSVariable(cssVar('accent')) as string;
  const nowMs = useNow(true);
  const now = useMemo(() => new Date(nowMs), [nowMs]);

  const [opened] = useState(() => defaultStart(new Date()));
  const [title, setTitle] = useState('');
  const [day, setDay] = useState(opened.day);
  const [startMinutes, setStartMinutes] = useState(opened.startMinutes);
  const [startOpen, setStartOpen] = useState(false);
  const [duration, setDuration] = useState<ScheduleDuration>(30);
  const [ring, setRing] = useState(true);
  const [email, setEmail] = useState(false);
  const [busy, setBusy] = useState(false);

  const personIds = useValue(scheduleSelection.people.state$.order);
  const channel = useValue(scheduleSelection.channel$);

  const days = useMemo(() => scheduleDays(now), [now]);
  const isToday = day.getTime() === days[0]?.getTime();
  const isPast = atMinutes(day, startMinutes).getTime() <= now.getTime();
  const wheels = wheelIndexes(startMinutes);

  const form = {
    title,
    day,
    startMinutes,
    duration,
    personIds,
    channelId: channel?.id ?? null,
    ring,
    email,
  };

  const submit = async (): Promise<void> => {
    if (busy) return;
    const problem = scheduleProblem(form, new Date());
    if (problem) {
      void haptics.error();
      toast.warning({ id: 'schedule-call-problem', title: problem });
      return;
    }
    setBusy(true);
    try {
      await callService.scheduleCall(scheduleRequest(form));
      void haptics.success();
      toast.success({
        id: 'schedule-call-done',
        title: `Scheduled “${title.trim()}”`,
        description: whenLabel(form, new Date()),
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
    <View className={cn('flex-1', page)}>
      {/* The header blurs the content, so the content sits in a target and the header outside it. */}
      <BlurTarget style={{ flex: 1 }}>
        <Animated.ScrollView
          onScroll={onScroll}
          keyboardShouldPersistTaps='handled'
          keyboardDismissMode='on-drag'
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingTop: headerHeight + 8,
            paddingBottom: insets.bottom + STEP_BUTTON_CLEARANCE,
          }}
        >
          <Card className={card}>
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
          <Card className={card}>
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
              <Text className='flex-1 text-body font-spaces-normal text-spaces-foreground'>
                Starts
              </Text>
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
                  options={DURATION_OPTIONS}
                  value={String(duration) as `${ScheduleDuration}`}
                  onValueChange={id => setDuration(Number(id) as ScheduleDuration)}
                  accessibilityLabel='Duration'
                />
              </View>
            </View>
          </Card>

          <SectionLabel trailing={personIds.length + (channel ? 1 : 0) || undefined}>
            Who
          </SectionLabel>
          <Card className={card}>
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
            <Pressable
              accessibilityRole='button'
              onPress={() => {
                void haptics.buttonTap();
                router.push(INVITE_HREF, { dangerouslySingular: true });
              }}
              // Rows above it draw the line between.
              className='min-h-[52px] flex-row items-center gap-3 px-4 active:bg-spaces-fill'
            >
              <Plus size={ICON_SIZE.md} color={accent} strokeWidth={2.2} />
              <Text className='text-body font-spaces-medium text-spaces-link'>
                Add people or a channel
              </Text>
            </Pressable>
          </Card>

          <Card className={cn(card, 'mt-[18px]')}>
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
          </Card>
          <Text className='px-8 pt-2 text-body-xs font-spaces-normal text-spaces-muted'>
            Everyone gets a reminder 10 minutes before. If your Google Calendar is connected, the
            call is added to it.
          </Text>
        </Animated.ScrollView>
      </BlurTarget>

      {/* The same header as New channel's: a round back button and the title centred. */}
      <GlassHeader reveal={reveal} backgroundColor={pageColor}>
        <GlassHeader.Leading>
          <GlassIconButton accessibilityLabel='Back' onPress={() => router.back()}>
            <ChevronLeft size={24} color={glass.foreground} strokeWidth={2.2} />
          </GlassIconButton>
        </GlassHeader.Leading>
        <GlassHeader.Title alwaysVisible>Schedule call</GlassHeader.Title>
      </GlassHeader>

      <StepButton
        icon='done'
        accessibilityLabel='Schedule call'
        busy={busy}
        onPress={() => void submit()}
      />
    </View>
  );
}

function Card({ className, children }: { className: string; children: ReactNode }): ReactElement {
  return <View className={cn('mx-4 overflow-hidden rounded-2xl', className)}>{children}</View>;
}

function SectionLabel({
  children,
  trailing,
}: {
  children: string;
  trailing?: number | undefined;
}): ReactElement {
  return (
    <View className='flex-row items-center px-8 pb-2 pt-[18px]'>
      <Text
        accessibilityRole='header'
        className='flex-1 text-body-xs font-spaces-semibold uppercase tracking-wide text-spaces-muted'
      >
        {children}
      </Text>
      {trailing !== undefined ? (
        <Text className='text-body-xs font-spaces-semibold text-spaces-muted'>{trailing}</Text>
      ) : null}
    </View>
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

function InviteeRow({
  leading,
  name,
  detail,
  onRemove,
}: {
  leading: ReactNode;
  name: string;
  detail?: string | undefined;
  onRemove: () => void;
}): ReactElement {
  const muted = useCSSVariable(cssVar('muted')) as string;
  return (
    <View className='min-h-[56px] flex-row items-center gap-3 border-b border-spaces-separator pl-4'>
      {leading}
      <View className='flex-1'>
        <Text numberOfLines={1} className='text-body font-spaces-medium text-spaces-foreground'>
          {name}
        </Text>
        {detail ? (
          <Text numberOfLines={1} className='text-body-xs font-spaces-normal text-spaces-muted'>
            {detail}
          </Text>
        ) : null}
      </View>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={`Remove ${name}`}
        onPress={() => {
          void haptics.selection();
          onRemove();
        }}
        className='h-11 w-11 items-center justify-center active:opacity-pressed'
      >
        <X size={ICON_SIZE.md} color={muted} strokeWidth={2} />
      </Pressable>
    </View>
  );
}

function ToggleRow({
  label,
  detail,
  value,
  onValueChange,
  divided = false,
}: {
  label: string;
  detail: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  divided?: boolean;
}): ReactElement {
  const { isDark } = useCallsSurface();
  return (
    <View
      className={cn(
        'min-h-[60px] flex-row items-center gap-3 px-4 py-2',
        divided ? 'border-t border-spaces-separator' : null,
      )}
    >
      <View className='flex-1 gap-0.5'>
        <Text className='text-body font-spaces-normal text-spaces-foreground'>{label}</Text>
        <Text className='text-body-xs font-spaces-normal text-spaces-muted'>{detail}</Text>
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        accessibilityLabel={label}
        // A dark card is the surface colour, which the default off track would vanish into.
        offTrack={isDark ? 'outline' : 'surface'}
      />
    </View>
  );
}
