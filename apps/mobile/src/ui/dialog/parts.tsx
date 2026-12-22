import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import { useCSSVariable } from 'uniwind';

import { haptics } from '@/src/utils/haptics';

import { DIALOG_ACTION_HEIGHT, DIALOG_FIELD_UNDERLINE } from './constants';
import { useDialog } from './context';

/** What the dialog asks, at its top. */
function Title({ children }: { children: ReactNode }): ReactElement {
  return (
    <Text accessibilityRole='header' className='text-[20px] font-bold text-foreground'>
      {children}
    </Text>
  );
}

/** A line or two under the title on what the choice means. */
function Description({ children }: { children: ReactNode }): ReactElement {
  return <Text className='mt-1 text-[14px] text-secondary-foreground'>{children}</Text>;
}

export type DialogFieldProps = Omit<TextInputProps, 'style'> & {
  ref?: Ref<TextInput>;
  /** Beside the field, at its start: an icon or a preview of what is typed. */
  leading?: ReactNode;
  /** Shown under the field, which turns the line the error colour. */
  error?: string | null;
  /**
   * Focus as the dialog opens, so the keyboard comes up with it. A frame after
   * mounting rather than `autoFocus`, so the keyboard sets off with the card
   * instead of before its first frame.
   */
  focusOnOpen?: boolean;
};

/** A text field on a single line, underlined in the accent while it has focus. */
function Field({
  ref,
  leading,
  error = null,
  focusOnOpen = false,
  onFocus,
  onBlur,
  ...inputProps
}: DialogFieldProps): ReactElement {
  const accent = useCSSVariable('--color-spaces-accent-container-fill') as string;
  const outline = useCSSVariable('--color-spaces-outline-default') as string;
  const danger = useCSSVariable('--color-status-danger') as string;
  const placeholderColor = useCSSVariable('--color-secondary-foreground') as string;

  const inputRef = useRef<TextInput>(null);
  useImperativeHandle(ref, () => inputRef.current as TextInput, []);

  const [isFocused, setIsFocused] = useState(false);

  useEffect(() => {
    if (!focusOnOpen) return undefined;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return (): void => cancelAnimationFrame(frame);
  }, [focusOnOpen]);

  const underline = error !== null ? danger : isFocused ? accent : outline;

  return (
    <View className='mt-5'>
      <View className='flex-row items-center gap-3'>
        {leading}
        <TextInput
          ref={inputRef}
          placeholderTextColor={placeholderColor}
          {...inputProps}
          onFocus={event => {
            setIsFocused(true);
            onFocus?.(event);
          }}
          onBlur={event => {
            setIsFocused(false);
            onBlur?.(event);
          }}
          className='flex-1 py-2 text-[17px] text-foreground'
          style={{ borderBottomWidth: DIALOG_FIELD_UNDERLINE, borderBottomColor: underline }}
        />
      </View>
      {error !== null ? (
        <Text className='mt-2 text-sm text-status-danger' accessibilityLiveRegion='polite'>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

/** The dialog's buttons, in a row at its end. The main action goes last. */
function Actions({ children }: { children: ReactNode }): ReactElement {
  // Pulled out by the buttons' own padding, so their labels line up with the
  // text above rather than sitting inside it.
  return <View className='-mx-3 mt-5 flex-row items-center justify-end gap-1'>{children}</View>;
}

export type DialogActionTone = 'accent' | 'neutral' | 'destructive';

export type DialogActionProps = {
  children: string;
  onPress: () => void;
  /** `accent` (the default) for the main action, `neutral` beside it, `destructive` to delete. */
  tone?: DialogActionTone;
  disabled?: boolean;
  /** Shows a spinner in place of the label, and takes no presses. */
  busy?: boolean;
};

const TONE_COLORS = {
  accent: '--color-spaces-accent-text',
  neutral: '--color-secondary-foreground',
  destructive: '--color-status-danger',
} as const satisfies Record<DialogActionTone, string>;

/** A text button. */
function Action({
  children,
  onPress,
  tone = 'accent',
  disabled = false,
  busy = false,
}: DialogActionProps): ReactElement {
  const color = useCSSVariable(TONE_COLORS[tone]) as string;
  const isInert = disabled || busy;

  return (
    <Pressable
      className='min-w-16 items-center justify-center rounded-lg px-3 active:opacity-60'
      style={[styles.action, { opacity: disabled && !busy ? 0.4 : 1 }]}
      onPress={() => {
        void haptics.buttonTap();
        onPress();
      }}
      disabled={isInert}
      accessibilityRole='button'
      accessibilityLabel={children}
      accessibilityState={{ disabled: isInert, busy }}
    >
      {busy ? (
        <ActivityIndicator size='small' color={color} />
      ) : (
        <Text
          className={tone === 'neutral' ? 'text-[15px] font-semibold' : 'text-[15px] font-bold'}
          style={{ color }}
        >
          {children}
        </Text>
      )}
    </Pressable>
  );
}

/** A neutral button that closes the dialog, after its own `onPress` if it has one. */
function Close({
  children,
  onPress,
  disabled = false,
}: {
  children: string;
  onPress?: () => void;
  disabled?: boolean;
}): ReactElement {
  const { close } = useDialog('Dialog.Close');

  return (
    <Action
      tone='neutral'
      disabled={disabled}
      onPress={() => {
        onPress?.();
        close();
      }}
    >
      {children}
    </Action>
  );
}

const styles = StyleSheet.create({
  action: {
    height: DIALOG_ACTION_HEIGHT,
  },
});

export const DialogParts = { Title, Description, Field, Actions, Action, Close };
