import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';

import { useChatInputHandlers } from '@/src/components/input-composer';
import { composerNativeSetValue } from '@/src/components/input-composer/utils/conversation-input.utils';
import { useLatestRef } from '@/src/components/input-composer/utils/use-latest-ref';
import { useDictation, type DictationStatus } from '@/src/features/xyne-ai/hooks/useDictation';

import { consumeDictationEcho, queueDictationWrite } from '../model/typing-bar';

const PERMISSION_MESSAGE =
  'Allow microphone and speech recognition access in Settings to dictate messages.';

/** Stable for the bar's lifetime, so holding them never re-renders anything. */
type ComposerDictationControls = {
  /** Reports every native text change (typed, pasted or echoed) to the echo guard. */
  onNativeText: (text: string) => void;
  /** Stops dictation, keeping the text (used when another entry point opens). */
  interrupt: () => void;
  start: () => void;
  stop: () => void;
  cancel: () => void;
};

/**
 * Dictation for the typing bar. It runs only on an empty field, so it starts
 * from nothing and writes through the editor like a restored draft does.
 * Typing while it listens stops it; the editor echoing its own writes does not.
 * It stops, keeping the words, once the conversation is covered or the app goes to the background.
 */
function useComposerDictation(): { status: DictationStatus; controls: ComposerDictationControls } {
  const { inputRef } = useChatInputHandlers();
  const [text, setTextState] = useState('');
  // Every value written but not yet echoed back, oldest first.
  const pending = useRef<readonly string[]>([]);

  const setText = useCallback(
    (next: string): void => {
      pending.current = queueDictationWrite(pending.current, next);
      inputRef.current?.setValue(composerNativeSetValue(next, ''));
      setTextState(next);
    },
    [inputRef],
  );

  const dictation = useDictation(text, setText, { permissionMessage: PERMISSION_MESSAGE });
  const latest = useLatestRef(dictation);
  // Asking for the microphone, even when already granted, briefly backgrounds the app on Android.
  const starting = useRef(false);

  const onNativeText = useCallback(
    (next: string): void => {
      const idle = latest.current.status === 'idle';
      // Typed text only matters as dictation's starting point, and the mic is
      // only offered on a blank field, so idle keystrokes skip the re-render.
      if (!idle || next.trim() === '') setTextState(next);
      if (idle) {
        pending.current = [];
        return;
      }
      const result = consumeDictationEcho(next, pending.current);
      pending.current = result.pending;
      if (!result.echo) latest.current.interrupt();
    },
    [latest],
  );

  useFocusEffect(useCallback(() => (): void => latest.current.interrupt(), [latest]));
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background' && !starting.current) latest.current.interrupt();
    });
    return (): void => subscription.remove();
  }, [latest]);

  const controls = useMemo<ComposerDictationControls>(
    () => ({
      onNativeText,
      interrupt: (): void => latest.current.interrupt(),
      start: (): void => {
        pending.current = [];
        // Focus so the words show in the field as they are heard.
        inputRef.current?.focus();
        starting.current = true;
        void latest.current
          .start()
          .catch(() => undefined)
          .finally(() => {
            starting.current = false;
          });
      },
      stop: (): void => void latest.current.stop(),
      cancel: (): void => latest.current.cancel(),
    }),
    [inputRef, latest, onNativeText],
  );

  return { status: dictation.status, controls };
}

/**
 * Split so the field and "+" (which only hold controls) never re-render while
 * dictation runs; only what shows the status does.
 */
const ComposerDictationStatusContext = createContext<DictationStatus>('idle');
const ComposerDictationControlsContext = createContext<ComposerDictationControls | null>(null);

export const useComposerDictationStatus = (): DictationStatus =>
  useContext(ComposerDictationStatusContext);

export function useComposerDictationControls(): ComposerDictationControls {
  const controls = useContext(ComposerDictationControlsContext);
  if (!controls) {
    throw new Error('useComposerDictationControls must be used within <ComposerDictationProvider>');
  }
  return controls;
}

/**
 * Owns the bar's dictation. Transcript updates re-render only this provider;
 * `children` keeps its identity, so only status readers update.
 */
export function ComposerDictationProvider({ children }: { children: ReactNode }): ReactElement {
  const { status, controls } = useComposerDictation();
  return (
    <ComposerDictationControlsContext.Provider value={controls}>
      <ComposerDictationStatusContext.Provider value={status}>
        {children}
      </ComposerDictationStatusContext.Provider>
    </ComposerDictationControlsContext.Provider>
  );
}
