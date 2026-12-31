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
  type TextInputInstance,
  type TextInputProps,
} from 'react-native';
import { useCSSVariable } from 'uniwind';

import { haptics } from '@/src/utils/haptics';

import {
  DIALOG_ACTION_DISABLED_OPACITY,
  DIALOG_ACTION_HEIGHT,
  DIALOG_FIELD_UNDERLINE,
} from './constants';

const FIELD_PADDING_BOTTOM = 8;
import { useDialog } from './context';

/** What the dialog asks, at its top. */
function Title({ children }: { children: ReactNode }): ReactElement {
  return (
    <Text
      accessibilityRole='header'
      className='text-h3 font-spaces-semibold text-spaces-foreground'
    >
      {children}
    </Text>
  );
}

/** A line or two under the title on what the choice means. */
function Description({ children }: { children: ReactNode }): ReactElement {
  return <Text className='mt-1 text-body-sm font-spaces-normal text-spaces-muted'>{children}</Text>;
}

export type DialogFieldProps = Omit<TextInputProps, 'style'> & {
  ref?: Ref<TextInputInstance>;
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

/**
 * A text field on a single line: a hairline under it at rest, the accent and
 * thicker while it has focus, the danger colour with an error.
 */
function Field({
  ref,
  leading,
  error = null,
  focusOnOpen = false,
  onFocus,
  onBlur,
  ...inputProps
}: DialogFieldProps): ReactElement {
  const accent = useCSSVariable('--color-spaces-accent') as string;
  const rest = useCSSVariable('--color-spaces-border') as string;
  const danger = useCSSVariable('--color-spaces-danger') as string;
  const placeholderColor = useCSSVariable('--color-spaces-subtle') as string;

  const inputRef = useRef<TextInputInstance>(null);
  useImperativeHandle(ref, () => inputRef.current as TextInputInstance, []);

  const [isFocused, setIsFocused] = useState(false);

  useEffect(() => {
    if (!focusOnOpen) return undefined;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return (): void => cancelAnimationFrame(frame);
  }, [focusOnOpen]);

  const underline = error !== null ? danger : isFocused ? accent : rest;
  const isThick = error !== null || isFocused;
  // The text stays put as the line thickens: what the line gains, the padding gives.
  const lineWidth = isThick ? DIALOG_FIELD_UNDERLINE.focused : DIALOG_FIELD_UNDERLINE.rest;
  const paddingBottom = FIELD_PADDING_BOTTOM + DIALOG_FIELD_UNDERLINE.focused - lineWidth;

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
          className='flex-1 pt-2 text-[17px] font-spaces-normal text-spaces-foreground'
          style={{ paddingBottom, borderBottomWidth: lineWidth, borderBottomColor: underline }}
        />
      </View>
      {error !== null ? (
        <Text
          className='mt-2 text-body-sm font-spaces-normal text-spaces-danger'
          accessibilityLiveRegion='polite'
        >
          {error}
        </Text>
      ) : null}
    </View>
  );
}

/** The dialog's buttons, in a row at its end. The main action goes last. */
function Actions({ children }: { children: ReactNode }): ReactElement {
  return <View className='mt-6 flex-row items-center justify-end gap-2'>{children}</View>;
}

export type DialogActionTone = 'accent' | 'neutral' | 'destructive';

export type DialogActionProps = {
  children: string;
  onPress: () => void;
  /**
   * `accent` (the default) for the main action and `destructive` to delete,
   * both filled; `neutral` beside them, a plain label with no fill.
   */
  tone?: DialogActionTone;
  disabled?: boolean;
  /** Shows a spinner in place of the label, and takes no presses. */
  busy?: boolean;
};

const FILL_COLORS = {
  accent: '--color-spaces-accent',
  destructive: '--color-spaces-danger',
} as const;

/**
 * A button. The main action is a filled pill once it can be pressed; while
 * disabled it has no fill at all, only its label, faded, so a pill never
 * stands for something you can't do yet. The neutral one is only its label,
 * in the text colour, with a soft fill while pressed.
 */
function Action({
  children,
  onPress,
  tone = 'accent',
  disabled = false,
  busy = false,
}: DialogActionProps): ReactElement {
  const fill = useCSSVariable(
    FILL_COLORS[tone === 'destructive' ? 'destructive' : 'accent'],
  ) as string;
  const onFill = useCSSVariable('--color-spaces-accent-foreground') as string;
  const foreground = useCSSVariable('--color-spaces-foreground') as string;
  const isInert = disabled || busy;
  const isOff = disabled && !busy;
  // Its size and weight come from its tone and never change, so it keeps its
  // place as it fills: only the fill and the label's colour follow `disabled`.
  const isMain = tone !== 'neutral';
  // Filled only when it can act: disabled, the main action is a plain label.
  const isFilled = isMain && !isOff;

  const background = isFilled ? fill : undefined;
  const labelColor = isFilled ? onFill : foreground;

  return (
    <Pressable
      className={
        isMain
          ? 'min-w-20 items-center justify-center rounded-full px-5 active:opacity-pressed'
          : 'min-w-16 items-center justify-center rounded-full px-4 active:bg-spaces-fill'
      }
      style={[
        styles.action,
        background ? { backgroundColor: background } : null,
        isOff ? styles.off : null,
      ]}
      onPress={() => {
        void haptics.buttonTap();
        onPress();
      }}
      disabled={isInert}
      accessibilityRole='button'
      accessibilityLabel={children}
      accessibilityState={{ disabled: isInert, busy }}
    >
      {/* The label stays, unseen, under the spinner, so the button keeps its width. */}
      <Text
        className={isMain ? 'text-body font-spaces-semibold' : 'text-body font-spaces-medium'}
        style={{ color: labelColor, opacity: busy ? 0 : 1 }}
      >
        {children}
      </Text>
      {busy ? (
        <View style={styles.spinner} pointerEvents='none'>
          <ActivityIndicator size='small' color={labelColor} />
        </View>
      ) : null}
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
  off: {
    opacity: DIALOG_ACTION_DISABLED_OPACITY,
  },
  spinner: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export const DialogParts = { Title, Description, Field, Actions, Action, Close };
