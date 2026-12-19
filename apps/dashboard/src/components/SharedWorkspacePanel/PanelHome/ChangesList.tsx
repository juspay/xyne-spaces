import { useCallback, useId, useMemo, useState, type ReactElement } from 'react';
import { ChevronRight, FileText, GitCompare } from 'lucide-react';
import { cn } from '../../../utils/classNames';
import { useIntersectionObserver } from '../../../hooks/useIntersectionObserver';
import { lazyComponent } from '../../../utils/lazyComponent';
import type { ConversationArtifact } from '../../../services/XyneAI/XyneAIArtifactsService';
import { cardThumbnail } from '../SharedWorkspacePanel.utils';
import { changeTitle, changeTotals, splitFolder, type ChangedFile } from './changedFiles';
import { useChangedFiles, type ChangedFilesStatus } from './useThumbnailData';

const TRACK = 'SHARED_WORKSPACE_PANEL';
const ROW_HEIGHT = 'h-9';
const ICON = 'size-3.5 shrink-0 text-muted-foreground';
const ADDED_TEXT = 'text-(--diff-stat-add-fg)';
const REMOVED_TEXT = 'text-(--diff-stat-del-fg)';
const CHEVRON = 'transition-transform motion-reduce:transition-none';
const ROW_BUTTON =
  'flex w-full min-w-0 items-center text-left outline-hidden transition-colors hover:bg-muted focus-visible:bg-muted';

const ChangeFileDiff = lazyComponent(
  async () => ({ default: (await import('./ChangeFileDiff')).ChangeFileDiff }),
  () => <div className='h-9 border-t border-border' />,
  () => (
    <p className='border-t border-border px-3 py-2 text-xs text-muted-foreground'>
      Couldn&apos;t show this file. Open the change to see it.
    </p>
  ),
);

function changeWord(file: ChangedFile): string {
  if (file.type === 'new') return 'new file, ';
  if (file.type === 'deleted') return 'deleted file, ';
  if (file.prevPath) return `renamed from ${file.prevPath}, `;
  return '';
}

const KIND_LABEL: Record<Exclude<ChangedFile['kind'], 'text' | 'rename'>, string> = {
  binary: 'Binary',
  mode: 'Mode changed',
  empty: 'Empty',
  unchanged: 'No changes',
};

function kindNote(file: ChangedFile): string {
  if (file.kind === 'binary') return 'Binary file, no text to show.';
  if (file.kind === 'mode' && file.mode) {
    return `File mode changed from ${file.mode.from} to ${file.mode.to}.`;
  }
  if (file.kind === 'rename') return 'Moved with no content changes.';
  if (file.kind === 'empty') {
    return file.type === 'deleted' ? 'Empty file deleted.' : 'Empty file added.';
  }
  return 'No text changes.';
}

function fileSummary(file: ChangedFile): string {
  if (file.kind === 'text') return `${file.added} added, ${file.removed} removed`;
  if (file.kind === 'rename') return 'no content changes';
  return KIND_LABEL[file.kind].toLowerCase();
}

function fileLetter(type: ChangedFile['type']): string | null {
  if (type === 'new') return 'A';
  if (type === 'deleted') return 'D';
  if (type === 'rename-pure' || type === 'rename-changed') return 'R';
  return null;
}

function fileCount(files: number): string {
  return files === 1 ? '1 file' : `${files} files`;
}

function emptyState(
  artifact: ConversationArtifact,
  source: string | null,
  status: ChangedFilesStatus,
): { text: string; openable: boolean } | null {
  if (artifact.status === 'STALE') return { text: 'Out of date', openable: true };
  if (source === null) return { text: 'No preview', openable: true };
  if (status === 'too-large') return { text: 'Too large to preview', openable: true };
  if (status === 'failed') return { text: 'Couldn\u2019t load the files', openable: true };
  if (status === 'ready') return { text: 'No preview', openable: true };
  return null;
}

function Stat({ added, removed }: { added: number; removed: number }): ReactElement {
  return (
    <span className='shrink-0 font-mono text-xs tabular-nums'>
      <span className={ADDED_TEXT}>+{added}</span> <span className={REMOVED_TEXT}>−{removed}</span>
    </span>
  );
}

function FileRow({
  file,
  open,
  onToggle,
}: {
  file: ChangedFile;
  open: boolean;
  onToggle: () => void;
}): ReactElement {
  const diffId = useId();
  const { head, tail } = splitFolder(file.folder);
  const letter = fileLetter(file.type);
  const tone = file.type === 'new' ? ADDED_TEXT : file.type === 'deleted' ? REMOVED_TEXT : null;
  const path = file.folder ? `${file.folder}/${file.name}` : file.name;
  const shownPath = file.prevPath ? `${file.prevPath} \u2192 ${path}` : path;
  const modeNote =
    file.kind === 'text' && file.mode
      ? ` \u00b7 mode ${file.mode.from} \u2192 ${file.mode.to}`
      : '';
  return (
    <div className='border-t border-border'>
      <button
        type='button'
        onClick={onToggle}
        aria-expanded={open}
        aria-label={`${path}, ${changeWord(file)}${fileSummary(file)}`}
        aria-controls={open ? diffId : undefined}
        className={cn(ROW_BUTTON, ROW_HEIGHT, 'gap-1.5 pr-3 pl-2')}
        data-track-category={TRACK}
        data-track-name={open ? 'HOME_COLLAPSE_CHANGE_FILE' : 'HOME_EXPAND_CHANGE_FILE'}
      >
        <ChevronRight className={cn(ICON, CHEVRON, open && 'rotate-90')} aria-hidden='true' />
        <FileText className={ICON} aria-hidden='true' />
        <span
          className={cn('max-w-[60%] shrink-0 truncate text-[13px]', tone ?? 'text-foreground')}
        >
          {file.name}
        </span>
        <span className='flex min-w-0 flex-1 text-xs text-muted-foreground'>
          {head ? <span className='min-w-0 truncate'>{head}</span> : null}
          {tail ? <span className='max-w-[70%] shrink-0 truncate'>{tail}</span> : null}
        </span>
        {letter ? (
          <span
            className={cn(
              'shrink-0 font-mono text-[11px] font-medium',
              tone ?? 'text-muted-foreground',
            )}
          >
            {letter}
          </span>
        ) : null}
        {file.kind === 'text' ? (
          <Stat added={file.added} removed={file.removed} />
        ) : file.kind === 'rename' ? null : (
          <span className='shrink-0 text-xs text-muted-foreground'>{KIND_LABEL[file.kind]}</span>
        )}
      </button>
      {open ? (
        <>
          <p className='border-t border-border px-3 py-1.5 font-mono text-[11px] leading-4 break-all text-muted-foreground'>
            {shownPath}
            {modeNote}
          </p>
          {file.kind === 'text' ? (
            <ChangeFileDiff id={diffId} diff={file.diff} lineCount={file.lineCount} />
          ) : (
            <p
              id={diffId}
              className='border-t border-border px-3 py-2 text-xs text-muted-foreground'
            >
              {kindNote(file)}
            </p>
          )}
        </>
      ) : null}
    </div>
  );
}

function ChangeTitle({ title }: { title: string }): ReactElement {
  return (
    <>
      <GitCompare className={ICON} aria-hidden='true' />
      <span className='min-w-0 flex-1 truncate text-[13px] font-medium text-foreground'>
        {title}
      </span>
    </>
  );
}

function ChangeGroup({
  artifact,
  onOpenArtifact,
}: {
  artifact: ConversationArtifact;
  onOpenArtifact: (artifactId: string) => void;
}): ReactElement {
  const thumbnail = useMemo(() => cardThumbnail(artifact), [artifact]);
  const source = thumbnail?.kind === 'diff' ? thumbnail.source : null;
  const [inView, setInView] = useState(false);
  const onVisible = useCallback(() => setInView(true), []);
  const ref = useIntersectionObserver<HTMLDivElement>(onVisible, { threshold: 0.1 });
  const { status, files } = useChangedFiles(source, inView);
  const totals = useMemo(() => changeTotals(files), [files]);
  const [openKeys, setOpenKeys] = useState<ReadonlySet<string>>(() => new Set());
  const filesId = useId();
  const hasFiles = status === 'ready' && files.length > 0;
  const allOpen = hasFiles && files.every(file => openKeys.has(file.key));
  const empty = hasFiles ? null : emptyState(artifact, source, status);
  const title = changeTitle(artifact.title);

  const toggleAll = (): void =>
    setOpenKeys(allOpen ? new Set() : new Set(files.map(file => file.key)));
  const toggleFile = (key: string): void =>
    setOpenKeys(current => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <div
      ref={ref}
      className='overflow-hidden rounded-lg border border-border bg-background'
      data-change-status={status}
    >
      {hasFiles ? (
        <button
          type='button'
          onClick={toggleAll}
          aria-expanded={allOpen}
          aria-controls={filesId}
          aria-label={`${title}, ${fileCount(totals.files)}, ${totals.added} added, ${totals.removed} removed`}
          className={cn(ROW_BUTTON, ROW_HEIGHT, 'gap-2 pr-3 pl-3')}
          data-track-category={TRACK}
          data-track-name={allOpen ? 'HOME_COLLAPSE_CHANGE' : 'HOME_EXPAND_CHANGE'}
        >
          <ChangeTitle title={title} />
          <span className='shrink-0 text-xs text-muted-foreground'>{fileCount(totals.files)}</span>
          <Stat added={totals.added} removed={totals.removed} />
          <ChevronRight className={cn(ICON, CHEVRON, allOpen && 'rotate-90')} aria-hidden='true' />
        </button>
      ) : (
        <div className={cn('flex min-w-0 items-center gap-2 px-3', ROW_HEIGHT)}>
          <ChangeTitle title={title} />
        </div>
      )}
      {hasFiles ? (
        <div id={filesId}>
          {files.map(file => (
            <FileRow
              key={file.key}
              file={file}
              open={openKeys.has(file.key)}
              onToggle={() => toggleFile(file.key)}
            />
          ))}
        </div>
      ) : empty ? (
        <div
          className={cn(
            'flex items-center gap-1 border-t border-border px-3 text-xs text-muted-foreground',
            ROW_HEIGHT,
          )}
        >
          <span className='min-w-0 truncate'>{empty.text}</span>
          {empty.openable ? (
            <button
              type='button'
              onClick={() => onOpenArtifact(artifact.id)}
              aria-label={`Open ${artifact.title}`}
              className='shrink-0 rounded-sm px-1 font-medium text-foreground underline-offset-2 outline-hidden hover:underline focus-visible:underline'
              data-track-category={TRACK}
              data-track-name='HOME_OPEN_CHANGE'
            >
              Open
            </button>
          ) : null}
        </div>
      ) : (
        <div className={cn('flex items-center border-t border-border px-3', ROW_HEIGHT)}>
          <span className='h-2 w-2/5 animate-pulse rounded-full bg-muted motion-reduce:animate-none' />
        </div>
      )}
    </div>
  );
}

export function ChangesList({
  items,
  onOpenArtifact,
}: {
  items: readonly ConversationArtifact[];
  onOpenArtifact: (artifactId: string) => void;
}): ReactElement {
  return (
    <div className='flex flex-col gap-2'>
      {items.map(artifact => (
        <ChangeGroup key={artifact.id} artifact={artifact} onOpenArtifact={onOpenArtifact} />
      ))}
    </div>
  );
}
