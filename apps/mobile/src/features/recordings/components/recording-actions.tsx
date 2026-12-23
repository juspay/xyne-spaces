import { Mic } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { Platform, Text, View, type TextInputInstance } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ShareRecordingSheet } from '@/src/components/recordings/ShareRecordingSheet';
import { AppBottomSheet } from '@/src/components/ui/app-bottom-sheet';
import { ICON_SIZE, cssVar } from '@/src/design-system';
import { FIND_ANDROID_FOCUS_DELAY_MS } from '@/src/features/conversation/constants/conversation';
import { TrayActionButton } from '@/src/features/conversation/components/trays/tray-action-button';
import {
  TrayCard,
  TrayCardSection,
  useTrayClose,
} from '@/src/features/conversation/components/trays/tray-card';
import { TrayNote, TrayTextField } from '@/src/features/conversation/components/trays/tray-row';
import { colorOf } from '@/src/features/conversation/model/token-color';
import { recordingService } from '@/src/services/recordingService';
import { toast } from '@/src/ui/toast';
import { haptics } from '@/src/utils/haptics';
import { logRecordingError } from '@/src/utils/recordingUtils';

/** A recording as its hold menu and trays act on it. */
export type RecordingTarget = {
  externalId: string;
  title: string;
  /** The stored title, for Undo; null when it has none of its own. */
  savedTitle: string | null;
  /** "Today, 2:18 pm · 34 min". */
  meta: string;
  /** Sharing sends the audio, so a recording without it can't be shared. */
  canShare: boolean;
};

type Pending = { kind: 'rename' | 'delete'; target: RecordingTarget };

type RecordingActions = {
  rename: (target: RecordingTarget) => void;
  share: (target: RecordingTarget) => void;
  remove: (target: RecordingTarget) => void;
  /** The trays and the share sheet, drawn by the screen. */
  surfaces: ReactElement;
};

const renameFailed = (error: unknown, context: string): void => {
  logRecordingError(context, error);
  toast.error('Couldn’t rename this recording', { description: 'Please try again.' });
};

/**
 * Rename (with Undo), Share and Delete (permanent, so confirmed first) for a
 * recording, from its card's hold menu or its detail screen's menu.
 */
export function useRecordingActions({
  onRenamed,
  onDeleted,
}: {
  onRenamed?: (externalId: string, title: string) => void;
  onDeleted?: (externalId: string) => void;
} = {}): RecordingActions {
  const [pending, setPending] = useState<Pending | null>(null);
  const close = useCallback((): void => setPending(null), []);
  // The share sheet keeps its own state: its content is mounted before it opens and
  // stays through its close, as every other share sheet in the app has it.
  const [shareTarget, setShareTarget] = useState<RecordingTarget | null>(null);
  const [isShareOpen, setIsShareOpen] = useState(false);
  const opening = useRef<number | null>(null);
  useEffect(
    () => (): void => {
      if (opening.current !== null) cancelAnimationFrame(opening.current);
    },
    [],
  );
  const closeShare = useCallback((): void => setIsShareOpen(false), []);

  const applyTitle = useCallback(
    (target: RecordingTarget, title: string, previous: string | null): void => {
      recordingService.updateRecordingTitle(target.externalId, title).then(
        () => {
          onRenamed?.(target.externalId, title);
          if (previous === null) {
            toast.success('Renamed');
            return;
          }
          toast.success('Renamed', {
            action: {
              label: 'Undo',
              onPress: () =>
                recordingService.updateRecordingTitle(target.externalId, previous).then(
                  () => onRenamed?.(target.externalId, previous),
                  (error: unknown) => renameFailed(error, 'RecordingActions.undoRename'),
                ),
            },
          });
        },
        (error: unknown) => renameFailed(error, 'RecordingActions.rename'),
      );
    },
    [onRenamed],
  );

  const deleteRecording = useCallback(
    (target: RecordingTarget): void => {
      recordingService.deleteRecording(target.externalId).then(
        () => {
          void haptics.success();
          toast.success('Recording deleted');
          onDeleted?.(target.externalId);
        },
        (error: unknown) => {
          logRecordingError('RecordingActions.delete', error);
          void haptics.error();
          toast.error('Couldn’t delete this recording', { description: 'Please try again.' });
        },
      );
    },
    [onDeleted],
  );

  const rename = useCallback(
    (next: RecordingTarget): void => setPending({ kind: 'rename', target: next }),
    [],
  );
  const share = useCallback((next: RecordingTarget): void => {
    setShareTarget(next);
    if (opening.current !== null) cancelAnimationFrame(opening.current);
    opening.current = requestAnimationFrame(() => {
      opening.current = null;
      setIsShareOpen(true);
    });
  }, []);
  const remove = useCallback((next: RecordingTarget): void => {
    void haptics.warning();
    setPending({ kind: 'delete', target: next });
  }, []);

  const target = pending?.target;
  const surfaces = (
    <>
      {pending?.kind === 'rename' && target ? (
        <NameTray
          title='Rename recording'
          initialValue={target.title}
          placeholder='Recording name'
          quietLabel='Cancel'
          onSave={name => {
            const next = name.trim();
            if (next && next !== target.title) applyTitle(target, next, target.savedTitle);
          }}
          onQuiet={() => undefined}
          onClosed={close}
        />
      ) : null}
      {pending?.kind === 'delete' && target ? (
        <DeleteTray target={target} onConfirm={() => deleteRecording(target)} onClosed={close} />
      ) : null}
      <AppBottomSheet
        isOpen={isShareOpen}
        onOpenChange={open => {
          if (!open) closeShare();
        }}
        mode='fullscreen'
        keyboardBehavior='extend'
      >
        {shareTarget ? (
          <ShareRecordingSheet
            callId={shareTarget.externalId}
            isOpen={isShareOpen}
            onClose={closeShare}
          />
        ) : null}
      </AppBottomSheet>
    </>
  );

  return { rename, share, remove, surfaces };
}

type NameTrayProps = {
  title: string;
  initialValue: string;
  placeholder: string;
  /** Under the field: what an empty name keeps. */
  hint?: string;
  quietLabel: string;
  /** Throws to keep the tray up: the name was not saved. */
  onSave: (name: string) => Promise<void> | void;
  onQuiet: () => Promise<void> | void;
  onClosed: () => void;
};

/** A recording's name, for a new recording after Stop and for Rename. */
export function NameTray({
  title,
  initialValue,
  placeholder,
  hint,
  quietLabel,
  onSave,
  onQuiet,
  onClosed,
}: NameTrayProps): ReactElement {
  const { motion, dismiss } = useTrayClose(onClosed, { hidesKeyboard: true });
  const [value, setValue] = useState(initialValue);
  const [isSaving, setIsSaving] = useState(false);
  const inputRef = useRef<TextInputInstance>(null);

  // Android drops a focus asked for before the window settles.
  useEffect(() => {
    const focus = (): void => inputRef.current?.focus();
    if (Platform.OS !== 'android') {
      focus();
      return undefined;
    }
    const timer = setTimeout(focus, FIND_ANDROID_FOCUS_DELAY_MS);
    return (): void => clearTimeout(timer);
  }, []);

  const run = (action: () => Promise<void> | void): void => {
    if (isSaving) return;
    setIsSaving(true);
    Promise.resolve()
      .then(action)
      .then(dismiss, () => setIsSaving(false));
  };

  return (
    <TrayCard
      motion={motion}
      title={title}
      dragToClose={false}
      avoidKeyboard
      onDismiss={() => run(onQuiet)}
      footer={
        <View className='gap-y-1'>
          <TrayActionButton
            label='Save'
            tone='primary'
            disabled={isSaving}
            onPress={() => run(() => onSave(value))}
          />
          <TrayActionButton
            label={quietLabel}
            tone='quiet'
            disabled={isSaving}
            onPress={() => run(onQuiet)}
          />
        </View>
      }
    >
      <TrayCardSection last={hint === undefined}>
        <TrayTextField
          inputRef={inputRef}
          label='Recording name'
          value={value}
          onChangeText={setValue}
          placeholder={placeholder}
          autoCapitalize='sentences'
          returnKeyType='done'
          selectTextOnFocus
          onSubmitEditing={() => run(() => onSave(value))}
        />
      </TrayCardSection>
      {hint === undefined ? null : <TrayNote>{hint}</TrayNote>}
    </TrayCard>
  );
}

/** "Delete recording?": what goes, that it can't be undone, and the choice. */
function DeleteTray({
  target,
  onConfirm,
  onClosed,
}: {
  target: RecordingTarget;
  onConfirm: () => void;
  onClosed: () => void;
}): ReactElement {
  const { motion, close, dismiss } = useTrayClose(onClosed);
  const muted = colorOf(useCSSVariable(cssVar('muted')));

  return (
    <TrayCard
      motion={motion}
      title='Delete recording?'
      onDismiss={dismiss}
      footer={
        <View className='gap-y-1'>
          <TrayActionButton
            label='Delete recording'
            tone='danger'
            onPress={() => void close().then(onConfirm)}
          />
          <TrayActionButton label='Cancel' tone='quiet' onPress={dismiss} />
        </View>
      }
    >
      <TrayCardSection last={false}>
        <View className='flex-row items-center gap-3 px-4 py-3.5'>
          <View className='size-9 items-center justify-center rounded-lg bg-spaces-background'>
            <Mic size={ICON_SIZE.sm} color={muted} />
          </View>
          <View className='min-w-0 flex-1 gap-0.5'>
            <Text
              numberOfLines={1}
              className='text-body font-spaces-semibold text-spaces-foreground'
            >
              {target.title}
            </Text>
            <Text className='text-body-sm font-spaces-normal text-spaces-muted'>{target.meta}</Text>
          </View>
        </View>
      </TrayCardSection>
      <TrayNote>
        The audio, transcript and summary are deleted for good. This can’t be undone.
      </TrayNote>
    </TrayCard>
  );
}
