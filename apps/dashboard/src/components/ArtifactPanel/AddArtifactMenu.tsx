import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { ChevronLeft, FilePlus2, Globe, Paperclip, Plus, SquarePen } from 'lucide-react';
import { toast } from 'sonner';
import { v4 as uuidv4 } from 'uuid';
import { Popover } from '../ui/Popover';
import { useCachedQuery } from '../../hooks/useCachedQuery';
import { queries } from '../../zero/queries';
import { canvasService } from '../../services/Canvas/canvasService';
import { formatFileSize } from '../FileViewer/utils';
import type { Canvas } from '../Canvas/Canvas.types';
import { APP_NO_DRAG_STYLE } from '../../utils/electronApp';
import { openAttachmentsInArtifactPanel, openCanvasTab, openWebTab } from './artifactPanelStore';
import { getConversationChannelId } from './conversationChannel';

type MenuView = 'menu' | 'files' | 'canvases';

const PICKER_LIMIT = 50;

const matches = (text: string, search: string): boolean =>
  text.toLowerCase().includes(search.trim().toLowerCase());

const MenuItem = ({
  icon,
  label,
  hint,
  trackName,
  onSelect,
  disabled = false,
}: {
  icon: ReactNode;
  label: string;
  hint?: string;
  trackName: string;
  onSelect: () => void;
  disabled?: boolean;
}): ReactElement => (
  <button
    type='button'
    disabled={disabled}
    onClick={onSelect}
    data-track-category='ARTIFACT_PANEL'
    data-track-name={trackName}
    className='flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm text-foreground hover:bg-muted disabled:opacity-50 disabled:pointer-events-none'
  >
    <span className='text-muted-foreground'>{icon}</span>
    <span className='flex-1 min-w-0 truncate'>{label}</span>
    {hint && <span className='shrink-0 text-xs text-muted-foreground'>{hint}</span>}
  </button>
);

const PickerShell = ({
  title,
  search,
  onSearchChange,
  onBack,
  children,
}: {
  title: string;
  search: string;
  onSearchChange: (value: string) => void;
  onBack: () => void;
  children: ReactNode;
}): ReactElement => (
  <div className='flex flex-col gap-1'>
    <div className='flex items-center gap-1 px-1'>
      <button
        type='button'
        aria-label='Back'
        onClick={onBack}
        data-track-category='ARTIFACT_PANEL'
        data-track-name='PICKER_BACK'
        className='inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground'
      >
        <ChevronLeft className='h-4 w-4' />
      </button>
      <span className='text-xs font-medium text-muted-foreground'>{title}</span>
    </div>
    <input
      autoFocus
      value={search}
      onChange={event => onSearchChange(event.target.value)}
      placeholder='Search'
      aria-label={`Search ${title.toLowerCase()}`}
      data-track-category='ARTIFACT_PANEL'
      data-track-name='PICKER_SEARCH'
      className='mx-1 h-8 rounded-md border border-border bg-background px-2 text-sm text-foreground outline-hidden focus:border-primary'
    />
    <div className='max-h-72 overflow-y-auto py-1'>{children}</div>
  </div>
);

const EmptyRow = ({ children }: { children: ReactNode }): ReactElement => (
  <p className='px-2 py-3 text-center text-xs text-muted-foreground'>{children}</p>
);

const FilesPicker = ({
  channelId,
  onBack,
  onDone,
}: {
  channelId: string | null;
  onBack: () => void;
  onDone: () => void;
}): ReactElement => {
  const [search, setSearch] = useState('');
  const [attachments, details] = useCachedQuery(
    queries.getConversationAttachementsV2({
      channelId: channelId ?? '',
      limit: PICKER_LIMIT,
      start: null,
      direction: 'forward',
    }),
    { enabled: channelId !== null },
  );
  const visible = useMemo(
    () =>
      attachments.filter(
        attachment => !attachment.isDeleted && matches(attachment.originalFilename, search),
      ),
    [attachments, search],
  );

  const renderRows = (): ReactNode => {
    if (!channelId) return <EmptyRow>Open a channel or DM to see its files</EmptyRow>;
    if (visible.length === 0) {
      return (
        <EmptyRow>{details.type === 'complete' ? 'No files found' : 'Loading files…'}</EmptyRow>
      );
    }
    return visible.map(attachment => (
      <MenuItem
        key={attachment.id}
        icon={<Paperclip className='h-4 w-4' />}
        trackName='OPEN_FILE_FROM_PICKER'
        label={attachment.originalFilename}
        hint={formatFileSize(attachment.size)}
        onSelect={() => {
          openAttachmentsInArtifactPanel(
            [
              {
                attachmentId: attachment.id,
                fileName: attachment.originalFilename,
                fileUrl: `/attachments/${attachment.id}/download`,
                mimeType: attachment.mimetype,
                fileSize: attachment.size,
                thumbnailUrl: attachment.thumbnailUrl,
              },
            ],
            0,
          );
          onDone();
        }}
      />
    ));
  };

  return (
    <PickerShell title='Files' search={search} onSearchChange={setSearch} onBack={onBack}>
      {renderRows()}
    </PickerShell>
  );
};

const CanvasPicker = ({
  channelId,
  onBack,
  onDone,
}: {
  channelId: string | null;
  onBack: () => void;
  onDone: () => void;
}): ReactElement => {
  const [search, setSearch] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [canvasRows, details] = useCachedQuery(
    queries.channelCanvasesPaginated({
      channelId: channelId ?? '',
      limit: PICKER_LIMIT,
      start: null,
    }),
    { enabled: channelId !== null },
  );
  const canvases = canvasRows as unknown as readonly Canvas[];
  const visible = useMemo(
    () => canvases.filter(canvas => matches(canvas.title || 'Untitled Canvas', search)),
    [canvases, search],
  );

  const handleCreate = async (): Promise<void> => {
    setIsCreating(true);
    const canvasId = uuidv4();
    try {
      await canvasService.createCollaborativeCanvas({
        id: canvasId,
        title: 'Untitled Canvas',
        ...(channelId ? { channelId } : {}),
      });
      openCanvasTab(canvasId);
      onDone();
    } catch {
      toast.error('Error', { description: 'Failed to create canvas' });
    } finally {
      setIsCreating(false);
    }
  };

  const renderRows = (): ReactNode => {
    if (!channelId) return <EmptyRow>Open a channel or DM to see its canvases</EmptyRow>;
    if (visible.length === 0) {
      return (
        <EmptyRow>
          {details.type === 'complete' ? 'No canvases found' : 'Loading canvases…'}
        </EmptyRow>
      );
    }
    return visible.map(canvas => (
      <MenuItem
        key={canvas.id}
        icon={<SquarePen className='h-4 w-4' />}
        trackName='OPEN_CANVAS_FROM_PICKER'
        label={canvas.title || 'Untitled Canvas'}
        onSelect={() => {
          openCanvasTab(canvas.id);
          onDone();
        }}
      />
    ));
  };

  return (
    <PickerShell title='Canvases' search={search} onSearchChange={setSearch} onBack={onBack}>
      <MenuItem
        icon={<FilePlus2 className='h-4 w-4' />}
        trackName='CREATE_CANVAS_FROM_PICKER'
        label={isCreating ? 'Creating canvas…' : 'New canvas'}
        disabled={isCreating}
        onSelect={() => void handleCreate()}
      />
      <div className='my-1 h-px bg-border' />
      {renderRows()}
    </PickerShell>
  );
};

export const AddArtifactMenu = (): ReactElement => {
  const location = useLocation();
  const channelId = getConversationChannelId(location.pathname);
  const [isOpen, setIsOpen] = useState(false);
  const [view, setView] = useState<MenuView>('menu');

  const handleOpenChange = (open: boolean): void => {
    setIsOpen(open);
    if (!open) setView('menu');
  };
  const close = (): void => handleOpenChange(false);
  const showMenu = (): void => setView('menu');

  const renderView = (): ReactElement => {
    switch (view) {
      case 'files':
        return <FilesPicker channelId={channelId} onBack={showMenu} onDone={close} />;
      case 'canvases':
        return <CanvasPicker channelId={channelId} onBack={showMenu} onDone={close} />;
      case 'menu':
        return (
          <div className='flex flex-col'>
            <MenuItem
              icon={<Globe className='h-4 w-4' />}
              trackName='ADD_BROWSER_TAB'
              label='Browser'
              onSelect={() => {
                openWebTab();
                close();
              }}
            />
            <MenuItem
              icon={<Paperclip className='h-4 w-4' />}
              trackName='SHOW_FILE_PICKER'
              label='Files'
              onSelect={() => setView('files')}
            />
            <MenuItem
              icon={<SquarePen className='h-4 w-4' />}
              trackName='SHOW_CANVAS_PICKER'
              label='Canvas'
              onSelect={() => setView('canvases')}
            />
          </div>
        );
    }
  };

  return (
    <Popover
      open={isOpen}
      onOpenChange={handleOpenChange}
      side='bottom'
      align='start'
      sideOffset={6}
      className='w-72 p-1'
      trigger={
        <button
          type='button'
          aria-label='Open in a new tab'
          title='Open in a new tab'
          data-track-category='ARTIFACT_PANEL'
          data-track-name='OPEN_ADD_MENU'
          style={APP_NO_DRAG_STYLE}
          className='inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground'
        >
          <Plus className='h-4 w-4' />
        </button>
      }
    >
      {renderView()}
    </Popover>
  );
};
