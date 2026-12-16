import { useMemo, useState, type ChangeEvent, type FormEvent, type ReactElement } from 'react';
import { Hash, Lock, MessageCircle, Search, X } from 'lucide-react';
import { FolderAi } from '@xyne/icons';
import { toast } from '@/utils/toast';
import { ChannelVisibility } from '@xyne/shared';
import { Button } from '../../ui/Button';
import { Checkbox } from '../../ui/Checkbox/Checkbox';
import Tooltip from '../../ui/Tooltip';
import { cn } from '../../../utils/classNames';
import { useZero } from '../../../hooks/useZero';
import { mutators } from '../../../zero/mutators';
import { keyBetween, isDMChannel, getDMSearchableName } from '../ChatDirectory/ChatDirectory.utils';
import { settleMutation, surfaceMutationError } from '../../../utils/zeroMutationToast';
import { SectionEmojiPicker } from '../SectionEmojiPicker';
import type { VisibleChannel } from '../../../machines/stateMachine';
import { useChannelDisplayName } from '../../../hooks/useChannelDisplayName';
import { useAuthContextValues } from '../../../hooks/useAuth';
import { useUsers } from '../../../hooks/useUsers';
import { getUserDisplayName } from '../../../utils/userDisplayName';

const MOVE_CHUNK_SIZE = 200;

interface CreateSectionDialogProps {
  channels: VisibleChannel[];
  existingNames: string[];
  lastSectionPosition: string | null;
  prioritizeType?: 'dm' | 'channel';
  onClose: () => void;
  initialName?: string;
  initialEmoji?: string;
  initialSelectedChannelIds?: readonly string[];
  onUseSuggestions?: (draft: { name: string; emoji: string; selectedChannelIds: string[] }) => void;
}

const ChannelRow = ({
  channel,
  selected,
  onToggle,
}: {
  channel: VisibleChannel;
  selected: boolean;
  onToggle: () => void;
}): ReactElement => {
  const { userID } = useAuthContextValues();
  const { displayName } = useChannelDisplayName(channel, userID);
  const isDM = isDMChannel(channel.scopeType);
  return (
    <label className='flex cursor-pointer items-center gap-2 px-3 py-2 hover:bg-sidebar-item-hover'>
      <Checkbox
        checked={selected}
        onChange={onToggle}
        ariaLabel={`Include ${displayName}`}
        label=''
        data-track-category='CHAT_SIDEBAR'
        data-track-name='CREATE_SECTION_TOGGLE_CHANNEL'
      />
      <span className='shrink-0 text-muted-foreground'>
        {isDM ? (
          <MessageCircle size={14} />
        ) : channel.visibility === ChannelVisibility.PRIVATE ? (
          <Lock size={14} />
        ) : (
          <Hash size={14} />
        )}
      </span>
      <span className='flex-1 truncate text-sm text-foreground'>{displayName}</span>
    </label>
  );
};

export const CreateSectionDialog = ({
  channels,
  existingNames,
  lastSectionPosition,
  prioritizeType = 'channel',
  onClose,
  initialName,
  initialEmoji,
  initialSelectedChannelIds,
  onUseSuggestions,
}: CreateSectionDialogProps): ReactElement => {
  const zero = useZero();
  const [name, setName] = useState(initialName ?? '');
  const [emoji, setEmoji] = useState(initialEmoji ?? '');
  const [touched, setTouched] = useState(false);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(initialSelectedChannelIds ?? []),
  );
  const { userID } = useAuthContextValues();
  const allUsers = useUsers();

  const trimmedName = name.trim();
  const isDuplicateName = existingNames.some(
    n => n.trim().toLowerCase() === trimmedName.toLowerCase(),
  );
  const nameError =
    trimmedName.length === 0
      ? 'Section name is required'
      : trimmedName.length > 50
        ? 'Section name must be 50 characters or less'
        : isDuplicateName
          ? 'A section with this name already exists'
          : null;
  const showError = touched && !!nameError;

  const userMap = useMemo(
    () => new Map(allUsers.map(u => [u.id, getUserDisplayName(u)])),
    [allUsers],
  );

  const filteredChannels = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const base = !q
      ? channels
      : channels.filter(c => getDMSearchableName(c, userMap, userID).toLowerCase().includes(q));
    const preferDM = prioritizeType === 'dm';
    return [...base].sort((a, b) => {
      const aSelected = selected.has(a.id) ? 0 : 1;
      const bSelected = selected.has(b.id) ? 0 : 1;
      if (aSelected !== bSelected) return aSelected - bSelected;
      const aIsDM = isDMChannel(a.scopeType);
      const bIsDM = isDMChannel(b.scopeType);
      if (aIsDM === bIsDM) return 0;
      if (preferDM) return aIsDM ? -1 : 1;
      return aIsDM ? 1 : -1;
    });
  }, [channels, filter, selected, userMap, userID, prioritizeType]);

  const allFilteredSelected =
    filteredChannels.length > 0 && filteredChannels.every(c => selected.has(c.id));

  const itemLabel = 'channels & DMs';
  const itemLabelTitle = 'Channels & DMs';

  const toggleChannel = (id: string): void => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = (): void => {
    setSelected(prev => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        filteredChannels.forEach(c => next.delete(c.id));
      } else {
        filteredChannels.forEach(c => next.add(c.id));
      }
      return next;
    });
  };

  const handleSubmit = (e: FormEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    if (nameError) {
      setTouched(true);
      return;
    }

    const sectionId = crypto.randomUUID();
    const timestamp = Date.now();

    // Fired in call order and awaited together: Zero applies a client's mutations in the
    // order they were called, so the moves land after the create without waiting for its
    // server round trip. Awaiting here only reports failures.
    const sectionCreated = surfaceMutationError(
      zero.mutate(
        mutators.channelSection.create({
          id: sectionId,
          name: trimmedName,
          emoji: emoji.trim() || null,
          position: keyBetween(lastSectionPosition, null),
          timestamp,
        }),
      ),
    );

    const channelIds = [...selected];
    let prevKey: string | null = null;
    const moves = [];
    for (let i = 0; i < channelIds.length; i += MOVE_CHUNK_SIZE) {
      const items = channelIds.slice(i, i + MOVE_CHUNK_SIZE).map(channelId => {
        const position = keyBetween(prevKey, null);
        prevKey = position;
        return { channelId, position };
      });
      moves.push(
        settleMutation(
          zero.mutate(mutators.channel.moveManyToSection({ sectionId, items, timestamp })),
        ),
      );
    }

    void (async (): Promise<void> => {
      const [created, ...moved] = await Promise.all([sectionCreated, ...moves]);
      if (!created) return;

      const failedChunks = moved.filter(ok => !ok).length;
      if (failedChunks > 0) {
        toast.error("Couldn't add some channels to the section. Try adding them again.");
      }
    })();

    if (selected.size === 0) {
      toast(
        'Tip: drag dms/channels from the sidebar and drop them into your section to add them.',
        { duration: 5000 },
      );
    }

    onClose();
  };

  return (
    <form onSubmit={handleSubmit} className='space-y-4 p-4' data-testid='create-section-dialog'>
      <div className='flex items-start justify-between gap-2'>
        <div className='text-xl font-medium text-foreground'>Create a section</div>
        <button
          type='button'
          onClick={onClose}
          aria-label='Close'
          data-track-category='CHAT_SIDEBAR'
          data-track-name='CLOSE_CREATE_SECTION'
          className='-mr-1 -mt-1 shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
        >
          <X className='size-5' />
        </button>
      </div>

      {onUseSuggestions && (
        <button
          type='button'
          onClick={() => onUseSuggestions({ name, emoji, selectedChannelIds: [...selected] })}
          data-track-category='CHAT_SIDEBAR'
          data-track-name='CREATE_SECTION_USE_SUGGESTIONS'
          className='flex w-full items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-left text-sm transition-colors hover:bg-muted'
        >
          <FolderAi size={16} className='shrink-0 text-primary' />
          <span className='flex-1 text-foreground'>Prefer we group them for you?</span>
          <span className='shrink-0 text-xs text-muted-foreground'>Suggest sections →</span>
        </button>
      )}

      <div className='space-y-1.5'>
        <label htmlFor='section-name' className='block text-sm font-medium text-foreground'>
          Section name
        </label>
        <div
          className={cn(
            'flex items-center gap-1 rounded-md border bg-background px-2 transition-colors',
            showError
              ? 'border-destructive'
              : 'border-border focus-within:ring-2 focus-within:ring-ring',
          )}
        >
          <SectionEmojiPicker value={emoji} onChange={setEmoji} trackName='CREATE_SECTION_EMOJI' />
          <input
            id='section-name'
            value={name}
            onChange={(e: ChangeEvent<HTMLInputElement>) => {
              setName(e.target.value);
              setTouched(true);
            }}
            onKeyDown={e => {
              if (
                e.key === 'Backspace' &&
                emoji &&
                e.currentTarget.selectionStart === 0 &&
                e.currentTarget.selectionEnd === 0
              ) {
                e.preventDefault();
                setEmoji('');
              }
            }}
            placeholder='Ex: Project Beta'
            maxLength={50}
            autoFocus
            autoComplete='off'
            aria-invalid={showError}
            data-track-category='CHAT_SIDEBAR'
            data-track-name='CREATE_SECTION_NAME'
            className='flex-1 border-0 bg-transparent py-2 text-sm text-foreground outline-hidden placeholder:text-muted-foreground'
          />
        </div>
        {showError && <p className='text-sm text-destructive'>{nameError}</p>}
      </div>

      <div className='space-y-1.5'>
        <div className='text-sm font-medium text-foreground'>{itemLabelTitle} in this section</div>

        <div className='flex items-center gap-2 rounded-md border border-border bg-background px-2 focus-within:ring-2 focus-within:ring-ring'>
          <Search className='size-4 shrink-0 text-muted-foreground' />
          <input
            value={filter}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setFilter(e.target.value)}
            placeholder='Filter by name…'
            autoComplete='off'
            data-track-category='CHAT_SIDEBAR'
            data-track-name='CREATE_SECTION_FILTER_CHANNELS'
            className='flex-1 border-0 bg-transparent py-2 text-sm text-foreground outline-hidden placeholder:text-muted-foreground'
          />
        </div>

        <div className='rounded-md border border-border'>
          <label className='flex cursor-pointer items-center justify-between gap-2 border-b border-border px-3 py-2'>
            <span className='flex items-center gap-2 text-sm font-medium text-foreground'>
              <Checkbox
                checked={allFilteredSelected}
                indeterminate={selected.size > 0 && !allFilteredSelected}
                onChange={toggleSelectAll}
                ariaLabel='Select all channels'
                label=''
                data-track-category='CHAT_SIDEBAR'
                data-track-name='CREATE_SECTION_SELECT_ALL'
              />
              Select all
            </span>
            <span className='text-xs text-muted-foreground'>{selected.size} selected</span>
          </label>
          <div className='max-h-64 overflow-y-auto'>
            {filteredChannels.length === 0 ? (
              <div className='px-3 py-6 text-center text-sm text-muted-foreground'>
                No {itemLabel} found
              </div>
            ) : (
              filteredChannels.map(channel => (
                <ChannelRow
                  key={channel.id}
                  channel={channel}
                  selected={selected.has(channel.id)}
                  onToggle={() => toggleChannel(channel.id)}
                />
              ))
            )}
          </div>
        </div>
      </div>

      <div className='flex items-center justify-end gap-3 pt-2'>
        <Button type='button' variant='outline' size='default' onClick={onClose}>
          Cancel
        </Button>
        <Tooltip content={nameError ?? ''} side='top' {...(!nameError && { open: false })}>
          <span className='inline-flex'>
            <Button
              type='submit'
              variant='default'
              size='default'
              trackId='create_section'
              disabled={!!nameError}
              className={cn(!!nameError && 'pointer-events-none')}
            >
              Create section
            </Button>
          </span>
        </Tooltip>
      </div>
    </form>
  );
};

export default CreateSectionDialog;
