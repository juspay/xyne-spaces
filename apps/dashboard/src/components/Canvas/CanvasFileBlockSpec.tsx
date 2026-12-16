import { defaultBlockSpecs } from '@blocknote/core';
import {
  AddFileButton,
  AudioBlock,
  createReactBlockSpec,
  FileBlockWrapper,
  ImageBlock,
  useResolveUrl,
  useUploadLoading,
  VideoBlock,
} from '@blocknote/react';
import axios from 'axios';
import { Download, FileText, Loader2 } from 'lucide-react';
import type { ComponentProps, ReactElement } from 'react';
import { toast } from '@/utils/toast';

const fileConfig = defaultBlockSpecs.file.config;

/**
 * A default spec's `meta`, carried over with its render.
 *
 * BlockNote decides which block a pasted or dropped file becomes by scanning
 * every spec's `meta.fileBlockAccept` for one that accepts the file's type.
 * Replacing a spec's render without carrying its meta drops that, nothing
 * matches, and every paste falls back to a plain file block — an image
 * included. Spread rather than assigned, so an absent meta stays absent under
 * exactOptionalPropertyTypes.
 */
function metaOf<TMeta>(spec: { implementation: { meta?: TMeta } }): { meta?: TMeta } {
  return spec.implementation.meta ? { meta: spec.implementation.meta } : {};
}

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : 'FILE';
};

/**
 * Download rather than navigate.
 *
 * `<a download>` only applies same-origin, and uploads are served from storage,
 * so the file is pulled down and handed over as a blob. Falling back to opening
 * it keeps a blocked request from looking like a dead button.
 */
async function downloadFile(url: string, name: string): Promise<void> {
  try {
    const response = await axios.get<Blob>(url, { responseType: 'blob' });
    const blobUrl = URL.createObjectURL(response.data);
    const anchor = document.createElement('a');
    anchor.href = blobUrl;
    anchor.download = name || 'download';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(blobUrl);
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer');
    toast.error('Could not download', { description: 'Opened the file instead.' });
  }
}

function FileCard({ url, name }: { url: string; name: string }): ReactElement {
  // props.url holds an attachment id, not a url. The image, video and audio blocks
  // resolve it through the editor; without doing the same the download fetches a
  // relative path and hands back the app's own HTML. Resolved here rather than in
  // the caller so it never runs for a block that has nothing to resolve yet.
  const resolved = useResolveUrl(url);
  const downloadUrl = (resolved.loadingState === 'loading' ? url : resolved.downloadUrl) || url;
  const label = name || url;

  return (
    <div
      contentEditable={false}
      className='canvas-file-card group/file my-1 flex w-full items-center gap-3 rounded-lg border border-border bg-muted/30 p-3 transition-colors hover:bg-muted/60'
    >
      <span className='grid size-10 shrink-0 place-items-center rounded-md bg-background text-muted-foreground'>
        <FileText size={18} />
      </span>
      <span className='min-w-0 flex-1'>
        <span className='block truncate text-sm font-medium text-foreground' title={label}>
          {label}
        </span>
        <span className='block text-xs text-muted-foreground'>{extensionOf(label)}</span>
      </span>
      <button
        type='button'
        title='Download'
        aria-label={`Download ${label}`}
        className='grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-foreground'
        onMouseDown={event => {
          // The editor reclaims the selection on mouseup, so a click never lands.
          event.preventDefault();
          event.stopPropagation();
          void downloadFile(downloadUrl, label);
        }}
      >
        <Download size={16} />
      </button>
    </div>
  );
}

function UploadingCard({ name }: { name: string }): ReactElement {
  return (
    <div
      contentEditable={false}
      className='canvas-file-card my-1 flex w-full items-center gap-3 rounded-lg border border-dashed border-border bg-muted/20 p-3'
      role='status'
      aria-live='polite'
    >
      <span className='grid size-10 shrink-0 place-items-center rounded-md bg-background text-muted-foreground'>
        <Loader2 size={18} className='animate-spin' />
      </span>
      <span className='min-w-0 flex-1'>
        <span className='block truncate text-sm font-medium text-foreground' title={name}>
          {name}
        </span>
        <span className='block text-xs text-muted-foreground'>Uploading…</span>
      </span>
    </div>
  );
}

/**
 * A file in the document, shown as a card you can download from.
 *
 * BlockNote renders an uploaded file as an icon and its name and nothing else,
 * with no way to get the file back out. Before anything is uploaded this defers
 * to BlockNote's own add-file button, so the upload flow is untouched.
 *
 * While an upload is running the card is rendered without FileBlockWrapper, which
 * would otherwise show its own bare "Loading..." for any block with no url yet.
 */
type FileBlockViewProps = Pick<ComponentProps<typeof FileBlockWrapper>, 'block' | 'editor'>;

function FileBlockView({ block, editor }: FileBlockViewProps): ReactElement {
  const url = String(block.props.url ?? '');
  const name = String(block.props.name ?? '');
  const isUploading = useUploadLoading(block.id);

  if (isUploading) {
    return (
      <div className='bn-file-block-content-wrapper w-full'>
        <UploadingCard name={name} />
      </div>
    );
  }

  return (
    <FileBlockWrapper block={block} editor={editor}>
      {url ? <FileCard url={url} name={name} /> : <AddFileButton block={block} editor={editor} />}
    </FileBlockWrapper>
  );
}

export const canvasFileBlockSpec = createReactBlockSpec(
  fileConfig,
  {
    ...metaOf(defaultBlockSpecs.file),
    render: ({ block, editor }) => <FileBlockView block={block} editor={editor} />,
  },
  defaultBlockSpecs.file.extensions,
)();

/**
 * The same uploading card for BlockNote's own image, video and audio blocks.
 *
 * Dragging or pasting a file creates one of those directly rather than a file
 * block, so without this those routes still show the bare "Loading..." that the
 * file block no longer does.
 */
function withUploadingCard<P extends { block: { id: string; props: { name: string } } }>(
  Block: (props: P) => ReactElement,
): (props: P) => ReactElement {
  return function MediaBlock(props: P): ReactElement {
    const isUploading = useUploadLoading(props.block.id);
    if (!isUploading) return <Block {...props} />;

    return (
      <div className='bn-file-block-content-wrapper w-full'>
        <UploadingCard name={props.block.props.name} />
      </div>
    );
  };
}

export const canvasImageBlockSpec = createReactBlockSpec(
  defaultBlockSpecs.image.config,
  { ...metaOf(defaultBlockSpecs.image), render: withUploadingCard(ImageBlock) },
  defaultBlockSpecs.image.extensions,
)();

export const canvasVideoBlockSpec = createReactBlockSpec(
  defaultBlockSpecs.video.config,
  { ...metaOf(defaultBlockSpecs.video), render: withUploadingCard(VideoBlock) },
  defaultBlockSpecs.video.extensions,
)();

export const canvasAudioBlockSpec = createReactBlockSpec(
  defaultBlockSpecs.audio.config,
  { ...metaOf(defaultBlockSpecs.audio), render: withUploadingCard(AudioBlock) },
  defaultBlockSpecs.audio.extensions,
)();
