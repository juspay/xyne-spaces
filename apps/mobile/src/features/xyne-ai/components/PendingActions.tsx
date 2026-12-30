import { useState, type ReactElement } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { Check, Shield, X } from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';

import { haptics } from '@/src/utils/haptics';

import type { PendingAction } from '../api/xyneAIEvents';

// `server__tool-name` and `ns:tool_name` read as "Tool Name".
const toolLabel = (tool: string): string =>
  (tool.split('__').slice(1).join('__') || tool)
    .split(':')
    .at(-1)!
    .split(/[-_]/)
    .filter(Boolean)
    .map(word => word[0]!.toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');

const PARAMS_PREVIEW_HEIGHT = 128;

/**
 * What the action will run with: a preview, and all of it on "Show all". Says once everything has
 * been on screen: at once when it fits, otherwise after "Show all".
 */
const ActionParams = ({
  params,
  onAllShown,
}: {
  params: PendingAction['params'];
  onAllShown: () => void;
}): ReactElement => {
  const [isTall, setIsTall] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);

  return (
    <View className='overflow-hidden rounded-lg bg-secondary'>
      {/* Never scrolls: it is here because it reports the height of the text it clips. */}
      <ScrollView
        scrollEnabled={false}
        style={isExpanded ? undefined : { maxHeight: PARAMS_PREVIEW_HEIGHT }}
        contentContainerClassName='p-2'
        onContentSizeChange={(_, height): void => {
          const tall = height > PARAMS_PREVIEW_HEIGHT;
          setIsTall(tall);
          if (!tall || isExpanded) onAllShown();
        }}
      >
        <Text className='font-mono text-[11px] text-secondary-foreground'>
          {JSON.stringify(params, null, 2)}
        </Text>
      </ScrollView>
      {isTall ? (
        <Pressable
          accessibilityRole='button'
          onPress={(): void => {
            if (!isExpanded) onAllShown();
            setIsExpanded(open => !open);
          }}
          className='items-center border-t border-border py-2 active:opacity-60'
        >
          <Text className='text-[13px] text-foreground'>
            {isExpanded ? 'Show less' : 'Show all'}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
};

const PendingActionCard = ({
  action,
  onRespond,
}: {
  action: PendingAction;
  onRespond: (action: PendingAction, approved: boolean) => Promise<void>;
}): ReactElement => {
  const decision = action.resolution;
  const [isSending, setIsSending] = useState(false);
  const [failed, setFailed] = useState(false);
  // Approving what was not fully on screen is not consent to it: off until it all has been.
  const [allShown, setAllShown] = useState(false);
  const muted = useCSSVariable('--color-secondary-foreground') as string;

  const respond = (approved: boolean): void => {
    void haptics.buttonTap();
    setIsSending(true);
    setFailed(false);
    // On success the turn records the decision, which replaces the buttons.
    onRespond(action, approved)
      .catch((): void => setFailed(true))
      .finally((): void => setIsSending(false));
  };

  if (decision) {
    return (
      <View className='flex-row items-center gap-2'>
        {decision === 'approved' ? (
          <Check size={14} color={muted} />
        ) : (
          <X size={14} color={muted} />
        )}
        <Text className='text-[13px] text-secondary-foreground'>
          {toolLabel(action.tool)} {decision}
        </Text>
      </View>
    );
  }

  return (
    <View className='gap-2 rounded-xl border border-border p-3'>
      <View className='flex-row items-center gap-2'>
        <Shield size={14} color={muted} />
        <Text className='min-w-0 flex-1 text-[14px] text-foreground'>
          The agent wants to <Text className='font-medium'>{toolLabel(action.tool)}</Text> using{' '}
          <Text className='font-medium'>{action.serverType || 'an unknown server'}</Text>
        </Text>
      </View>
      {/* The label above is made readable; this is exactly what will be called. */}
      <Text selectable className='font-mono text-[11px] text-secondary-foreground'>
        {action.tool}
      </Text>
      <ActionParams params={action.params} onAllShown={(): void => setAllShown(true)} />
      {allShown ? null : (
        <Text className='text-[13px] text-secondary-foreground'>Show all of it to approve.</Text>
      )}
      {failed ? (
        <Text className='text-[13px] text-settings-icon-red'>
          Could not send your answer. Try again.
        </Text>
      ) : null}
      <View className='flex-row gap-2'>
        <Pressable
          accessibilityRole='button'
          disabled={isSending || !allShown}
          accessibilityState={{ disabled: isSending || !allShown }}
          onPress={(): void => respond(true)}
          className={`min-h-[40px] flex-1 items-center justify-center rounded-lg bg-brand active:opacity-70 ${allShown ? '' : 'opacity-40'}`}
        >
          {isSending ? (
            <ActivityIndicator size='small' color='#fff' />
          ) : (
            <Text className='text-[14px] font-medium text-white'>Approve</Text>
          )}
        </Pressable>
        <Pressable
          accessibilityRole='button'
          disabled={isSending}
          onPress={(): void => respond(false)}
          className='min-h-[40px] flex-1 items-center justify-center rounded-lg bg-secondary active:opacity-70'
        >
          <Text className='text-[14px] font-medium text-foreground'>Decline</Text>
        </Pressable>
      </View>
    </View>
  );
};

export const PendingActions = ({
  actions,
  onRespond,
}: {
  actions: PendingAction[];
  onRespond: (action: PendingAction, approved: boolean) => Promise<void>;
}): ReactElement => (
  <View className='gap-2'>
    {actions.map(action => (
      <PendingActionCard key={action.id} action={action} onRespond={onRespond} />
    ))}
  </View>
);
