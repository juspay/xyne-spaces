import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { Globe, Play } from 'lucide-react';
import { cn } from '../../../utils/classNames';
import { useIntersectionObserver } from '../../../hooks/useIntersectionObserver';
import { lazyComponent } from '../../../utils/lazyComponent';
import { artifactKindIcon } from '../../AIScreen/Workspace/artifactKinds';
import type { ConversationArtifact } from '../../../services/XyneAI/XyneAIArtifactsService';
import {
  cardThumbnail,
  fileTypeTag,
  picturePlacement,
  pictureShape,
  type PictureShape,
} from '../SharedWorkspacePanel.utils';
import { MiniPageTile } from './MiniPageTile';
import { PageTile } from './PageTile';
import { diffPreview, markdownPreviewLines } from './thumbnailText';
import { useThumbnailImage, useThumbnailText } from './useThumbnailData';

const TILE =
  'relative flex aspect-[16/10] w-full items-center justify-center overflow-hidden rounded-lg border border-border bg-muted transition-colors group-hover:border-input group-hover:bg-border/70';
const TILE_ICON = 'size-5 text-muted-foreground/70';
const REVEAL = 'animate-fade-in motion-reduce:animate-none';
const MARKDOWN_TILE_LINES = 10;
const DIFF_TILE_LINES = 12;

const CanvasTilePreview = lazyComponent(
  async () => ({ default: (await import('./CanvasTilePreview')).CanvasTilePreview }),
  props => props.loading,
  props => props.fallback,
);

function IconTile({ artifact }: { artifact: ConversationArtifact }): ReactElement {
  const tag = fileTypeTag(artifact);
  return (
    <>
      {artifactKindIcon(artifact.kind, TILE_ICON)}
      {tag ? (
        <span className='absolute bottom-2 left-2 rounded border border-border bg-background px-1.5 text-[10px] leading-4 font-medium text-muted-foreground'>
          {tag}
        </span>
      ) : null}
    </>
  );
}

function LoadingTile({ artifact }: { artifact: ConversationArtifact }): ReactElement {
  return (
    <span className={cn(REVEAL, '[animation-delay:300ms]')}>
      {artifactKindIcon(artifact.kind, TILE_ICON)}
    </span>
  );
}

function ImageTile({
  source,
  fit,
  video,
  enabled,
  loading,
  fallback,
}: {
  source: string;
  fit: 'top' | 'center';
  video: boolean;
  enabled: boolean;
  loading: ReactNode;
  fallback: ReactNode;
}): ReactElement {
  const { status, url } = useThumbnailImage(source, enabled);
  const [broken, setBroken] = useState(false);
  const [shape, setShape] = useState<PictureShape | null>(null);
  if (status === 'failed' || broken) return <>{fallback}</>;
  if (!url) return <>{loading}</>;
  const placement = shape ? picturePlacement(shape, fit) : null;
  return (
    <>
      <img
        src={url}
        alt=''
        draggable={false}
        onLoad={event =>
          setShape(
            pictureShape(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight),
          )
        }
        onError={() => setBroken(true)}
        className={cn(
          'absolute inset-0 size-full',
          placement === 'whole' && 'object-contain',
          placement === 'top' && 'object-cover object-top',
          placement === 'center' && 'object-cover object-center',
          placement === null ? 'opacity-0' : REVEAL,
        )}
      />
      {video ? (
        <span className='absolute inset-0 m-auto flex size-9 items-center justify-center rounded-full bg-black/55 text-white'>
          <Play className='size-4 translate-x-px fill-current' aria-hidden='true' />
        </span>
      ) : null}
    </>
  );
}

function MarkdownTile({
  source,
  enabled,
  loading,
  fallback,
}: {
  source: string;
  enabled: boolean;
  loading: ReactNode;
  fallback: ReactNode;
}): ReactElement {
  const { status, text } = useThumbnailText(source, enabled);
  const lines = useMemo(
    () => (text === null ? [] : markdownPreviewLines(text, MARKDOWN_TILE_LINES)),
    [text],
  );
  if (status === 'failed' || (status === 'ready' && lines.length === 0)) return <>{fallback}</>;
  if (status !== 'ready') return <>{loading}</>;
  return <MiniPageTile title={null} lines={lines} />;
}

function LinkTile({
  host,
  path,
  title,
  icon,
}: {
  host: string;
  path: string;
  title: string;
  icon: string | null;
}): ReactElement {
  const [broken, setBroken] = useState(false);
  const heading = title.trim() || host;
  return (
    <span className='absolute inset-0 flex flex-col overflow-hidden bg-background text-left'>
      <span className='flex shrink-0 items-center gap-1.5 border-b border-border bg-muted px-2.5 py-1.5'>
        {icon && !broken ? (
          <img
            src={icon}
            alt=''
            draggable={false}
            loading='lazy'
            referrerPolicy='no-referrer'
            onError={() => setBroken(true)}
            className='size-3.5 shrink-0 rounded-[3px]'
          />
        ) : (
          <Globe className='size-3.5 shrink-0 text-muted-foreground' aria-hidden='true' />
        )}
        <span className='truncate text-[11px] leading-4 text-muted-foreground'>
          {host}
          {path}
        </span>
      </span>
      <span className='px-3 pt-2.5'>
        <span className='line-clamp-3 text-[13px] leading-[18px] font-medium text-foreground'>
          {heading}
        </span>
      </span>
    </span>
  );
}

function DiffTile({
  source,
  enabled,
  loading,
  fallback,
}: {
  source: string;
  enabled: boolean;
  loading: ReactNode;
  fallback: ReactNode;
}): ReactElement {
  const { status, text } = useThumbnailText(source, enabled);
  const preview = useMemo(
    () => (text === null ? null : diffPreview(text, DIFF_TILE_LINES)),
    [text],
  );
  if (status === 'failed' || (status === 'ready' && !preview)) return <>{fallback}</>;
  if (!preview) return <>{loading}</>;
  return (
    <span className='absolute inset-0 flex flex-col overflow-hidden bg-background pt-2 text-left [mask-image:linear-gradient(to_bottom,black_75%,transparent)]'>
      <span className='flex items-center gap-1.5 px-2.5 pb-1.5 text-[11px] font-medium text-foreground'>
        <span>
          {preview.files} {preview.files === 1 ? 'file' : 'files'}
        </span>
        <span className='font-mono text-emerald-600 [[data-theme=midnight]_&]:text-emerald-400'>
          +{preview.added}
        </span>
        <span className='font-mono text-rose-600 [[data-theme=midnight]_&]:text-rose-400'>
          −{preview.removed}
        </span>
      </span>
      {preview.lines.map((line, index) => (
        <span
          key={index}
          className={cn(
            'block truncate whitespace-pre px-2.5 font-mono text-[10px] leading-4 text-foreground/80',
            line.kind === 'add' && 'bg-emerald-500/10',
            line.kind === 'remove' && 'bg-rose-500/10',
          )}
        >
          {line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '} {line.text}
        </span>
      ))}
    </span>
  );
}

export function CardTile({ artifact }: { artifact: ConversationArtifact }): ReactElement {
  const thumbnail = useMemo(() => cardThumbnail(artifact), [artifact]);
  const [inView, setInView] = useState(false);
  const onVisible = useCallback(() => setInView(true), []);
  const ref = useIntersectionObserver<HTMLSpanElement>(onVisible, { threshold: 0.1 });

  const fallback = <IconTile artifact={artifact} />;
  const loading = <LoadingTile artifact={artifact} />;

  let content: ReactNode = fallback;
  if (thumbnail?.kind === 'image') {
    content = (
      <ImageTile
        source={thumbnail.source}
        fit={thumbnail.fit}
        video={thumbnail.video}
        enabled={inView}
        loading={loading}
        fallback={fallback}
      />
    );
  } else if (thumbnail?.kind === 'markdown') {
    content = (
      <MarkdownTile
        source={thumbnail.source}
        enabled={inView}
        loading={loading}
        fallback={fallback}
      />
    );
  } else if (thumbnail?.kind === 'diff') {
    content = (
      <DiffTile source={thumbnail.source} enabled={inView} loading={loading} fallback={fallback} />
    );
  } else if (thumbnail?.kind === 'link') {
    content = (
      <LinkTile
        host={thumbnail.host}
        path={thumbnail.path}
        title={artifact.title}
        icon={artifact.favicon ?? null}
      />
    );
  } else if (thumbnail?.kind === 'page') {
    content = (
      <PageTile
        source={thumbnail.source}
        title={artifact.title}
        enabled={inView}
        loading={loading}
        fallback={fallback}
      />
    );
  } else if (thumbnail?.kind === 'canvas') {
    content = inView ? (
      <CanvasTilePreview
        canvasId={thumbnail.canvasId}
        title={artifact.title}
        loading={loading}
        fallback={fallback}
      />
    ) : (
      loading
    );
  }

  return (
    <span ref={ref} className={TILE} data-thumbnail={thumbnail?.kind ?? 'none'}>
      {content}
    </span>
  );
}
