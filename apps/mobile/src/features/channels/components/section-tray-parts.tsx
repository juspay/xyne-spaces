import { useValue } from '@legendapp/state/react';
import { Lock } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Pressable, Text, TextInput, View, type TextInputInstance } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { SECTION_NAME_MAX_LENGTH } from '@/src/components/chat/channel-list/section-sheet-parts';
import { ICON_SIZE } from '@/src/design-system';
import { Checkbox } from '@/src/ui/checkbox';
import { HashGlyph } from '@/src/ui/icons';
import { BackHeader, OptionRow, TrayTitle, TRAY_ROW_HEIGHT } from '@/src/ui/tray/parts';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

import { channelAllIds$, channelRow$ } from '../state/rows-store';

const BUTTON_HEIGHT = 48;

// Shared with the other trays; re-exported so this feature's imports stay put.
export { BackHeader, OptionRow, TrayTitle, TRAY_ROW_HEIGHT };

type NameInputProps = {
  value: string;
  onChangeText: (value: string) => void;
  onSubmitEditing: () => void;
  placeholder?: string;
  error?: string | null;
  /** Focus as the view arrives, so the keyboard comes up with it. */
  focusOnArrive?: boolean;
};

/** The text field the section views share. */
export function NameInput({
  value,
  onChangeText,
  onSubmitEditing,
  placeholder = 'Name the section',
  error = null,
  focusOnArrive = false,
}: NameInputProps): ReactElement {
  const placeholderColor = useCSSVariable('--color-spaces-muted') as string;
  const inputRef = useRef<TextInputInstance>(null);

  // A tray mounts a view only while it is showing, so mounting is arriving.
  // One frame later rather than `autoFocus` on the input: the card is still
  // morphing into this view, and focusing in the same frame fights its layout.
  useEffect(() => {
    if (!focusOnArrive) return undefined;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return (): void => cancelAnimationFrame(frame);
  }, [focusOnArrive]);

  return (
    <View>
      <TextInput
        ref={inputRef}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={placeholderColor}
        maxLength={SECTION_NAME_MAX_LENGTH}
        autoCapitalize='sentences'
        returnKeyType='done'
        onSubmitEditing={onSubmitEditing}
        accessibilityLabel={placeholder}
        className='h-11 rounded-field bg-spaces-surface px-4 text-body font-spaces-normal text-spaces-foreground'
      />
      {error !== null ? (
        <Text className='px-4 pt-2 text-body-xs font-spaces-normal text-spaces-accent'>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

type ButtonProps = {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  /** `neutral` is the quiet counterpart, like Cancel beside Delete. */
  tone?: 'accent' | 'neutral';
};

/** A full-width pill; dims to the surface colour when it cannot be pressed. */
export function PillButton({
  label,
  onPress,
  disabled = false,
  tone = 'accent',
}: ButtonProps): ReactElement {
  const onAccent = useCSSVariable('--color-spaces-accent-foreground') as string;
  const isAccent = tone === 'accent' && !disabled;

  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      className={cn(
        'items-center justify-center rounded-full',
        isAccent ? 'bg-spaces-accent' : 'bg-spaces-surface',
      )}
      style={{ height: BUTTON_HEIGHT }}
    >
      <Text
        className={cn(
          'text-h4 font-spaces-semibold',
          !isAccent && (disabled ? 'text-spaces-muted' : 'text-spaces-foreground'),
        )}
        style={isAccent ? { color: onAccent } : undefined}
      >
        {label}
      </Text>
    </Pressable>
  );
}

type ChannelOptionProps = {
  id: string;
  checked: boolean;
  onToggle: (id: string) => void;
};

/** One channel in a multi-select list. */
export function ChannelOption({ id, checked, onToggle }: ChannelOptionProps): ReactElement {
  const name = useValue(() => channelRow$(id).name.get());
  const isPrivate = useValue(() => channelRow$(id).isPrivate.get());
  const muted = useCSSVariable('--color-spaces-muted') as string;

  return (
    <OptionRow
      label={name ?? ''}
      highlighted={checked}
      leading={
        isPrivate ? (
          <Lock size={ICON_SIZE.md} color={muted} strokeWidth={2} />
        ) : (
          <HashGlyph size={ICON_SIZE.md} color={muted} />
        )
      }
      trailing={<Checkbox checked={checked} />}
      onPress={() => onToggle(id)}
    />
  );
}

/**
 * Every channel id, alphabetically and optionally narrowed by a query.
 *
 * Alphabetical so the list does not reshuffle under the finger as activity
 * arrives while a tray is open.
 */
export function useChannelIds(query = ''): string[] {
  const allIds = useValue(channelAllIds$);
  const sorted = useMemo(
    () =>
      [...allIds].sort((a, b) =>
        (channelRow$(a).name.peek() ?? '').localeCompare(channelRow$(b).name.peek() ?? ''),
      ),
    [allIds],
  );

  return useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle.length === 0) return sorted;
    return sorted.filter(id => (channelRow$(id).name.peek() ?? '').toLowerCase().includes(needle));
  }, [query, sorted]);
}

/** A set of ticked channel ids with a stable toggle. */
export function useChannelSelection(
  initial: Iterable<string> = [],
): readonly [ReadonlySet<string>, (id: string) => void] {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(initial));

  const toggle = useCallback((id: string) => {
    void haptics.toggleOn();
    setSelected(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  return [selected, toggle] as const;
}
