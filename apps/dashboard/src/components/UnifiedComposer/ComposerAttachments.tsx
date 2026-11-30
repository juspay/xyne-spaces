import { useEffect, useRef, type ReactElement, type ReactNode } from 'react';
import {
  Database,
  FileBarGraph,
  FileCode,
  FileDefault,
  FilePdfFormat,
  FileText,
  Film,
  MultipleCrossCancelDefault,
  MusicQuaverNote,
  PhotoImageDefault,
  PresentationBargraph,
} from '@xyne/icons';
import { Tooltip } from '@/components/ui/Tooltip';
import { cn } from '@/utils/classNames';

type Kind =
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'doc'
  | 'sheet'
  | 'slides'
  | 'code'
  | 'data'
  | 'text'
  | 'archive'
  | 'file';

type IconType = typeof FileDefault;

/**
 * One glyph and one hue per kind, at the most chroma the hue holds (a lighter step on
 * Midnight). Text and unknown files stay neutral.
 */
const KINDS: Record<Kind, { Icon: IconType; tone: string }> = {
  image: {
    Icon: PhotoImageDefault,
    tone: 'text-[oklch(0.6_0.24_230)] [[data-theme=midnight]_&]:text-[oklch(0.74_0.19_230)]',
  },
  video: {
    Icon: Film,
    tone: 'text-[oklch(0.6_0.26_300)] [[data-theme=midnight]_&]:text-[oklch(0.74_0.2_300)]',
  },
  audio: {
    Icon: MusicQuaverNote,
    tone: 'text-[oklch(0.6_0.26_340)] [[data-theme=midnight]_&]:text-[oklch(0.74_0.2_340)]',
  },
  pdf: {
    Icon: FilePdfFormat,
    tone: 'text-[oklch(0.6_0.26_25)] [[data-theme=midnight]_&]:text-[oklch(0.74_0.2_25)]',
  },
  doc: {
    Icon: FileText,
    tone: 'text-[oklch(0.6_0.26_260)] [[data-theme=midnight]_&]:text-[oklch(0.74_0.2_260)]',
  },
  sheet: {
    Icon: FileBarGraph,
    tone: 'text-[oklch(0.6_0.26_150)] [[data-theme=midnight]_&]:text-[oklch(0.74_0.2_150)]',
  },
  slides: {
    Icon: PresentationBargraph,
    tone: 'text-[oklch(0.6_0.26_50)] [[data-theme=midnight]_&]:text-[oklch(0.74_0.2_50)]',
  },
  code: {
    Icon: FileCode,
    tone: 'text-[oklch(0.6_0.26_280)] [[data-theme=midnight]_&]:text-[oklch(0.74_0.2_280)]',
  },
  data: {
    Icon: Database,
    tone: 'text-[oklch(0.6_0.22_195)] [[data-theme=midnight]_&]:text-[oklch(0.74_0.18_195)]',
  },
  text: { Icon: FileText, tone: 'text-muted-foreground' },
  archive: {
    Icon: FileDefault,
    tone: 'text-[oklch(0.6_0.26_85)] [[data-theme=midnight]_&]:text-[oklch(0.74_0.2_85)]',
  },
  file: { Icon: FileDefault, tone: 'text-muted-foreground' },
};

const BY_EXT: Record<string, Kind> = {
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  heic: 'image',
  mp4: 'video',
  mov: 'video',
  webm: 'video',
  mkv: 'video',
  mp3: 'audio',
  wav: 'audio',
  m4a: 'audio',
  ogg: 'audio',
  flac: 'audio',
  pdf: 'pdf',
  doc: 'doc',
  docx: 'doc',
  rtf: 'doc',
  odt: 'doc',
  pages: 'doc',
  xls: 'sheet',
  xlsx: 'sheet',
  numbers: 'sheet',
  ods: 'sheet',
  ppt: 'slides',
  pptx: 'slides',
  key: 'slides',
  odp: 'slides',
  ts: 'code',
  tsx: 'code',
  js: 'code',
  jsx: 'code',
  py: 'code',
  rb: 'code',
  go: 'code',
  rs: 'code',
  java: 'code',
  c: 'code',
  cpp: 'code',
  cs: 'code',
  swift: 'code',
  kt: 'code',
  sh: 'code',
  sql: 'code',
  html: 'code',
  css: 'code',
  json: 'data',
  csv: 'data',
  tsv: 'data',
  yml: 'data',
  yaml: 'data',
  xml: 'data',
  parquet: 'data',
  txt: 'text',
  md: 'text',
  log: 'text',
  zip: 'archive',
  rar: 'archive',
  gz: 'archive',
  tar: 'archive',
};

function splitName(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf('.');
  return dot <= 0
    ? { stem: name, ext: '' }
    : { stem: name.slice(0, dot), ext: name.slice(dot + 1) };
}

/** The extension decides first: browsers call a .ts file "video/mp2t". */
function kindOf(file: File): Kind {
  const byExt = BY_EXT[splitName(file.name).ext.toLowerCase()];
  if (byExt) return byExt;
  const t = file.type;
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('audio/')) return 'audio';
  if (t === 'application/pdf') return 'pdf';
  if (t.startsWith('text/')) return 'text';
  return 'file';
}

export interface ComposerAttachment {
  id: string;
  file: File;
}

function AttachmentPill({
  file,
  onRemove,
  onPreview,
}: {
  file: File;
  onRemove: () => void;
  onPreview: () => void;
}): ReactElement {
  const { Icon, tone } = KINDS[kindOf(file)];
  const { stem, ext } = splitName(file.name);
  return (
    <div className={PILL}>
      <button
        type='button'
        onClick={onPreview}
        aria-label={`Preview ${file.name}`}
        className='flex h-full min-w-0 touch-manipulation items-center gap-1.5 rounded-full pe-1 ps-2.5 text-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-foreground/30'
        data-track-category='Composer'
        data-track-name='preview-attachment'
      >
        <Icon className={cn('size-3.5 shrink-0', tone)} aria-hidden />
        {/* The stem is what gets cut, so the extension always shows. */}
        <span className='flex min-w-0 text-foreground'>
          <span className='truncate'>{stem}</span>
          {ext && <span className='shrink-0'>.{ext}</span>}
        </span>
      </button>
      <button
        type='button'
        aria-label={`Remove ${file.name}`}
        onClick={onRemove}
        className='relative grid size-5 shrink-0 touch-manipulation place-items-center rounded-full text-muted-foreground transition-[color,background-color] duration-150 ease-out before:absolute before:-inset-2 [@media(hover:hover)]:hover:bg-foreground/10 [@media(hover:hover)]:hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-foreground/30'
        data-track-category='Composer'
        data-track-name='remove-attachment'
      >
        <MultipleCrossCancelDefault className='size-3' aria-hidden />
      </button>
    </div>
  );
}

const PILL =
  'relative flex h-7 max-w-[16rem] items-center rounded-full bg-secondary pe-1 transition-[background-color] duration-150 ease-out [@media(hover:hover)]:hover:bg-foreground/10';
const PILL_REMOVE =
  'relative grid size-5 shrink-0 touch-manipulation place-items-center rounded-full text-muted-foreground transition-[color,background-color] duration-150 ease-out before:absolute before:-inset-2 [@media(hover:hover)]:hover:bg-foreground/10 [@media(hover:hover)]:hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-foreground/30';

/**
 * A pill for something other than a file: an attached channel, person or ticket, a
 * knowledge scope, a mode the message will run in. Same shape as an attachment pill;
 * `accent` tints the ones that change how the message runs.
 */
export function ComposerContextPill({
  icon,
  label,
  title,
  accent = false,
  onClick,
  onRemove,
}: {
  icon: ReactNode;
  label: string;
  title?: string | undefined;
  accent?: boolean;
  /** Opens what the pill points at. */
  onClick?: (() => void) | undefined;
  onRemove?: (() => void) | undefined;
}): ReactElement {
  const body = (
    <>
      <span className='grid size-3.5 shrink-0 place-items-center [&_svg]:size-3.5'>{icon}</span>
      <span className='truncate'>{label}</span>
    </>
  );
  const bodyClass = cn(
    'flex h-full min-w-0 items-center gap-1.5 rounded-full ps-2.5 text-xs',
    onRemove ? 'pe-1' : 'pe-2',
    accent ? 'text-[color:var(--mention-color)]' : 'text-foreground',
  );
  const pill = (
    <div
      className={cn(PILL, !onRemove && 'pe-0', accent && 'bg-[var(--mention-bg)]')}
      data-testid='composer-context-pill'
    >
      {onClick ? (
        <button
          type='button'
          onClick={onClick}
          className={cn(
            bodyClass,
            'touch-manipulation focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-foreground/30',
          )}
          data-track-category='Composer'
          data-track-name='open-context'
        >
          {body}
        </button>
      ) : (
        <span className={bodyClass}>{body}</span>
      )}
      {onRemove && (
        <button
          type='button'
          aria-label={`Remove ${label}`}
          onClick={onRemove}
          className={PILL_REMOVE}
          data-track-category='Composer'
          data-track-name='remove-context'
        >
          <MultipleCrossCancelDefault className='size-3' aria-hidden />
        </button>
      )}
    </div>
  );
  // What the pill means (a mode the message runs in, a selection it applies to), on hover.
  return title ? (
    <Tooltip
      content={<span className='whitespace-pre-line'>{title}</span>}
      side='top'
      delayDuration={400}
      className='max-w-xs'
    >
      {pill}
    </Tooltip>
  ) : (
    pill
  );
}

/**
 * The shell's `header` row: one line of pills that scrolls sideways, with no scrollbar;
 * a mouse wheel scrolls it too. Holds context pills and attachment pills alike.
 */
export function ComposerPillRow({
  label = 'Attachments',
  children,
}: {
  label?: string;
  children: ReactNode;
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const onWheel = (e: WheelEvent): void => {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return (): void => el.removeEventListener('wheel', onWheel);
  }, []);
  return (
    <div
      ref={ref}
      role='group'
      aria-label={label}
      // A pixel of padding each side (pulled back by the margin) keeps focus rings unclipped.
      className='-mx-[3px] -mt-1.5 flex w-[calc(100%+6px)] snap-x gap-1.5 overflow-x-auto overscroll-x-contain px-px pb-1.5 pt-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>*]:shrink-0 [&>*]:snap-start'
    >
      {children}
    </div>
  );
}

/**
 * Files attached to the message, as pills (type glyph in its colour, then the name). A
 * pill opens its file; its × takes it off. Alone it is the whole row; inside a
 * `ComposerPillRow` (`bare`) it adds its pills to a row that holds other pills too.
 */
export function ComposerAttachments({
  items,
  onRemove,
  onPreview,
  bare = false,
}: {
  items: readonly ComposerAttachment[];
  onRemove: (id: string) => void;
  onPreview: (file: File) => void;
  bare?: boolean;
}): ReactElement | null {
  if (items.length === 0) return null;
  const pills = items.map(a => (
    <AttachmentPill
      key={a.id}
      file={a.file}
      onRemove={() => onRemove(a.id)}
      onPreview={() => onPreview(a.file)}
    />
  ));
  return bare ? <>{pills}</> : <ComposerPillRow>{pills}</ComposerPillRow>;
}
