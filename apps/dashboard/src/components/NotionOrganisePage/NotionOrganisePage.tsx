import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, X } from 'lucide-react';
import { notionMigrationApi, type NotionPageItem } from '../../api/notionMigrationApi';
import Button from '../ui/Button';
import Input from '../ui/Input';
import { Checkbox } from '../ui/Checkbox/Checkbox';
import { Popover } from '../ui/Popover';
import { cn } from '../../utils/classNames';
import { usePlatform } from '../../hooks/usePlatform';
import type {
  Destination,
  Destinations,
  MovePicker,
  NotionOrganisePageProps,
} from './NotionOrganisePage.types';
import {
  CANVASES,
  CANVASES_HINT,
  channelLabel,
  descendantsOf,
  destinationLabel,
  initialDestinations,
  ownPages,
  placementsFor,
  visibleRows,
} from './NotionOrganisePage.utils';

/** A moved row's highlight: shown at once, held, then faded out. */
const HOLD_MS = 350;
const FADE_MS = 900;

interface UndoState {
  dests: Destinations;
  selected: Set<string>;
  newFolders: Record<string, string[]>;
}

const GRID = 'grid grid-cols-[40px_minmax(140px,1fr)_minmax(180px,280px)] items-center gap-3';

/**
 * Organise a Notion import (token or OAuth) before anything is created: choose a channel (and folder) for the
 * pages they created in Notion, or keep them in Canvases. Pages someone else owns are shown where
 * they'll be, and can't be selected.
 */
export function NotionOrganisePage({
  job,
  onClose,
  onStarted,
}: NotionOrganisePageProps): React.JSX.Element {
  // —— State and hooks ———
  // Only pages they created in Notion: everyone else's are imported where their owners put them.
  const pages = useMemo(() => ownPages(job.pages ?? []), [job.pages]);
  const othersCount = (job.pages?.length ?? 0) - pages.length;
  const [dests, setDests] = useState<Destinations>(() => initialDestinations(pages));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [picker, setPicker] = useState<MovePicker | null>(null);
  const [newFolders, setNewFolders] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Rows just moved (briefly highlighted), and the "Moved … · Undo" toast.
  const [flash, setFlash] = useState<Set<string>>(new Set());
  // Rows whose highlight is fading out (a slow transition back to no colour).
  const [fading, setFading] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState<{ text: string; ids: string[]; undo: UndoState } | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fadeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const { isMobile } = usePlatform();
  const { data: channels = [] } = useQuery({
    queryKey: ['notion-migration', 'channels'],
    queryFn: notionMigrationApi.listChannels,
  });
  const folderChannel = picker?.step === 'folder' ? picker.channelId : null;
  const { data: folders = [] } = useQuery({
    queryKey: ['notion-migration', 'folders', folderChannel],
    queryFn: () => notionMigrationApi.listFolders(folderChannel!),
    enabled: folderChannel !== null,
  });

  useEffect(
    () => (): void => {
      clearTimeout(flashTimer.current);
      clearTimeout(fadeTimer.current);
      clearTimeout(toastTimer.current);
    },
    [],
  );

  // —— Derived values ———
  const rows = visibleRows(pages, expanded, query);
  // Only top-level pages are picked and moved; the pages under them go along.
  const placeable = rows.filter(p => p.canPlace && !p.parentKey).map(p => p.key);
  const allChecked = placeable.length > 0 && placeable.every(k => selected.has(k));
  const someChecked = !allChecked && placeable.some(k => selected.has(k));
  const childrenOf = useMemo(() => {
    const map = new Map<string, NotionPageItem[]>();
    for (const p of pages)
      if (p.parentKey) map.set(p.parentKey, [...(map.get(p.parentKey) ?? []), p]);
    return map;
  }, [pages]);
  const hover = (classes: string): string => (!isMobile ? classes : '');

  // —— Handlers ———
  const toggleRow = (page: NotionPageItem, on: boolean): void => {
    setSelected(sel => {
      const next = new Set(sel);
      if (on) next.add(page.key);
      else next.delete(page.key);
      return next;
    });
    // Open it, so they can see the sub-pages that move with it.
    if (on && childrenOf.has(page.key)) setExpanded(e => new Set(e).add(page.key));
  };

  const toggleAll = (on: boolean): void =>
    setSelected(sel => {
      const next = new Set(sel);
      placeable.forEach(k => (on ? next.add(k) : next.delete(k)));
      return next;
    });

  const toggleExpand = (key: string): void =>
    setExpanded(e => {
      const next = new Set(e);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const apply = (dest: Destination, folders?: Record<string, string[]>): void => {
    const tops = [...selected];
    // Sub-pages go wherever their top-level page goes.
    const ids = [...new Set(tops.flatMap(k => [k, ...descendantsOf(pages, k)]))];
    const undo: UndoState = { dests, selected, newFolders };
    setDests(d => ({ ...d, ...Object.fromEntries(ids.map(k => [k, dest])) }));
    if (folders) setNewFolders(folders);
    setPicker(null);
    // Moved: clear the selection right away so the next selection starts fresh; keep a brief highlight.
    setSelected(new Set());
    setFlash(new Set(ids));
    const where = dest.channelId
      ? `${channelLabel(dest.channelId, channels)}${(dest.newFolder ?? dest.folderName) ? ` › ${dest.newFolder ?? dest.folderName}` : ''}`
      : CANVASES;
    const subPages = ids.length - tops.length;
    setToast({
      text: `Moved ${tops.length} page${tops.length === 1 ? '' : 's'}${subPages > 0 ? ` and ${subPages} sub-page${subPages === 1 ? '' : 's'}` : ''} to ${where}`,
      ids,
      undo,
    });
    clearTimeout(flashTimer.current);
    clearTimeout(toastTimer.current);
    clearTimeout(fadeTimer.current);
    setFading(new Set());
    // Show the highlight, hold it briefly, then fade it out smoothly.
    flashTimer.current = setTimeout(() => {
      setFlash(new Set());
      setFading(new Set(ids));
      fadeTimer.current = setTimeout(() => setFading(new Set()), FADE_MS);
    }, HOLD_MS);
    toastTimer.current = setTimeout(() => setToast(null), 6000);
  };

  const undoMove = (): void => {
    if (!toast) return;
    clearTimeout(flashTimer.current);
    clearTimeout(toastTimer.current);
    setDests(toast.undo.dests);
    setSelected(toast.undo.selected);
    setNewFolders(toast.undo.newFolders);
    setFlash(new Set());
    setFading(new Set());
    setToast(null);
  };

  const dismissToast = (): void => {
    if (!toast) return;
    clearTimeout(toastTimer.current);
    clearTimeout(flashTimer.current);
    setSelected(sel => new Set([...sel].filter(k => !toast.ids.includes(k))));
    setFlash(new Set());
    setFading(new Set());
    setToast(null);
  };

  const createFolder = (channelId: string, name: string): void => {
    const clean = name.trim();
    if (!clean) return;
    const existing = folders.find(f => f.name.toLowerCase() === clean.toLowerCase());
    if (existing) {
      apply({ channelId, folderId: existing.id, folderName: existing.name });
      return;
    }
    apply(
      { channelId, folderId: null, newFolder: clean },
      { ...newFolders, [channelId]: [...new Set([...(newFolders[channelId] ?? []), clean])] },
    );
  };

  const startImport = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await notionMigrationApi.organise(job.id, placementsFor(pages, dests));
      await onStarted();
      onClose();
    } catch (e) {
      setError(
        (e as { response?: { data?: { message?: string } } }).response?.data?.message ??
          'Import didn’t start. Try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  // —— Render ———
  return (
    <div className='min-h-full bg-background px-6 pb-16 pt-10'>
      <div className='mx-auto flex max-w-[960px] flex-col gap-4'>
        <h1 className='m-0 text-[22px] font-semibold'>Organise pages</h1>

        <div className='flex flex-wrap items-center gap-3'>
          <div className='w-[260px] max-w-full'>
            <Input
              id={`notion-organise-search-${job.id}`}
              type='search'
              placeholder='Search pages'
              aria-label='Search pages'
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </div>
          {pages.length > 0 && (
            <span className='text-[13px] tabular-nums text-muted-foreground'>
              {pages.length} page{pages.length === 1 ? '' : 's'}
            </span>
          )}
        </div>

        <div className='overflow-hidden rounded-xl border border-border'>
          <div
            className={cn(
              GRID,
              'border-b border-border px-4 py-2.5 text-xs font-semibold text-muted-foreground',
            )}
          >
            <Checkbox
              label=''
              checked={allChecked}
              indeterminate={someChecked}
              onChange={toggleAll}
              disabled={placeable.length === 0}
              ariaLabel='Select all pages'
              data-track-category='NOTION_MIGRATION'
              data-track-name='ORGANISE_SELECT_ALL'
            />
            <span>Page</span>
            <span>Imports to</span>
          </div>
          {/* Rows scroll inside the box; it stops growing at the screen's height. A darker thumb than the app default so the bar is visible on white. */}
          <div className='max-h-[max(240px,calc(100vh-340px))] overflow-y-auto [scrollbar-color:hsl(var(--muted-foreground)/0.45)_transparent] [&::-webkit-scrollbar-thumb]:bg-muted-foreground/45'>
            {rows.map(page => {
              const kids = childrenOf.get(page.key) ?? [];
              const isTop = !page.parentKey;
              const open = isTop && (expanded.has(page.key) || query.trim() !== '');
              // Collapsed top-level page: say how many pages move with it.
              const subCount = isTop && !open ? descendantsOf(pages, page.key).length : 0;
              const dest = dests[page.key] ?? { channelId: null, folderId: null };
              return (
                <div
                  key={page.key}
                  className={cn(
                    GRID,
                    'min-h-9 border-b border-border px-4 py-2 last:border-b-0',
                    flash.has(page.key)
                      ? 'bg-primary/[0.10] transition-none'
                      : fading.has(page.key)
                        ? 'transition-colors duration-[900ms] ease-out'
                        : cn('transition-colors', selected.has(page.key) && 'bg-primary/[0.06]'),
                  )}
                >
                  {isTop ? (
                    <Checkbox
                      label=''
                      checked={selected.has(page.key)}
                      onChange={on => toggleRow(page, on)}
                      disabled={!page.canPlace}
                      ariaLabel={page.title}
                      data-track-category='NOTION_MIGRATION'
                      data-track-name='ORGANISE_SELECT_PAGE'
                    />
                  ) : (
                    // Sub-pages move with their top-level page, so they can't be picked on their own.
                    <span />
                  )}
                  <div
                    className='flex min-w-0 items-center gap-1'
                    style={{ paddingLeft: `${page.depth * 32}px` }}
                  >
                    {isTop && kids.length > 0 ? (
                      <button
                        type='button'
                        aria-label={open ? 'Collapse' : 'Expand'}
                        aria-expanded={open}
                        onClick={() => toggleExpand(page.key)}
                        className={cn(
                          'inline-flex size-7 items-center justify-center rounded-md text-muted-foreground',
                          hover('hover:bg-accent'),
                        )}
                        data-track-category='NOTION_MIGRATION'
                        data-track-name='ORGANISE_EXPAND'
                      >
                        {open ? (
                          <ChevronDown className='size-3' />
                        ) : (
                          <ChevronRight className='size-3' />
                        )}
                      </button>
                    ) : (
                      isTop && <span className='inline-block w-7' />
                    )}
                    <span className='truncate'>{page.title}</span>
                    {/* Token import: someone else's page — say whose it stays. */}
                    {isTop && (page.owner ?? page.notionOwner) && (
                      <span className='ml-1.5 shrink-0 truncate text-xs text-muted-foreground'>
                        · {page.owner ?? `${page.notionOwner ?? ''} (not on Spaces)`}
                      </span>
                    )}
                    {subCount > 0 && (
                      <span className='ml-1.5 shrink-0 text-xs text-muted-foreground'>
                        +{subCount} sub-page{subCount === 1 ? '' : 's'}
                      </span>
                    )}
                  </div>
                  <span
                    className={cn(
                      'truncate text-[13px]',
                      dest.channelId && page.canPlace ? 'text-foreground' : 'text-muted-foreground',
                    )}
                    title={dest.channelId ? undefined : CANVASES_HINT}
                  >
                    {destinationLabel(page, dest, channels)}
                    {dest.newFolder && ' (new)'}
                  </span>
                </div>
              );
            })}
            {rows.length === 0 && (
              <div className='px-4 py-6 text-[13px] text-muted-foreground'>
                {pages.length === 0
                  ? 'None of these pages were created by you in Notion, so there’s nothing to organise.'
                  : 'No pages match.'}
              </div>
            )}
          </div>
        </div>
        <p className='m-0 text-[13px] text-muted-foreground'>
          {job.kind === 'token'
            ? 'Each page stays private to the person who created it in Notion (you, when they’re not on Spaces), wherever you put it. To share one with a channel, use the canvas’s Share menu after import.'
            : 'Access stays as in Notion: only you and people who have these pages in Notion can open them, wherever you put them. To share one with a channel, use the canvas’s Share menu after import.'}
          {othersCount > 0 &&
            ` ${othersCount} page${othersCount === 1 ? '' : 's'} owned by others will be imported where their owners put them.`}
        </p>

        <div className='sticky bottom-0 z-30 flex flex-wrap items-center justify-between gap-2 bg-background py-4'>
          <div className='flex min-w-0 items-center gap-3'>
            <Popover
              open={picker !== null}
              onOpenChange={open => setPicker(open ? { step: 'channel', query: '' } : null)}
              side='top'
              align='start'
              className='w-[300px] p-1.5'
              trigger={
                <Button
                  variant='outline'
                  disabled={selected.size === 0}
                  aria-haspopup='menu'
                  data-track-category='NOTION_MIGRATION'
                  data-track-name='ORGANISE_MOVE_TO'
                >
                  Move to
                  <ChevronUp className='size-3' />
                </Button>
              }
            >
              {picker?.step === 'channel' && (
                <ChannelStep
                  query={picker.query}
                  channels={channels}
                  onQuery={q => setPicker({ step: 'channel', query: q })}
                  onCanvases={() => apply({ channelId: null, folderId: null })}
                  onChannel={id =>
                    setPicker({
                      step: 'folder',
                      channelId: id,
                      query: '',
                      creating: false,
                      name: '',
                    })
                  }
                  hover={hover}
                />
              )}
              {picker?.step === 'folder' && (
                <FolderStep
                  picker={picker}
                  channelName={channelLabel(picker.channelId, channels)}
                  folders={folders}
                  created={newFolders[picker.channelId] ?? []}
                  onPicker={setPicker}
                  onBack={() => setPicker({ step: 'channel', query: '' })}
                  onRoot={() => apply({ channelId: picker.channelId, folderId: null })}
                  onFolder={f =>
                    apply({ channelId: picker.channelId, folderId: f.id, folderName: f.name })
                  }
                  onCreate={name => createFolder(picker.channelId, name)}
                  hover={hover}
                />
              )}
            </Popover>
            {selected.size === 0 && (
              <span className='whitespace-nowrap text-[13px] text-muted-foreground'>
                Select pages to move them
              </span>
            )}
            {error && <span className='text-[13px] text-destructive'>{error}</span>}
          </div>
          <div className='flex gap-2'>
            <Button
              variant='outline'
              onClick={onClose}
              data-track-category='NOTION_MIGRATION'
              data-track-name='ORGANISE_CANCEL'
            >
              Cancel
            </Button>
            <Button
              disabled={busy}
              loading={busy}
              trackId='notion_migration_organise_import'
              onClick={() => void startImport()}
              data-track-category='NOTION_MIGRATION'
              data-track-name='ORGANISE_IMPORT'
            >
              Import
            </Button>
          </div>
        </div>
      </div>

      {toast && (
        <div
          role='status'
          aria-live='polite'
          className='fixed bottom-[88px] left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 whitespace-nowrap rounded-[10px] bg-foreground py-2 pl-4 pr-2 text-[13px] text-background shadow-[0_10px_30px_rgba(0,0,0,0.18)]'
        >
          <span>{toast.text}</span>
          <button
            type='button'
            onClick={undoMove}
            className='rounded-md px-2 py-1 font-semibold hover:bg-background/15'
            data-track-category='NOTION_MIGRATION'
            data-track-name='ORGANISE_UNDO'
          >
            Undo
          </button>
          <button
            type='button'
            aria-label='Dismiss'
            onClick={dismissToast}
            className='rounded-md px-2 py-1.5 hover:bg-background/15'
            data-track-category='NOTION_MIGRATION'
            data-track-name='ORGANISE_DISMISS_TOAST'
          >
            <X className='size-3' />
          </button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Move to menu steps
// ---------------------------------------------------------------------------------------------
const OPTION =
  'flex min-h-[34px] w-full items-center justify-between gap-3 rounded-md px-2.5 text-left text-[13px]';

function ChannelStep({
  query,
  channels,
  onQuery,
  onCanvases,
  onChannel,
  hover,
}: {
  query: string;
  channels: Array<{ id: string; name: string }>;
  onQuery: (q: string) => void;
  onCanvases: () => void;
  onChannel: (id: string) => void;
  hover: (classes: string) => string;
}): React.JSX.Element {
  const q = query.trim().toLowerCase().replace(/^#/, '');
  const shown = channels.filter(c => !q || c.name.toLowerCase().includes(q));
  return (
    <div className='flex flex-col'>
      <Input
        id='notion-organise-channel-search'
        autoFocus
        placeholder='Search channels'
        aria-label='Search channels'
        value={query}
        onChange={e => onQuery(e.target.value)}
      />
      <div className='mt-1.5 flex max-h-[260px] flex-col overflow-y-auto'>
        {(!q || CANVASES.toLowerCase().includes(q)) && (
          <button
            type='button'
            onClick={onCanvases}
            className={cn(OPTION, hover('hover:bg-accent'))}
            data-track-category='NOTION_MIGRATION'
            data-track-name='ORGANISE_PICK_CANVASES'
          >
            <span>{CANVASES}</span>
            <span className='text-xs text-muted-foreground'>{CANVASES_HINT}</span>
          </button>
        )}
        {shown.map(c => (
          <button
            key={c.id}
            type='button'
            onClick={() => onChannel(c.id)}
            className={cn(OPTION, hover('hover:bg-accent'))}
            data-track-category='NOTION_MIGRATION'
            data-track-name='ORGANISE_PICK_CHANNEL'
          >
            <span className='truncate'>#{c.name}</span>
            <ChevronRight className='size-3 text-muted-foreground' />
          </button>
        ))}
        {shown.length === 0 && q && (
          <div className='px-2.5 py-2 text-xs text-muted-foreground'>
            No channels you’re in match.
          </div>
        )}
      </div>
    </div>
  );
}

function FolderStep({
  picker,
  channelName,
  folders,
  created,
  onPicker,
  onBack,
  onRoot,
  onFolder,
  onCreate,
  hover,
}: {
  picker: Extract<MovePicker, { step: 'folder' }>;
  channelName: string;
  folders: Array<{ id: string; name: string }>;
  created: string[];
  onPicker: (p: MovePicker) => void;
  onBack: () => void;
  onRoot: () => void;
  onFolder: (f: { id: string; name: string }) => void;
  onCreate: (name: string) => void;
  hover: (classes: string) => string;
}): React.JSX.Element {
  const q = picker.query.trim();
  const ql = q.toLowerCase();
  const all = [
    ...folders.map(f => ({ ...f, isNew: false })),
    ...created
      .filter(n => !folders.some(f => f.name.toLowerCase() === n.toLowerCase()))
      .map(n => ({ id: '', name: n, isNew: true })),
  ];
  const shown = all.filter(f => !ql || f.name.toLowerCase().includes(ql));
  const exact = all.some(f => f.name.toLowerCase() === ql);

  if (picker.creating) {
    return (
      <div className='flex flex-col gap-2 p-1'>
        <span className='text-xs font-semibold text-muted-foreground'>
          New folder in {channelName}
        </span>
        <Input
          id='notion-organise-new-folder'
          autoFocus
          placeholder='Folder name'
          aria-label='Folder name'
          value={picker.name}
          maxLength={100}
          onChange={e => onPicker({ ...picker, name: e.target.value })}
          onKeyDown={e => e.key === 'Enter' && onCreate(picker.name)}
        />
        <div className='flex justify-end gap-2'>
          <Button
            variant='ghost'
            size='sm'
            onClick={() => onPicker({ ...picker, creating: false })}
            data-track-category='NOTION_MIGRATION'
            data-track-name='ORGANISE_NEW_FOLDER_BACK'
          >
            Back
          </Button>
          <Button
            size='sm'
            disabled={!picker.name.trim()}
            onClick={() => onCreate(picker.name)}
            data-track-category='NOTION_MIGRATION'
            data-track-name='ORGANISE_NEW_FOLDER_CREATE'
          >
            Create
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className='flex flex-col'>
      <button
        type='button'
        onClick={onBack}
        className={cn(OPTION, 'justify-start gap-1.5 font-semibold', hover('hover:bg-accent'))}
        data-track-category='NOTION_MIGRATION'
        data-track-name='ORGANISE_FOLDER_BACK'
      >
        <ChevronLeft className='size-3' />
        <span className='truncate'>{channelName}</span>
      </button>
      <Input
        id='notion-organise-folder-search'
        autoFocus
        placeholder='Search folders'
        aria-label='Search folders'
        value={picker.query}
        maxLength={100}
        onChange={e => onPicker({ ...picker, query: e.target.value })}
      />
      <div className='mt-1.5 flex max-h-[260px] flex-col overflow-y-auto'>
        {!q && (
          <button
            type='button'
            onClick={onRoot}
            className={cn(OPTION, hover('hover:bg-accent'))}
            data-track-category='NOTION_MIGRATION'
            data-track-name='ORGANISE_PICK_ROOT'
          >
            <span>No folder</span>
            <span className='text-xs text-muted-foreground'>Channel root</span>
          </button>
        )}
        {shown.map(f => (
          <button
            key={f.isNew ? `new:${f.name}` : f.id}
            type='button'
            onClick={() => (f.isNew ? onCreate(f.name) : onFolder(f))}
            className={cn(OPTION, hover('hover:bg-accent'))}
            data-track-category='NOTION_MIGRATION'
            data-track-name='ORGANISE_PICK_FOLDER'
          >
            <span className='truncate'>{f.name}</span>
            {f.isNew && <span className='text-xs text-muted-foreground'>New</span>}
          </button>
        ))}
        {q && !exact && (
          <button
            type='button'
            onClick={() => onCreate(q)}
            className={cn(OPTION, 'font-semibold text-primary', hover('hover:bg-accent'))}
            data-track-category='NOTION_MIGRATION'
            data-track-name='ORGANISE_CREATE_FOLDER'
          >
            Create folder “{q}”
          </button>
        )}
        {!q && (
          <button
            type='button'
            onClick={() => onPicker({ ...picker, creating: true, name: '' })}
            className={cn(OPTION, 'font-semibold text-primary', hover('hover:bg-accent'))}
            data-track-category='NOTION_MIGRATION'
            data-track-name='ORGANISE_NEW_FOLDER'
          >
            + New folder
          </button>
        )}
      </div>
    </div>
  );
}
