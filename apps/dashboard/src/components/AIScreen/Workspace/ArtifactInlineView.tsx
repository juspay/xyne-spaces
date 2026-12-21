import type { ReactElement, ReactNode } from 'react';
import { Download, ExternalLink } from 'lucide-react';
import { downloadFile } from '../../../services/clients/fileFetchService';
import CanvasScreen from '../../Canvas/CanvasScreen';
import { openLink } from '../../../utils/openLink';
import type { ConversationArtifact } from '../../../services/XyneAI/XyneAIArtifactsService';
import { safeHttpUrl } from './safeHttpUrl';
import { LocalDiffView, LocalDiffActions, isLocalDiffArtifact } from './LocalDiffView';
import type { ReviewGuide } from './reviewDiff';
import { DesignPanel } from './design/DesignPanel';
import {
  Centered,
  FileView,
  HtmlDocView,
  MarkdownView,
  SandboxedFrame,
} from '../../workspaceItems/primitives';
import { itemFromArtifact } from '../../workspaceItems';
import { AiBrowserItemView } from './AiBrowserItemView';
import { Button } from '@/components/ui/Button';

function attachmentDownloadUrl(refId: string): string {
  return `/xyne-ai/v2/attachments/${encodeURIComponent(refId)}/download`;
}

export function artifactInlineActions(artifact: ConversationArtifact): ReactElement | null {
  const url = safeHttpUrl(artifact.openRef.url ?? artifact.url);

  if (artifact.kind === 'SPEC') {
    return (
      <Button
        variant='ghost'
        size='iconSm'
        type='button'
        onClick={() => {
          void downloadFile(attachmentDownloadUrl(artifact.openRef.refId), artifact.title);
        }}
        aria-label='Download'
        title='Download'
        className='grid place-items-center size-7'
        data-track-category='AskAI'
        data-track-name='workspace-artifact-download'
      >
        <Download className='size-4 h-4 w-4' />
      </Button>
    );
  }

  if (isLocalDiffArtifact(artifact)) {
    return <LocalDiffActions artifact={artifact} />;
  }

  const linkable = artifact.kind === 'PREVIEW' || artifact.kind === 'DIFF';

  if (linkable && artifact.status === 'STALE') {
    return <span className='shrink-0 text-xs text-muted-foreground'>Ended</span>;
  }

  if (linkable && !url) {
    return <span className='shrink-0 text-xs text-muted-foreground'>Link unavailable</span>;
  }

  if (url && linkable) {
    return (
      <Button
        variant='ghost'
        size='iconSm'
        type='button'
        onClick={event => openLink(url, event, { force: 'external' })}
        aria-label='Open in a new tab'
        title='Open in a new tab'
        className='grid place-items-center size-7'
        data-track-category='AskAI'
        data-track-name='workspace-artifact-open-tab'
      >
        <ExternalLink className='size-4 h-4 w-4' />
      </Button>
    );
  }

  return null;
}

export interface ArtifactInlineViewProps {
  artifact: ConversationArtifact;
  appPane: ReactNode;
  reviewGuide?: ReviewGuide | null;
}

export function ArtifactInlineView({
  artifact,
  appPane,
  reviewGuide,
}: ArtifactInlineViewProps): ReactElement {
  if (artifact.status === 'DELETED') {
    return <Centered>This artifact has been deleted.</Centered>;
  }

  const url = safeHttpUrl(artifact.openRef.url ?? artifact.url);

  switch (artifact.kind) {
    case 'CANVAS':
      return (
        <div className='h-full w-full bg-background'>
          <CanvasScreen canvasId={artifact.openRef.refId} />
        </div>
      );
    case 'REACT_APP':
      return <div className='h-full w-full min-w-0'>{appPane}</div>;
    case 'FILE':
    case 'UPLOAD':
      return (
        <FileView
          url={attachmentDownloadUrl(artifact.openRef.refId)}
          title={artifact.title}
          {...(artifact.mimeType ? { mimeType: artifact.mimeType } : {})}
          {...(artifact.size ? { size: artifact.size } : {})}
        />
      );
    case 'SPEC':
      return (
        <MarkdownView url={attachmentDownloadUrl(artifact.openRef.refId)} title={artifact.title} />
      );
    case 'DESIGN_HTML':
      return <DesignPanel artifact={artifact} />;
    case 'PREVIEW':
    case 'DIFF':
      if (isLocalDiffArtifact(artifact))
        return <LocalDiffView artifact={artifact} guide={reviewGuide ?? null} />;
      if (artifact.status === 'STALE') return <Centered>This sandbox has ended.</Centered>;
      return url ? (
        <SandboxedFrame url={url} title={artifact.title} />
      ) : (
        <Centered>Link unavailable</Centered>
      );
    case 'REVIEW_ROOM':
    case 'LESSON':
      return (
        <HtmlDocView url={attachmentDownloadUrl(artifact.openRef.refId)} title={artifact.title} />
      );
    case 'LINK':
      return <AiBrowserItemView item={itemFromArtifact(artifact)} />;
    case 'PAGE':
      return <AiBrowserItemView item={itemFromArtifact(artifact)} />;
  }
}
