import React, { useMemo, useState } from 'react';
import {
  Archive,
  AudioLines,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  FileText,
  Folder,
  FolderOpen,
  Search,
  SlidersHorizontal,
  Star,
  Trash2,
  User,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { FolderAddCanvasRow, type PickerCanvas } from './AddExistingCanvasPicker';
import {
  NO_CHANNEL_CANVAS_FILTERS,
  OTHER_CANVASES_LABEL,
  type ChannelCanvasListFilters,
} from './channelCanvasListOptions';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { CanvasDeleteModal } from '../CanvasDeleteModal';
import { cn } from '../../../utils/classNames';
import type { Canvas, CanvasFolder } from '../Canvas.types';
import Input from '../../ui/Input';

import { CanvasRow } from '../CanvasRow';
import { getDisplayedCanvases } from '../canvasListFilters';
import { filterStarredCanvases, withStarredCanvasState } from '../canvasFilters';
import { useCanvasesWithRestLabels } from '../useCanvasLabels';
import {
  getAvailableLabelCounts,
  getCanvasLabelDotClassName,
  getCanvasLabelKey,
  getCanvasLabels,
} from '../canvasLabelUtils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../ui/dropdown-menu';
import { DelayedSpinner } from '../../ui/DelayedSpinner';
import {
  ChannelCanvasDropTarget,
  ChannelCanvasMoveDndProvider,
  ChannelCanvasRowDropTarget,
  DraggableCanvasRow,
} from './ChannelCanvasMoveDnd';

type FilterTab = 'all' | 'created_by_me' | 'shared';

/** Key for the "Other canvases" section in the collapsed set (folder ids are never this). */
const OTHER_CANVASES_KEY = '__other_canvases__';

/** The checkbox drawn inside a Filters menu item (the item itself is the control). */
const MenuCheck: React.FC<{ checked: boolean }> = ({ checked }) => (
  <span
    aria-hidden
    className={cn(
      'flex size-4 shrink-0 items-center justify-center rounded border',
      checked ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-background',
    )}
  >
    {checked && <Check className='size-3' />}
  </span>
);

const channelCanvasRowTrackNames = {
  canvasOpen: 'Open_Canvas_Channel_Grouped',
  actionsMenu: 'CHANNEL_CANVAS_ACTIONS_MENU',
} as const;

interface FolderGroup {
  folder: CanvasFolder;
  canvases: Canvas[];
}

interface ChannelCanvasListProps {
  canvases: Canvas[];
  // True while the canvases query is still resolving; gates the empty state.
  loading?: boolean;
  folders: CanvasFolder[];
  activeFilter: FilterTab;
  onFilterChange: (filter: FilterTab) => void;
  filters: ChannelCanvasListFilters;
  onFiltersChange: (change: Partial<ChannelCanvasListFilters>) => void;
  onSelect: (e: React.MouseEvent | KeyboardEvent, canvas: Canvas) => void;
  currentUserId?: string | undefined;
  selectedCanvasId?: string | undefined;
  onDelete?: (id: string) => void;
  onArchiveToggle?: (canvas: Canvas) => void;
  onCreateCanvasInFolder?: (folder: CanvasFolder) => void;
  onDeleteFolder?: (folder: CanvasFolder, canvasCount: number) => void;
  canManageAllFolders?: boolean;
  isCreatingCanvas?: boolean;
  onToggleStar?: (canvas: Canvas) => void;
  onMoveCanvas?: (canvas: Canvas, folderId: string | null) => Promise<void>;
  /** The channel these canvases belong to (for adding existing canvases to a folder). */
  channelId?: string;
  /** Add existing canvases to a folder (moves them into this channel). */
  /** Resolves with the ids of the canvases that couldn't be added. */
  onAddExistingCanvases?: (folder: CanvasFolder, canvases: PickerCanvas[]) => Promise<string[]>;
  /** Whether the viewer may move this canvas (no drag grip otherwise). Default: yes. */
  canMoveCanvas?: (canvas: Canvas) => boolean;
  moveDisabled?: boolean;
}

function sortByName<T>(items: T[], getName: (item: T) => string): T[] {
  return [...items].sort((a, b) => getName(a).localeCompare(getName(b)));
}

export const ChannelCanvasList: React.FC<ChannelCanvasListProps> = ({
  canvases,
  folders,
  activeFilter,
  onFilterChange,
  filters,
  onFiltersChange,
  onSelect,
  currentUserId,
  selectedCanvasId,
  onDelete,
  onArchiveToggle,
  onCreateCanvasInFolder,
  onDeleteFolder,
  canManageAllFolders = false,
  isCreatingCanvas = false,
  onToggleStar,
  loading = false,
  onMoveCanvas,
  channelId,
  onAddExistingCanvases,
  canMoveCanvas,
  moveDisabled = false,
}) => {
  // The canvas waiting for the delete confirmation (from its menu).
  const [pendingDelete, setPendingDelete] = useState<Canvas | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const [locallyDeletedCanvasIds, setLocallyDeletedCanvasIds] = useState<Set<string>>(new Set());
  const [selectedLabelKeys, setSelectedLabelKeys] = useState<Set<string>>(new Set());

  const canvasesWithLabels = useCanvasesWithRestLabels(canvases);
  const canvasesWithStarState = useMemo(
    () => withStarredCanvasState(canvasesWithLabels),
    [canvasesWithLabels],
  );

  // Every channel canvas is already loaded, so labels are counted and filtered client-side.
  const availableLabels = useMemo(
    () =>
      getAvailableLabelCounts(
        canvasesWithStarState
          .filter(canvas => !locallyDeletedCanvasIds.has(canvas.id))
          .flatMap(getCanvasLabels),
      ),
    [canvasesWithStarState, locallyDeletedCanvasIds],
  );
  const hasLabelFilter = selectedLabelKeys.size > 0;
  const showStarredOnly = filters.starred;
  const activeFilterCount =
    Number(filters.starred) +
    Number(activeFilter !== 'all') +
    Number(filters.systemGenerated) +
    Number(filters.recording) +
    Number(filters.archived) +
    selectedLabelKeys.size;
  const hasActiveFilter = activeFilterCount > 0;
  const clearFilters = (): void => {
    onFiltersChange(NO_CHANNEL_CANVAS_FILTERS);
    onFilterChange('all');
    setSelectedLabelKeys(new Set());
  };
  // "Created by me" and "Shared with me" together would be every canvas: one at a time.
  const filterOptions: {
    key: string;
    label: string;
    icon: LucideIcon;
    checked: boolean;
    toggle: () => void;
  }[] = [
    {
      key: 'starred',
      label: 'Starred',
      icon: Star,
      checked: filters.starred,
      toggle: () => onFiltersChange({ starred: !filters.starred }),
    },
    {
      key: 'created-by-me',
      label: 'Created by me',
      icon: User,
      checked: activeFilter === 'created_by_me',
      toggle: () => onFilterChange(activeFilter === 'created_by_me' ? 'all' : 'created_by_me'),
    },
    {
      key: 'shared',
      label: 'Shared with me',
      icon: Users,
      checked: activeFilter === 'shared',
      toggle: () => onFilterChange(activeFilter === 'shared' ? 'all' : 'shared'),
    },
    {
      key: 'system-generated',
      label: 'System generated',
      icon: Eye,
      checked: filters.systemGenerated,
      toggle: () => onFiltersChange({ systemGenerated: !filters.systemGenerated }),
    },
    {
      key: 'recording',
      label: 'Recording',
      icon: AudioLines,
      checked: filters.recording,
      toggle: () => onFiltersChange({ recording: !filters.recording }),
    },
    {
      key: 'archived',
      label: 'Archived',
      icon: Archive,
      checked: filters.archived,
      toggle: () => onFiltersChange({ archived: !filters.archived }),
    },
  ];
  const toggleLabel = (key: string): void =>
    setSelectedLabelKeys(previous => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const displayedCanvases = useMemo(
    () =>
      filterStarredCanvases(
        getDisplayedCanvases({
          canvases: canvasesWithStarState.filter(
            canvas =>
              !locallyDeletedCanvasIds.has(canvas.id) &&
              (!hasLabelFilter ||
                getCanvasLabels(canvas).some(label =>
                  selectedLabelKeys.has(getCanvasLabelKey(label.name) ?? ''),
                )),
          ),
          activeFilter,
          currentUserId,
          searchQuery,
        }),
        showStarredOnly,
      ),
    [
      activeFilter,
      canvasesWithStarState,
      currentUserId,
      locallyDeletedCanvasIds,
      searchQuery,
      hasLabelFilter,
      selectedLabelKeys,
      showStarredOnly,
    ],
  );

  const displayedFolders = useMemo(() => {
    if (searchQuery.trim()) return [];
    return folders;
  }, [folders, searchQuery]);

  const { folderGroups, rootCanvases } = useMemo(() => {
    const groups = new Map<string, FolderGroup>();
    const hasContentFilter = hasActiveFilter;

    for (const folder of displayedFolders) {
      groups.set(folder.id, { folder, canvases: [] });
    }

    const root: Canvas[] = [];
    for (const canvas of displayedCanvases) {
      if (canvas.folderId && groups.has(canvas.folderId)) {
        groups.get(canvas.folderId)?.canvases.push(canvas);
        continue;
      }
      root.push(canvas);
    }

    return {
      folderGroups: sortByName(Array.from(groups.values()), group => group.folder.name)
        .map(group => ({
          ...group,
          canvases: sortByName(group.canvases, canvas => canvas.title || 'Untitled'),
        }))
        // A folder with nothing to show here is hidden, except from those who manage it (so
        // they can fill or delete it). The folders query also counts canvases this view
        // hides (archived, Quarto, system generated), so it can't decide this alone.
        .filter(
          group =>
            group.canvases.length > 0 ||
            (!hasContentFilter &&
              (canManageAllFolders || group.folder.createdBy === currentUserId)),
        ),
      rootCanvases: sortByName(root, canvas => canvas.title || 'Untitled'),
    };
  }, [canManageAllFolders, currentUserId, displayedCanvases, displayedFolders, hasActiveFilter]);

  const isEmpty = folderGroups.length === 0 && rootCanvases.length === 0;

  const hasFolders = folderGroups.length > 0;

  const toggleFolder = (id: string): void => {
    setCollapsedFolders(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const isDragDisabled = (canvas: Canvas): boolean =>
    moveDisabled ||
    !onMoveCanvas ||
    !!searchQuery.trim() ||
    !!canvas.isArchived ||
    (canMoveCanvas ? !canMoveCanvas(canvas) : false);

  const confirmDelete = (): void => {
    if (!pendingDelete || !onDelete) return;
    const { id } = pendingDelete;
    setLocallyDeletedCanvasIds(previous => new Set(previous).add(id));
    onDelete(id);
    setPendingDelete(null);
  };

  const renderCanvasRow = (
    canvas: Canvas,
    indentClassName: string,
    inFolder = false,
  ): React.ReactElement => {
    const row = (
      <DraggableCanvasRow key={canvas.id} canvas={canvas} disabled={isDragDisabled(canvas)}>
        <div className='select-none'>
          <CanvasRow
            canvas={canvas}
            indentClassName={indentClassName}
            onSelect={onSelect}
            selectedCanvasId={selectedCanvasId}
            currentUserId={currentUserId}
            trackNames={channelCanvasRowTrackNames}
            showTitleTooltip={false}
            iconStyle='restricted-lock'
            onToggleStar={onToggleStar}
            onArchiveToggle={onArchiveToggle}
            onDelete={onDelete ? (): void => setPendingDelete(canvas) : undefined}
          />
        </div>
      </DraggableCanvasRow>
    );
    if (!inFolder) return row;
    // Dropping another folder's canvas on this row moves it into this folder.
    return (
      <ChannelCanvasRowDropTarget key={canvas.id} canvas={canvas} disabled={moveDisabled}>
        {row}
      </ChannelCanvasRowDropTarget>
    );
  };

  // Canvases in no folder. With folders around they get their own "Other canvases"
  // section (a drop target, to take a canvas out of its folder); without, they're the list.
  const renderOtherCanvases = (): React.ReactElement => {
    const isCollapsed = hasFolders && collapsedFolders.has(OTHER_CANVASES_KEY);
    if (!hasFolders) {
      return <section>{rootCanvases.map(canvas => renderCanvasRow(canvas, 'pl-2'))}</section>;
    }
    return (
      <section>
        <ChannelCanvasDropTarget id='channel-root' folderId={null} disabled={moveDisabled}>
          {isOver => (
            <div
              className={cn(
                'group flex items-center rounded-md border border-transparent py-1.5 pl-2 pr-2 select-none hover:bg-accent',
                isOver && 'border-primary bg-accent',
              )}
            >
              <button
                type='button'
                className='flex min-w-0 items-center gap-2 text-left'
                onClick={() => toggleFolder(OTHER_CANVASES_KEY)}
                aria-expanded={!isCollapsed}
                data-testid='channel-other-canvases'
                data-track-category='CANVAS'
                data-track-name='Toggle_Channel_Other_Canvases'
              >
                {isCollapsed ? (
                  <ChevronRight className='size-3.5 shrink-0 text-muted-foreground' />
                ) : (
                  <ChevronDown className='size-3.5 shrink-0 text-muted-foreground' />
                )}
                <FolderOpen className='size-3.5 shrink-0 text-muted-foreground' />
                <span className='truncate text-sm font-medium'>{OTHER_CANVASES_LABEL}</span>
              </button>
              <span className='ml-2 mr-auto text-xs text-muted-foreground'>
                {rootCanvases.length}
              </span>
            </div>
          )}
        </ChannelCanvasDropTarget>
        {!isCollapsed && rootCanvases.map(canvas => renderCanvasRow(canvas, 'pl-6'))}
      </section>
    );
  };

  return (
    <>
      <ChannelCanvasMoveDndProvider onMoveCanvas={onMoveCanvas} dragWholeRow>
        <div
          className='flex flex-col h-full bg-background'
          data-testid='canvas-list'
          data-component='channel-canvas-list'
        >
          <div className='border-b border-border px-4 py-3 md:px-6'>
            <div className='flex items-center gap-2'>
              <div className='relative min-w-0 flex-1 sm:max-w-80'>
                <Search className='absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground' />
                <Input
                  type='text'
                  value={searchQuery}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    setSearchQuery(e.target.value)
                  }
                  placeholder='Search canvases'
                  aria-label='Search canvases'
                  className='w-full pl-9'
                />
              </div>
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant='outline'
                    className='shrink-0 gap-1.5'
                    data-testid='canvas-filters'
                    data-track-category='CANVAS'
                    data-track-name='Open_Channel_Canvas_Filters'
                  >
                    <SlidersHorizontal className='size-4' />
                    Filters
                    {hasActiveFilter && (
                      <span
                        className='flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[11px] leading-none text-primary-foreground'
                        aria-label={`${activeFilterCount} on`}
                      >
                        {activeFilterCount}
                      </span>
                    )}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align='start' className='max-h-96 min-w-[220px] overflow-auto'>
                  {filterOptions.map(option => {
                    const Icon = option.icon;
                    return (
                      <DropdownMenuItem
                        key={option.key}
                        role='menuitemcheckbox'
                        aria-checked={option.checked}
                        // Keep the menu open, so several filters can be set at once.
                        onSelect={event => {
                          event.preventDefault();
                          option.toggle();
                        }}
                        className='gap-2.5'
                        data-testid={`canvas-filter-${option.key}`}
                        data-track-category='CANVAS'
                        data-track-name='Toggle_Channel_Canvas_Filter'
                        data-track-metadata={JSON.stringify({
                          filter: option.key,
                          on: !option.checked,
                        })}
                      >
                        <MenuCheck checked={option.checked} />
                        <Icon className='size-4 text-muted-foreground' />
                        <span className='flex-1'>{option.label}</span>
                      </DropdownMenuItem>
                    );
                  })}
                  {(availableLabels.length > 0 || hasLabelFilter) && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel className='text-xs font-medium text-muted-foreground'>
                        Labels
                      </DropdownMenuLabel>
                      {availableLabels.map(({ label, count }) => {
                        const key = getCanvasLabelKey(label.name) ?? label.name;
                        const checked = selectedLabelKeys.has(key);
                        return (
                          <DropdownMenuItem
                            key={key}
                            role='menuitemcheckbox'
                            aria-checked={checked}
                            onSelect={event => {
                              event.preventDefault();
                              toggleLabel(key);
                            }}
                            className='gap-2.5'
                            data-track-category='CANVAS'
                            data-track-name='Filter_Channel_Canvases_Label'
                          >
                            <MenuCheck checked={checked} />
                            <span
                              className={`size-2 shrink-0 rounded-full ${getCanvasLabelDotClassName(label.name)}`}
                            />
                            <span className='min-w-0 flex-1 truncate'>{label.name}</span>
                            <span className='text-xs text-muted-foreground'>{count}</span>
                          </DropdownMenuItem>
                        );
                      })}
                    </>
                  )}
                  {hasActiveFilter && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onSelect={clearFilters}
                        data-track-category='CANVAS'
                        data-track-name='Clear_Channel_Canvas_Filters'
                      >
                        Clear filters
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          <div className='flex-1 overflow-auto'>
            {loading ? (
              <DelayedSpinner className='flex h-full items-center justify-center' />
            ) : isEmpty ? (
              <div className='flex flex-col items-center justify-center h-full text-center py-16'>
                <FileText className='w-16 h-16 text-muted-foreground mb-4' />
                <h3 className='text-lg font-medium text-foreground mb-2'>
                  {searchQuery || hasActiveFilter ? 'No canvases found' : 'No canvases yet'}
                </h3>
                <p className='text-muted-foreground text-sm'>
                  {searchQuery || hasActiveFilter
                    ? 'Try a different search or filter'
                    : 'Create your first canvas to get started'}
                </p>
                {hasActiveFilter && (
                  <Button variant='outline' size='sm' className='mt-4' onClick={clearFilters}>
                    Clear filters
                  </Button>
                )}
              </div>
            ) : searchQuery.trim() ? (
              <div className='p-2 space-y-0.5'>
                {displayedCanvases.map(canvas => renderCanvasRow(canvas, 'pl-2'))}
              </div>
            ) : (
              <div className='p-2 space-y-1'>
                {folderGroups.map(folderGroup => {
                  const isCollapsed = collapsedFolders.has(folderGroup.folder.id);
                  const folderCanvasCount = canvases.filter(
                    canvas => canvas.folderId === folderGroup.folder.id,
                  ).length;
                  const canDeleteFolder =
                    !!onDeleteFolder &&
                    folderCanvasCount === 0 &&
                    (canManageAllFolders || folderGroup.folder.createdBy === currentUserId);
                  return (
                    <section key={folderGroup.folder.id}>
                      <ChannelCanvasDropTarget
                        id={`channel-folder:${folderGroup.folder.id}`}
                        folderId={folderGroup.folder.id}
                        disabled={moveDisabled}
                      >
                        {isOver => (
                          <div
                            className={cn(
                              'flex items-center group pl-2 pr-2 py-1.5 hover:bg-accent rounded-md border border-transparent select-none',
                              isOver && 'bg-accent border-primary',
                            )}
                          >
                            <button
                              className='flex min-w-0 items-center gap-2 text-left'
                              onClick={() => toggleFolder(folderGroup.folder.id)}
                              aria-expanded={!isCollapsed}
                              data-track-category='CANVAS'
                              data-track-name='Toggle_Channel_Folder'
                            >
                              {isCollapsed ? (
                                <ChevronRight className='w-3.5 h-3.5 text-muted-foreground shrink-0' />
                              ) : (
                                <ChevronDown className='w-3.5 h-3.5 text-muted-foreground shrink-0' />
                              )}
                              <Folder className='w-3.5 h-3.5 text-amber-500 shrink-0' />
                              <span className='text-sm font-medium truncate'>
                                {folderGroup.folder.name}
                              </span>
                            </button>
                            <span className='ml-2 mr-auto text-xs text-muted-foreground'>
                              {folderGroup.canvases.length}
                            </span>
                            {canDeleteFolder && (
                              <button
                                type='button'
                                // Shown on hover (always on touch screens, which have none).
                                className='p-1 rounded transition-opacity hover:bg-muted text-destructive disabled:opacity-40 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100'
                                onClick={event => {
                                  event.stopPropagation();
                                  onDeleteFolder(folderGroup.folder, folderCanvasCount);
                                }}
                                disabled={moveDisabled}
                                title='Delete folder'
                                aria-label={`Delete ${folderGroup.folder.name}`}
                                data-testid={`channel-folder-delete-${folderGroup.folder.id}`}
                                data-track-category='CANVAS'
                                data-track-name='DELETE_CHANNEL_CANVAS_FOLDER'
                              >
                                <Trash2 className='size-4' />
                              </button>
                            )}
                          </div>
                        )}
                      </ChannelCanvasDropTarget>
                      {!isCollapsed &&
                        folderGroup.canvases.map(canvas => renderCanvasRow(canvas, 'pl-6', true))}
                      {/* Every open folder ends with "+ Add canvas": a new or an existing one. */}
                      {!isCollapsed && (
                        <FolderAddCanvasRow
                          folder={folderGroup.folder}
                          channelId={channelId ?? ''}
                          isChannelAdmin={canManageAllFolders}
                          disabled={isCreatingCanvas || moveDisabled}
                          {...(onCreateCanvasInFolder && {
                            onCreateCanvas: onCreateCanvasInFolder,
                          })}
                          {...(onAddExistingCanvases && channelId && { onAddExistingCanvases })}
                        />
                      )}
                    </section>
                  );
                })}
                {renderOtherCanvases()}
              </div>
            )}
          </div>
        </div>
      </ChannelCanvasMoveDndProvider>
      <Dialog
        open={!!pendingDelete}
        onOpenChange={open => !open && setPendingDelete(null)}
        title='Delete Canvas'
      >
        {pendingDelete && (
          <CanvasDeleteModal
            onClose={() => setPendingDelete(null)}
            onConfirm={confirmDelete}
            itemTitle={pendingDelete.title || 'Untitled'}
          />
        )}
      </Dialog>
    </>
  );
};
