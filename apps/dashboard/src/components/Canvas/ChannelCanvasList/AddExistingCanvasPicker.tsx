import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FilePlus2, FolderInput, FileText, Globe, Loader2, Lock, Plus, Search } from 'lucide-react';
import { CanvasRole, CanvasVisibility } from '@xyne/shared';
import type { Canvas, CanvasFolder } from '../Canvas.types';
import { getCanvasTabHiddenKind } from '../canvasFilters';
import { Popover } from '../../ui/Popover';
import { Checkbox } from '../../ui/Checkbox/Checkbox';
import { Button } from '../../ui/Button';
import { Tooltip } from '../../ui/Tooltip/Tooltip';
import Input from '../../ui/Input';
import { DelayedSpinner } from '../../ui/DelayedSpinner';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../ui/dropdown-menu';
import { cn } from '../../../utils/classNames';
import { useAuth } from '../../../hooks/useAuth';
import { useUsers } from '../../../hooks/useUsers';
import { useDebouncedValue } from '../../../hooks/useDebouncedValue';
import { useCachedQuery } from '../../../hooks/useCachedQuery';
import { queries } from '../../../zero/queries';
import { getUserDisplayName } from '../../../utils/userDisplayName';
import {
  formatCanvasEditedTime,
  getCanvasActivityTime,
  getCanvasDateSection,
  getInitials,
  getUserBadgeClassName,
} from '../canvasActivity';

/** Most recent canvases listed before the user searches. */
const PICKER_LIMIT = 50;
/**
 * How many more canvases a search loads at a time. Titles are encrypted in the database, so
 * a search can't run in the query: the picker raises the query's limit by this much until
 * every canvas is loaded, and matches the (decrypted) titles here, as the Canvases page does.
 */
const PICKER_SEARCH_PAGE = 200;
/**
 * How many canvases a search looks through before it stops and asks, so a typo doesn't
 * load the whole history. "Keep searching" looks through this many more.
 */
const PICKER_SEARCH_CAP = 1000;
/** Picker height bounds (px) and the gap kept from the window edge. */
const PICKER_MAX_HEIGHT = 560;
const PICKER_MIN_HEIGHT = 280;
const PICKER_EDGE_GAP = 16;

type PickerTab = 'all' | 'me' | 'others';

const PICKER_TABS: { value: PickerTab; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'me', label: 'Mine' },
  { value: 'others', label: 'Shared with me' },
];

interface PickerParticipant {
  userId?: string | null;
  userGroupId?: string | null;
  channelId?: string | null;
  role: CanvasRole;
}

/** A row of the userCanvasesPaginated query with withLocation. */
export interface PickerCanvas {
  id: string;
  title: string;
  createdBy: string;
  lastEditedBy?: string | null;
  lastEditedAt?: number | null;
  updatedAt: number;
  createdAt: number;
  visibility: CanvasVisibility;
  channelId?: string | null;
  folderId?: string | null;
  participants?: readonly PickerParticipant[];
  folder?: { id: string; name: string; channelId?: string | null } | null;
  channel?: { id: string; name: string } | null;
  metadata?: Canvas['metadata'];
}

type RowState =
  | { selectable: true; pill: string | null }
  | { selectable: false; pill: string | null; reason: string };

interface AddExistingCanvasPickerProps {
  folder: CanvasFolder;
  channelId: string;
  isChannelAdmin: boolean;
  /** Resolves with the ids of the canvases that couldn't be added. */
  onAdd: (canvases: PickerCanvas[]) => Promise<string[]>;
  onClose: () => void;
  /** Fits the space under the row, so the popover opens downwards. */
  maxHeight: number;
}

/**
 * Picks canvases to add to a channel folder. Adding moves the canvas into this channel
 * and folder (a canvas belongs to one channel and one folder), so a canvas from another
 * channel leaves it: those are labelled "Moves from #x" and Add asks to confirm first.
 * The server checks the same rules (canvas.update).
 */
const AddExistingCanvasPicker = ({
  folder,
  channelId,
  isChannelAdmin,
  onAdd,
  onClose,
  maxHeight,
}: AddExistingCanvasPickerProps): React.ReactElement => {
  const { user } = useAuth();
  const currentUserId = user?.id;
  const allUsers = useUsers();
  const userNameById = useMemo(
    () => new Map(allUsers.map(member => [member.id, getUserDisplayName(member)])),
    [allUsers],
  );

  const [tab, setTab] = useState<PickerTab>('all');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search.trim(), 200);
  const [selected, setSelected] = useState<Map<string, PickerCanvas>>(new Map());
  const [isAdding, setIsAdding] = useState(false);
  // Set when Add was pressed with canvases from other channels picked: the footer asks to
  // confirm the move before anything is sent.
  const [isConfirmingMove, setIsConfirmingMove] = useState(false);

  // Searching starts at one batch and grows while full batches come back, up to the cap;
  // a new tab starts over.
  const isSearching = debouncedSearch.length > 0;
  const [searchLimit, setSearchLimit] = useState({
    tab,
    limit: PICKER_SEARCH_PAGE,
    cap: PICKER_SEARCH_CAP,
  });
  // Clearing the search starts the next one over too, so it doesn't reload every canvas.
  if (
    searchLimit.tab !== tab ||
    (!isSearching &&
      (searchLimit.limit !== PICKER_SEARCH_PAGE || searchLimit.cap !== PICKER_SEARCH_CAP))
  ) {
    setSearchLimit({ tab, limit: PICKER_SEARCH_PAGE, cap: PICKER_SEARCH_CAP });
  }
  const limit = isSearching ? searchLimit.limit : PICKER_LIMIT;

  const [rows, details] = useCachedQuery(
    queries.userCanvasesPaginated({
      limit,
      start: null,
      ...(tab === 'all' ? {} : { creatorFilter: tab }),
      withLocation: true,
    }),
  );
  // The query pages by updatedAt, which a move or star also bumps; the list groups by when
  // a canvas was last edited, so sort by that too or the date headers repeat.
  const loaded = useMemo(
    () =>
      ((rows ?? []) as unknown as PickerCanvas[])
        .slice()
        .sort((a, b) => getCanvasActivityTime(b) - getCanvasActivityTime(a)),
    [rows],
  );
  const isComplete = details.type === 'complete';
  // A full batch came back, so there may be older canvases beyond it.
  const mayHaveMore = loaded.length >= limit;
  const searchTerm = debouncedSearch.toLowerCase();
  const canvases = searchTerm
    ? loaded.filter(canvas =>
        (canvas.title || 'Untitled Canvas').toLowerCase().includes(searchTerm),
      )
    : loaded;
  const reachedCap = limit >= searchLimit.cap;
  const isScanning = isSearching && (!isComplete || (mayHaveMore && !reachedCap));
  // Stopped at the cap with older canvases left: the footer offers to keep going.
  const isCapped = isSearching && isComplete && mayHaveMore && reachedCap;
  useEffect(() => {
    if (!isSearching || !isComplete || !mayHaveMore || reachedCap) return;
    setSearchLimit(previous =>
      previous.limit === limit
        ? { ...previous, limit: previous.limit + PICKER_SEARCH_PAGE }
        : previous,
    );
  }, [isComplete, isSearching, limit, mayHaveMore, reachedCap]);
  const isLoading = !isComplete && loaded.length === 0;

  // Same rule as the server's move check (canvas.update): the creator, a direct Editor or
  // Owner, or an admin of the channel the canvas is in now. Access through a group or a
  // channel doesn't count there.
  const canEdit = (canvas: PickerCanvas): boolean =>
    canvas.createdBy === currentUserId ||
    (isChannelAdmin && (canvas.channelId ?? canvas.folder?.channelId) === channelId) ||
    (canvas.participants ?? []).some(
      participant =>
        participant.userId === currentUserId &&
        (participant.role === CanvasRole.EDITOR || participant.role === CanvasRole.OWNER),
    );

  const isFromOtherChannel = (canvas: PickerCanvas): boolean =>
    !!canvas.channelId && canvas.channelId !== channelId;
  const otherChannelName = (canvas: PickerCanvas): string =>
    canvas.channel?.name ? `#${canvas.channel.name}` : 'another channel';

  const rowState = (canvas: PickerCanvas): RowState => {
    if (canvas.folderId === folder.id) {
      return { selectable: false, pill: 'In this folder', reason: 'Already in this folder' };
    }
    const fromOtherChannel = isFromOtherChannel(canvas);
    const pill = fromOtherChannel
      ? `${canEdit(canvas) ? 'Moves from' : 'In'} ${otherChannelName(canvas)}`
      : canvas.channelId === channelId
        ? canvas.folder && canvas.folder.channelId === channelId
          ? `In ${canvas.folder.name}`
          : 'In this channel'
        : null;
    if (!canEdit(canvas)) {
      return { selectable: false, pill, reason: 'You can only view this canvas' };
    }
    return { selectable: true, pill };
  };

  const toggle = (canvas: PickerCanvas): void => {
    setIsConfirmingMove(false);
    setSelected(previous => {
      const next = new Map(previous);
      if (next.has(canvas.id)) next.delete(canvas.id);
      else next.set(canvas.id, canvas);
      return next;
    });
  };

  const movingFromOtherChannels = Array.from(selected.values()).filter(isFromOtherChannel);
  const movingFromNames = Array.from(new Set(movingFromOtherChannels.map(otherChannelName)));

  const handleAdd = async (): Promise<void> => {
    if (selected.size === 0 || isAdding) return;
    if (movingFromOtherChannels.length > 0 && !isConfirmingMove) {
      setIsConfirmingMove(true);
      return;
    }
    setIsAdding(true);
    try {
      const failedIds = new Set(await onAdd(Array.from(selected.values())));
      if (failedIds.size === 0) {
        onClose();
        return;
      }
      // Stay open with only the canvases that failed still picked, to retry or leave.
      setIsConfirmingMove(false);
      setSelected(previous => new Map([...previous].filter(([id]) => failedIds.has(id))));
    } finally {
      setIsAdding(false);
    }
  };

  const emptyText = debouncedSearch
    ? `No canvases match “${debouncedSearch}”`
    : tab === 'me'
      ? "You haven't created any canvases yet"
      : tab === 'others'
        ? 'Nothing has been shared with you yet'
        : 'You have no canvases yet';

  let previousSection: string | null = null;

  return (
    <div
      className='flex w-[420px] max-w-[calc(100vw-32px)] flex-col'
      style={{ maxHeight }}
      data-testid='add-existing-canvas-picker'
    >
      <div className='flex flex-col gap-2 p-3 pb-2'>
        <div className='relative'>
          <Search className='absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground' />
          <Input
            type='text'
            value={search}
            onChange={(event: React.ChangeEvent<HTMLInputElement>) => setSearch(event.target.value)}
            placeholder='Search canvases'
            className='pl-9'
            aria-label='Search canvases'
            autoFocus
            data-testid='add-existing-canvas-search'
          />
        </div>
        <div
          role='tablist'
          aria-label='Which canvases'
          className='inline-flex w-fit items-center gap-0.5 rounded-lg bg-muted p-0.5'
        >
          {PICKER_TABS.map(option => (
            <button
              key={option.value}
              type='button'
              role='tab'
              aria-selected={tab === option.value}
              onClick={() => setTab(option.value)}
              className={cn(
                'rounded-md px-3 py-1 text-sm transition-colors',
                tab === option.value
                  ? 'bg-background font-medium text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
              data-track-category='CANVAS'
              data-track-name={`Add_Existing_Canvas_Tab_${option.value}`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className='min-h-[160px] flex-1 overflow-y-auto px-1.5 pb-1'>
        {isLoading ? (
          <DelayedSpinner className='flex h-40 items-center justify-center' />
        ) : canvases.length === 0 ? (
          // Still looking through older pages: the status line below says so.
          isScanning ? null : (
            <p className='px-3 py-10 text-center text-sm text-muted-foreground'>{emptyText}</p>
          )
        ) : (
          <>
            {canvases.map(canvas => {
              const section = getCanvasDateSection(canvas);
              const showSection = section !== previousSection;
              previousSection = section;
              const state = rowState(canvas);
              const hiddenKind = getCanvasTabHiddenKind(canvas);
              const isChecked = selected.has(canvas.id);
              const ownerName = userNameById.get(canvas.createdBy) || 'Unknown';
              const editorId = canvas.lastEditedBy || canvas.createdBy;
              const editorName =
                editorId === currentUserId ? 'you' : userNameById.get(editorId) || 'someone';
              const title = canvas.title || 'Untitled Canvas';
              const row = (
                // The whole row is the checkbox; aria-disabled (not disabled) keeps the
                // reason tooltip working on rows that can't be picked.
                <button
                  type='button'
                  role='checkbox'
                  aria-checked={isChecked}
                  aria-disabled={!state.selectable}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
                    state.selectable ? 'hover:bg-accent' : 'cursor-not-allowed opacity-60',
                  )}
                  onClick={() => state.selectable && toggle(canvas)}
                  data-testid={`add-existing-canvas-row-${canvas.id}`}
                  data-track-category='CANVAS'
                  data-track-name='Toggle_Add_Existing_Canvas_Row'
                >
                  <span aria-hidden className='pointer-events-none flex shrink-0'>
                    <Checkbox
                      checked={isChecked}
                      onChange={() => undefined}
                      disabled={!state.selectable}
                      tabIndex={-1}
                      label=''
                      size='sm'
                    />
                  </span>
                  <span className='relative flex size-6 shrink-0 items-center justify-center text-foreground'>
                    {canvas.visibility === CanvasVisibility.PUBLIC ? (
                      <Globe className='size-5' strokeWidth={1.8} />
                    ) : (
                      <FileText className='size-5' strokeWidth={1.8} />
                    )}
                    <span
                      className={cn(
                        'absolute -bottom-1 -right-1 flex size-3.5 items-center justify-center rounded-full border border-popover text-[8px] font-bold leading-none',
                        getUserBadgeClassName(canvas.createdBy),
                      )}
                      title={ownerName}
                    >
                      {getInitials(ownerName).slice(0, 1)}
                    </span>
                  </span>
                  <span className='min-w-0 flex-1'>
                    <span className='flex min-w-0 items-center gap-1'>
                      <span className='truncate text-sm font-medium text-foreground'>{title}</span>
                      {canvas.visibility !== CanvasVisibility.PUBLIC && (
                        <Lock
                          className='size-3 shrink-0 text-muted-foreground'
                          aria-label='Private'
                        />
                      )}
                    </span>
                    <span className='block truncate text-xs text-muted-foreground'>
                      Edited {formatCanvasEditedTime(getCanvasActivityTime(canvas))} by {editorName}
                    </span>
                  </span>
                  {/* The Canvas tab hides these kinds until their filter is on. */}
                  {hiddenKind && (
                    <span
                      className='shrink-0 rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground'
                      data-testid={`add-existing-canvas-kind-${canvas.id}`}
                    >
                      {hiddenKind}
                    </span>
                  )}
                  {state.pill && (
                    <span className='max-w-[40%] shrink-0 truncate rounded-full bg-muted px-2.5 py-0.5 text-xs text-muted-foreground'>
                      {state.pill}
                    </span>
                  )}
                </button>
              );
              return (
                <React.Fragment key={canvas.id}>
                  {showSection && (
                    <div className='px-2 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground'>
                      {section}
                    </div>
                  )}
                  {state.selectable ? (
                    row
                  ) : (
                    <Tooltip content={state.reason} side='top' delayDuration={300}>
                      {row}
                    </Tooltip>
                  )}
                </React.Fragment>
              );
            })}
            {!isSearching && mayHaveMore && (
              <p className='px-2 py-2 text-xs text-muted-foreground'>
                Showing the {PICKER_LIMIT} most recent. Search to find others.
              </p>
            )}
          </>
        )}
        {isScanning && !isLoading && (
          <p
            className='flex items-center gap-2 px-2 py-2 text-xs text-muted-foreground'
            data-testid='add-existing-canvas-searching-older'
          >
            <Loader2 className='size-3 animate-spin' />
            Searching older canvases…
          </p>
        )}
        {isCapped && (
          <div className='flex items-center justify-between gap-2 px-2 py-2 text-xs text-muted-foreground'>
            <span>Searched your {limit.toLocaleString()} most recent canvases.</span>
            <Button
              variant='ghost'
              size='sm'
              onClick={() =>
                setSearchLimit(previous => ({
                  ...previous,
                  cap: previous.cap + PICKER_SEARCH_CAP,
                  limit: previous.limit + PICKER_SEARCH_PAGE,
                }))
              }
              data-testid='add-existing-canvas-keep-searching'
              data-track-category='CANVAS'
              data-track-name='Add_Existing_Canvas_Keep_Searching'
            >
              Keep searching
            </Button>
          </div>
        )}
      </div>

      {isConfirmingMove && (
        <p
          className='border-t border-border px-3 pt-3 text-xs text-foreground'
          role='status'
          data-testid='add-existing-canvas-move-notice'
        >
          {movingFromOtherChannels.length === 1
            ? '1 canvas'
            : `${movingFromOtherChannels.length} canvases`}{' '}
          will move out of {movingFromNames.join(', ')} into this channel and leave{' '}
          {movingFromNames.length === 1 ? 'its' : 'their'} Canvas tab. Who has access doesn&apos;t
          change.
        </p>
      )}
      <div
        className={cn(
          'flex items-center justify-end gap-2 p-3',
          !isConfirmingMove && 'border-t border-border',
        )}
      >
        {selected.size > 0 && !isConfirmingMove && (
          <span className='mr-auto text-xs text-muted-foreground' aria-live='polite'>
            {selected.size} selected
          </span>
        )}
        <Button
          variant='ghost'
          size='sm'
          onClick={isConfirmingMove ? (): void => setIsConfirmingMove(false) : onClose}
          disabled={isAdding}
        >
          {isConfirmingMove ? 'Back' : 'Cancel'}
        </Button>
        <Button
          size='sm'
          onClick={() => void handleAdd()}
          disabled={selected.size === 0 || isAdding}
          className='gap-1.5'
          data-testid='add-existing-canvas-confirm'
          data-track-category='CANVAS'
          data-track-name='Add_Existing_Canvas_To_Folder'
        >
          {isAdding && <Loader2 className='size-4 animate-spin' />}
          {isConfirmingMove ? 'Move and add' : 'Add'}
        </Button>
      </div>
    </div>
  );
};

interface FolderAddCanvasRowProps {
  folder: CanvasFolder;
  channelId: string;
  /** Channel admins can move any canvas in the channel (canvas.update). */
  isChannelAdmin?: boolean;
  disabled?: boolean;
  onCreateCanvas?: (folder: CanvasFolder) => void;
  /** Resolves with the ids of the canvases that couldn't be added. */
  onAddExistingCanvases?: (folder: CanvasFolder, canvases: PickerCanvas[]) => Promise<string[]>;
}

/**
 * The last row of an open folder: "+ Add canvas", which offers a new canvas or an
 * existing one (picker). With only one of the two available it does that directly.
 */
export const FolderAddCanvasRow = ({
  folder,
  channelId,
  isChannelAdmin = false,
  disabled = false,
  onCreateCanvas,
  onAddExistingCanvases,
}: FolderAddCanvasRowProps): React.ReactElement | null => {
  const anchorRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const openingPickerRef = useRef(false);

  // Size the picker to the space under the row so the popover fits there and doesn't
  // flip upwards. Only when there's less than its smallest useful height does it flip.
  const [pickerMaxHeight, setPickerMaxHeight] = useState(PICKER_MAX_HEIGHT);
  const showPicker = (): void => {
    const row = anchorRef.current;
    const spaceBelow = row
      ? window.innerHeight - row.getBoundingClientRect().bottom - PICKER_EDGE_GAP
      : PICKER_MAX_HEIGHT;
    setPickerMaxHeight(Math.min(PICKER_MAX_HEIGHT, Math.max(PICKER_MIN_HEIGHT, spaceBelow)));
    setIsPickerOpen(true);
  };

  // Chosen from the menu: open the picker only once the menu has fully closed (its
  // onCloseAutoFocus below). Opened earlier, the closing menu takes focus back and the
  // picker reads that as "focus moved outside" and closes at once.
  const openPicker = (): void => {
    openingPickerRef.current = true;
  };

  if (!onCreateCanvas && !onAddExistingCanvases) return null;

  const buttonClassName =
    'flex h-8 w-full items-center gap-2 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40';
  const buttonContent = (
    <>
      <Plus className='size-4 shrink-0' />
      Add canvas
    </>
  );

  return (
    <div ref={anchorRef} className='pl-6'>
      {onCreateCanvas && onAddExistingCanvases ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild disabled={disabled}>
            <button
              ref={buttonRef}
              type='button'
              className={buttonClassName}
              disabled={disabled}
              aria-label={`Add canvas to ${folder.name}`}
              data-testid={`channel-folder-add-canvas-${folder.id}`}
              data-track-category='CANVAS'
              data-track-name='Open_Add_Canvas_Menu'
            >
              {buttonContent}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align='start'
            className='min-w-[200px]'
            onCloseAutoFocus={event => {
              if (!openingPickerRef.current) return;
              openingPickerRef.current = false;
              event.preventDefault();
              showPicker();
            }}
          >
            <DropdownMenuItem
              onSelect={() => onCreateCanvas(folder)}
              data-track-category='CANVAS'
              data-track-name='Create_Canvas_In_Channel_Folder'
            >
              <FilePlus2 className='size-4' />
              New canvas
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={openPicker}
              data-track-category='CANVAS'
              data-track-name='Open_Add_Existing_Canvas'
            >
              <FolderInput className='size-4' />
              Add existing canvas…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <button
          ref={buttonRef}
          type='button'
          className={buttonClassName}
          disabled={disabled}
          onClick={() => (onCreateCanvas ? onCreateCanvas(folder) : showPicker())}
          aria-label={`Add canvas to ${folder.name}`}
          data-testid={`channel-folder-add-canvas-${folder.id}`}
          data-track-category='CANVAS'
          data-track-name={
            onCreateCanvas ? 'Create_Canvas_In_Channel_Folder' : 'Open_Add_Existing_Canvas'
          }
        >
          {buttonContent}
        </button>
      )}
      {onAddExistingCanvases && (
        <Popover
          open={isPickerOpen}
          onOpenChange={setIsPickerOpen}
          anchor={anchorRef as React.RefObject<HTMLDivElement>}
          trigger={<span aria-hidden className='sr-only' />}
          side='bottom'
          align='start'
          className='p-0'
          onCloseAutoFocus={event => {
            event.preventDefault();
            buttonRef.current?.focus();
          }}
        >
          {isPickerOpen && (
            <AddExistingCanvasPicker
              folder={folder}
              channelId={channelId}
              isChannelAdmin={isChannelAdmin}
              onAdd={canvases => onAddExistingCanvases(folder, canvases)}
              onClose={() => setIsPickerOpen(false)}
              maxHeight={pickerMaxHeight}
            />
          )}
        </Popover>
      )}
    </div>
  );
};
