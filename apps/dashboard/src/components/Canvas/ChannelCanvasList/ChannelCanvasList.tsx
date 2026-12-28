import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  Check,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  Plus,
  Search,
  Tag,
  Trash2,
} from 'lucide-react';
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
  DropdownMenuTrigger,
} from '../../ui/dropdown-menu';
import { DelayedSpinner } from '../../ui/DelayedSpinner';
import {
  ChannelCanvasDropTarget,
  ChannelCanvasMoveDndProvider,
  DraggableChannelCanvas,
} from './ChannelCanvasMoveDnd';
import { Button } from '@/components/ui/Button';

type FilterTab = 'all' | 'created_by_me' | 'shared';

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
  onSelect: (e: React.MouseEvent | KeyboardEvent, canvas: Canvas) => void;
  currentUserId?: string | undefined;
  selectedCanvasId?: string | undefined;
  onDelete?: (id: string) => void;
  onArchiveToggle?: (canvas: Canvas) => void;
  onCreateCanvasInFolder?: (folder: CanvasFolder) => void;
  onDeleteFolder?: (folder: CanvasFolder, canvasCount: number) => void;
  canManageAllFolders?: boolean;
  isCreatingCanvas?: boolean;
  showStarredOnly?: boolean;
  onToggleStar?: (canvas: Canvas) => void;
  onMoveCanvas?: (canvas: Canvas, folderId: string | null) => Promise<void>;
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
  onSelect,
  currentUserId,
  selectedCanvasId,
  onDelete,
  onArchiveToggle,
  onCreateCanvasInFolder,
  onDeleteFolder,
  canManageAllFolders = false,
  isCreatingCanvas = false,
  showStarredOnly = false,
  onToggleStar,
  loading = false,
  onMoveCanvas,
  moveDisabled = false,
}) => {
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
    const hasContentFilter = activeFilter !== 'all' || showStarredOnly || hasLabelFilter;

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
        .filter(group => !hasContentFilter || group.canvases.length > 0),
      rootCanvases: sortByName(root, canvas => canvas.title || 'Untitled'),
    };
  }, [activeFilter, displayedCanvases, displayedFolders, hasLabelFilter, showStarredOnly]);

  const isEmpty = folderGroups.length === 0 && rootCanvases.length === 0;

  const toggleFolder = (id: string): void => {
    setCollapsedFolders(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const isDragDisabled = (canvas: Canvas): boolean =>
    moveDisabled || !onMoveCanvas || !!searchQuery.trim() || !!canvas.isArchived;

  const renderCanvasRow = (canvas: Canvas, indentClassName: string): React.ReactElement => (
    <DraggableChannelCanvas key={canvas.id} canvas={canvas} disabled={isDragDisabled(canvas)}>
      {dragHandle => (
        <CanvasRow
          canvas={canvas}
          indentClassName={indentClassName}
          onSelect={onSelect}
          selectedCanvasId={selectedCanvasId}
          currentUserId={currentUserId}
          trackNames={channelCanvasRowTrackNames}
          onToggleStar={onToggleStar}
          onArchiveToggle={onArchiveToggle}
          dragHandle={dragHandle}
          onDelete={
            onDelete
              ? (id): void => {
                  setLocallyDeletedCanvasIds(previous => new Set(previous).add(id));
                  onDelete(id);
                }
              : undefined
          }
        />
      )}
    </DraggableChannelCanvas>
  );

  return (
    <>
      <ChannelCanvasMoveDndProvider onMoveCanvas={onMoveCanvas}>
        <div
          className='flex flex-col h-full bg-background'
          data-testid='canvas-list'
          data-component='channel-canvas-list'
        >
          <div className='px-4 md:px-6 py-4 border-b border-border'>
            <div className='flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 sm:gap-0'>
              <div className='flex items-center gap-2'>
                <button
                  onClick={() => onFilterChange('all')}
                  className={`px-3 md:px-4 py-1.5 md:py-2 text-sm font-medium rounded-full transition-all ${
                    activeFilter === 'all'
                      ? 'bg-muted text-foreground'
                      : 'text-muted-foreground hover:bg-accent'
                  }`}
                  data-testid='canvas-filter-all'
                  data-track-category='CANVAS'
                  data-track-name='Filter_Channel_Canvases_All'
                >
                  All
                </button>
                <button
                  onClick={() => onFilterChange('created_by_me')}
                  className={`px-3 md:px-4 py-1.5 md:py-2 text-sm font-medium rounded-full transition-all ${
                    activeFilter === 'created_by_me'
                      ? 'bg-muted text-foreground'
                      : 'text-muted-foreground hover:bg-accent'
                  }`}
                  data-testid='canvas-filter-created-by-me'
                  data-track-category='CANVAS'
                  data-track-name='Filter_Channel_Canvases_Created_By_Me'
                >
                  Created by me
                </button>
                <button
                  onClick={() => onFilterChange('shared')}
                  className={`px-3 md:px-4 py-1.5 md:py-2 text-sm font-medium rounded-full transition-all ${
                    activeFilter === 'shared'
                      ? 'bg-muted text-foreground'
                      : 'text-muted-foreground hover:bg-accent'
                  }`}
                  data-testid='canvas-filter-shared'
                  data-track-category='CANVAS'
                  data-track-name='Filter_Channel_Canvases_Shared'
                >
                  Shared
                </button>
                {(availableLabels.length > 0 || hasLabelFilter) && (
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                      <button
                        type='button'
                        className={`flex items-center gap-1.5 px-3 md:px-4 py-1.5 md:py-2 text-sm font-medium rounded-full transition-all ${
                          hasLabelFilter
                            ? 'bg-muted text-foreground'
                            : 'text-muted-foreground hover:bg-accent'
                        }`}
                        data-testid='canvas-filter-label'
                        data-track-category='CANVAS'
                        data-track-name='Filter_Channel_Canvases_Label'
                      >
                        <Tag className='size-3.5' />
                        <span className='max-w-[120px] truncate'>
                          {selectedLabelKeys.size > 1
                            ? `${selectedLabelKeys.size} labels`
                            : (availableLabels.find(({ label }) =>
                                selectedLabelKeys.has(getCanvasLabelKey(label.name) ?? ''),
                              )?.label.name ?? 'Label')}
                        </span>
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align='start'
                      className='max-h-72 min-w-[200px] overflow-auto'
                    >
                      {availableLabels.map(({ label, count }) => {
                        const key = getCanvasLabelKey(label.name) ?? label.name;
                        return (
                          <DropdownMenuItem
                            key={key}
                            // Multi-select: keep the menu open while toggling.
                            onSelect={event => {
                              event.preventDefault();
                              toggleLabel(key);
                            }}
                          >
                            <span
                              className={`size-2 shrink-0 rounded-full ${getCanvasLabelDotClassName(label.name)}`}
                            />
                            <span className='min-w-0 flex-1 truncate'>{label.name}</span>
                            <span className='text-xs text-muted-foreground'>{count}</span>
                            <Check
                              className={cn(
                                'size-3.5 shrink-0',
                                !selectedLabelKeys.has(key) && 'invisible',
                              )}
                            />
                          </DropdownMenuItem>
                        );
                      })}
                      {hasLabelFilter && (
                        <DropdownMenuItem onSelect={() => setSelectedLabelKeys(new Set())}>
                          Clear labels
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>

              <div className='relative w-full sm:w-auto'>
                <Search className='absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-muted-foreground' />
                <Input
                  type='text'
                  value={searchQuery}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    setSearchQuery(e.target.value)
                  }
                  placeholder='Search canvases'
                  className='pl-9 w-full sm:w-48 md:w-64'
                />
              </div>
            </div>
          </div>

          <div className='flex-1 overflow-auto'>
            {loading ? (
              <DelayedSpinner className='flex h-full items-center justify-center' />
            ) : isEmpty ? (
              <div className='flex flex-col items-center justify-center h-full text-center py-16'>
                <FileText className='w-16 h-16 text-muted-foreground mb-4' />
                <h3 className='text-lg font-medium text-foreground mb-2'>
                  {searchQuery || hasLabelFilter ? 'No canvases found' : 'No canvases yet'}
                </h3>
                <p className='text-muted-foreground text-sm'>
                  {searchQuery || hasLabelFilter
                    ? 'Try a different search or label'
                    : 'Create your first canvas to get started'}
                </p>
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
                              'flex items-center group pl-2 pr-2 py-1.5 hover:bg-accent rounded-md border border-transparent',
                              isOver && 'bg-accent border-primary',
                            )}
                          >
                            <button
                              className='flex min-w-0 flex-1 items-center gap-2 text-left'
                              onClick={() => toggleFolder(folderGroup.folder.id)}
                              data-track-category='CANVAS'
                              data-track-name='Toggle_Channel_Folder'
                            >
                              {isCollapsed ? (
                                <ChevronRight className='w-3.5 h-3.5 text-muted-foreground shrink-0' />
                              ) : (
                                <ChevronDown className='w-3.5 h-3.5 text-muted-foreground shrink-0' />
                              )}
                              <Folder className='w-3.5 h-3.5 text-amber-500 shrink-0' />
                              <span className='text-sm truncate'>{folderGroup.folder.name}</span>
                              <span className='ml-auto text-xs text-muted-foreground'>
                                {folderGroup.canvases.length}
                              </span>
                            </button>
                            {onCreateCanvasInFolder && (
                              <Button
                                variant='ghost'
                                size='icon-xs'
                                className='opacity-70 group-hover:opacity-100'
                                onClick={() => onCreateCanvasInFolder(folderGroup.folder)}
                                disabled={isCreatingCanvas}
                                title='Create canvas in folder'
                                aria-label='Create canvas in folder'
                                data-testid={`channel-folder-create-canvas-${folderGroup.folder.id}`}
                                data-ph-capture-attribute-track-id='create_canvas_in_channel_folder'
                                data-track-category='CANVAS'
                                data-track-name='Create_Canvas_In_Channel_Folder'
                              >
                                <Plus className='size-4 w-4 h-4 text-muted-foreground' />
                              </Button>
                            )}
                            {canDeleteFolder && (
                              <Button
                                variant='destructive'
                                size='icon-xs'
                                type='button'
                                className='opacity-70 group-hover:opacity-100'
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
                              </Button>
                            )}
                          </div>
                        )}
                      </ChannelCanvasDropTarget>
                      {!isCollapsed &&
                        folderGroup.canvases.map(canvas => renderCanvasRow(canvas, 'pl-6'))}
                    </section>
                  );
                })}

                <ChannelCanvasDropTarget id='channel-root' folderId={null} disabled={moveDisabled}>
                  {isOver => (
                    <div
                      className={cn(
                        'flex h-9 items-center gap-2 rounded-md border border-transparent px-3 text-sm text-muted-foreground',
                        isOver && 'border-primary bg-accent text-foreground',
                      )}
                    >
                      <FolderOpen className='size-4 shrink-0' />
                      <span>Channel root</span>
                    </div>
                  )}
                </ChannelCanvasDropTarget>
                {rootCanvases.map(canvas => renderCanvasRow(canvas, 'pl-2'))}
              </div>
            )}
          </div>
        </div>
      </ChannelCanvasMoveDndProvider>
    </>
  );
};
