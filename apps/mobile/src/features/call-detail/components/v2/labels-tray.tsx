import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type TextInputInstance,
} from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar, useIsDark } from '@/src/design-system';
import { PlusGlyph } from '@/src/ui/icons';
import { Tray } from '@/src/ui/tray';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

import type { CallLabel } from '../../hooks/use-call-labels';
import { normalizeLabelInput } from '../../utils/call-detail-format';
import { LabelPill, SuggestedLabelPill } from './label-pills';

const MAX_LABELS = 10;
const MAX_LABEL_LENGTH = 40;
const DARK_BACKDROP_OPACITY = 0.6;

/**
 * A call's labels, in a tray from Call details: a field to add one, the
 * labels on the call to take off, and the ones AI suggests to keep or
 * dismiss. Every change applies at once; there is nothing to save.
 */
export function LabelsTray({
  open,
  onOpenChange,
  labels,
  suggestions,
  onChange,
  onKeepSuggestion,
  onDismissSuggestion,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  labels: readonly CallLabel[];
  suggestions: readonly CallLabel[];
  /** The labels to keep: ids of applied ones, and names of new ones. */
  onChange: (next: string[]) => void;
  onKeepSuggestion: (id: string) => void;
  onDismissSuggestion: (id: string) => void;
}): ReactElement {
  const isDark = useIsDark();
  const pageColor = useCSSVariable(
    cssVar(isDark ? 'background' : 'background-secondary'),
  ) as string;

  return (
    <Tray.Root open={open} onOpenChange={onOpenChange}>
      <Tray.Content
        backgroundColor={pageColor}
        // A dark page is near black, so the usual dimming barely shows and the tray blends into it.
        {...(isDark ? { backdropOpacity: DARK_BACKDROP_OPACITY } : {})}
      >
        {/* Mounted per open, so a half-typed label doesn't greet the next one. */}
        {open ? (
          <Tray.Body>
            <LabelsView
              labels={labels}
              suggestions={suggestions}
              onChange={onChange}
              onKeepSuggestion={onKeepSuggestion}
              onDismissSuggestion={onDismissSuggestion}
            />
          </Tray.Body>
        ) : null}
      </Tray.Content>
    </Tray.Root>
  );
}

function LabelsView({
  labels,
  suggestions,
  onChange,
  onKeepSuggestion,
  onDismissSuggestion,
}: {
  labels: readonly CallLabel[];
  suggestions: readonly CallLabel[];
  onChange: (next: string[]) => void;
  onKeepSuggestion: (id: string) => void;
  onDismissSuggestion: (id: string) => void;
}): ReactElement {
  const muted = useCSSVariable(cssVar('muted')) as string;
  const onAccent = useCSSVariable(cssVar('accent-foreground')) as string;
  const inputRef = useRef<TextInputInstance>(null);
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  // One frame after arriving rather than `autoFocus`: the card is still
  // springing open, and focusing in the same frame fights its layout.
  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return (): void => cancelAnimationFrame(frame);
  }, []);

  const ids = labels.map(label => label.id);
  const name = normalizeLabelInput(draft);
  const atLimit = labels.length >= MAX_LABELS;

  const add = (): void => {
    if (!name) return;
    if (labels.some(label => label.name.toLowerCase() === name.toLowerCase())) {
      setDraft('');
      setNotice(`${name} is already on this call.`);
      return;
    }
    if (atLimit) {
      setNotice(`A call can have up to ${MAX_LABELS} labels.`);
      return;
    }
    void haptics.selection();
    onChange([...ids, name]);
    setDraft('');
    setNotice(null);
  };

  return (
    <ScrollView
      className='px-4'
      style={{ flexShrink: 1 }}
      contentContainerStyle={{ paddingBottom: 16 }}
      keyboardShouldPersistTaps='handled'
      bounces={false}
    >
      <View className='gap-0.5 px-1 pt-5'>
        <Text
          accessibilityRole='header'
          className='text-h3 font-spaces-semibold text-spaces-foreground'
        >
          Labels
        </Text>
        <Text className='text-body-sm font-spaces-normal text-spaces-muted'>
          {"Tag this call so it's easy to find later."}
        </Text>
      </View>

      <View className='mt-4 flex-row items-center gap-2'>
        <TextInput
          ref={inputRef}
          value={draft}
          onChangeText={text => {
            setDraft(text);
            if (notice) setNotice(null);
          }}
          placeholder='Add a label'
          placeholderTextColor={muted}
          maxLength={MAX_LABEL_LENGTH}
          autoCapitalize='none'
          autoCorrect={false}
          returnKeyType='done'
          submitBehavior='submit'
          onSubmitEditing={add}
          accessibilityLabel='Add a label'
          className='h-11 flex-1 rounded-field bg-spaces-background px-4 text-body font-spaces-normal text-spaces-foreground dark:bg-spaces-surface'
        />
        <Pressable
          accessibilityRole='button'
          accessibilityLabel='Add the label'
          accessibilityState={{ disabled: !name }}
          disabled={!name}
          onPress={add}
          className={cn(
            'size-11 items-center justify-center rounded-full bg-spaces-accent active:opacity-pressed',
            !name && 'opacity-40',
          )}
        >
          <PlusGlyph size={ICON_SIZE.md} color={onAccent} />
        </Pressable>
      </View>
      {notice ? (
        <Text className='px-4 pt-2 text-body-xs font-spaces-normal text-spaces-muted'>
          {notice}
        </Text>
      ) : null}

      <Text className='px-3.5 pb-2 pt-4 text-body-xs font-spaces-semibold uppercase tracking-wide text-spaces-muted'>
        {`On this call · ${labels.length}/${MAX_LABELS}`}
      </Text>
      <View className='min-h-[52px] flex-row flex-wrap items-center gap-2 rounded-2xl bg-spaces-background p-3 dark:bg-spaces-surface'>
        {labels.length > 0 ? (
          labels.map(label => (
            <LabelPill
              key={label.id}
              name={label.name}
              onRemove={() => onChange(ids.filter(id => id !== label.id))}
            />
          ))
        ) : (
          <Text className='px-1 text-body-sm font-spaces-normal text-spaces-muted'>
            No labels yet.
          </Text>
        )}
      </View>

      {suggestions.length > 0 ? (
        <>
          <Text className='px-3.5 pb-2 pt-4 text-body-xs font-spaces-semibold uppercase tracking-wide text-spaces-muted'>
            Suggested
          </Text>
          <View className='flex-row flex-wrap gap-2 rounded-2xl bg-spaces-background p-3 dark:bg-spaces-surface'>
            {suggestions.map(label => (
              <SuggestedLabelPill
                key={label.id}
                name={label.name}
                onKeep={() => onKeepSuggestion(label.id)}
                onDismiss={() => onDismissSuggestion(label.id)}
              />
            ))}
          </View>
        </>
      ) : null}
    </ScrollView>
  );
}
