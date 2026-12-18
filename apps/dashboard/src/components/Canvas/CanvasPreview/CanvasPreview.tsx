import React, { useContext, useEffect, useMemo } from 'react';
import { Copy, FileText, X } from 'lucide-react';
import { toast } from 'sonner';
import { useParams, useLocation } from 'react-router-dom';
import { useShareableOrigin } from '../../../hooks/useShareableOrigin';
import { useCreateBlockNote } from '@blocknote/react';
import { BlockNoteView } from '@blocknote/mantine';
import {
  BlockNoteEditor,
  BlockSchema,
  InlineContentSchema,
  PartialBlock,
  StyleSchema,
} from '@blocknote/core';
import '@blocknote/core/fonts/inter.css';
import '@blocknote/mantine/style.css';

import { canvasSchema, knownCanvasBlockTypes } from '../canvasSchema';
import { resolveFileUrl, removeUnknownBlocks } from '../../../utils/canvasUtils';
import { queries } from '../../../zero/queries';
import { Canvas } from '../Canvas.types';
import { useRouteContext } from '../../../hooks/useRouteContext';
import { ThreadNavigationContext } from '../../Chat/ThreadNavigationContext';
import { useCachedQuery } from '../../../hooks/useCachedQuery';
import { usePlatform } from '../../../hooks/usePlatform';
import { useTheme } from '../../../hooks/useTheme';
import { useNavigate } from '../../../hooks/useWorkspaceNavigate';
import { useQuery } from '@tanstack/react-query';
import { isEncryptedBlob } from '@xyne/shared/crypto/canvasBlob';
import { readCanvasBlocks } from '../../../utils/canvasVersioning';
import { formatRelativeTime } from '../../../utils/dateUtils';
import { canvasPreviewLines, withoutRepeatedTitle } from './canvasPreviewLines';

interface CanvasPreviewProps {
  canvasId?: string;
  onClose?: () => void;
  expanded?: boolean;
}

const PREVIEW_LINE_LIMIT = 4;

const updatedLabel = (canvas: Canvas): string | null => {
  const editedAt = canvas.lastEditedAt ?? canvas.updatedAt;
  if (!editedAt) return null;
  const relative = formatRelativeTime(editedAt);
  return `Updated ${relative === 'Just now' ? 'just now' : relative}`;
};

const CanvasCardHeader: React.FC<{ title: string; detail: string }> = ({ title, detail }) => (
  <div className='flex min-w-0 items-center gap-2.5 py-2.5 pl-3 pr-16'>
    <div className='flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted'>
      <FileText size={18} className='text-foreground' />
    </div>
    <div className='min-w-0'>
      <h4 className='truncate text-sm font-semibold text-foreground'>{title}</h4>
      <p className='truncate text-xs text-muted-foreground'>{detail}</p>
    </div>
  </div>
);

const CARD_ACTION_BUTTON =
  'rounded-md p-1 hover:bg-foreground/4 focus:outline-hidden focus:ring-2 focus:ring-ring';

const CanvasCardActions: React.FC<{
  canvasId: string;
  canvasUrl: string;
  onClose: ((event: React.MouseEvent) => void) | undefined;
}> = ({ canvasId, canvasUrl, onClose }) => {
  const handleCopy = (event: React.MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    navigator.clipboard
      .writeText(canvasUrl)
      .then(() => toast.success('Link copied to clipboard'))
      .catch(() => toast.error('Failed to copy link'));
  };

  const stopKey = (event: React.KeyboardEvent): void => event.stopPropagation();

  return (
    <div className='absolute top-2 right-2 z-10 flex items-center gap-0.5 transition-opacity md:opacity-0 md:group-hover/canvas-card:opacity-100 md:focus-within:opacity-100'>
      <button
        type='button'
        className={CARD_ACTION_BUTTON}
        onClick={handleCopy}
        onKeyDown={stopKey}
        aria-label='Copy canvas link'
        title='Copy link'
        data-track-category='CANVAS'
        data-track-name='Copy_Canvas_Link'
        data-track-metadata={JSON.stringify({ canvasId })}
      >
        <Copy size={14} className='text-muted-foreground' />
      </button>
      {onClose && (
        <button
          type='button'
          className={CARD_ACTION_BUTTON}
          onClick={onClose}
          onKeyDown={stopKey}
          aria-label='Close preview'
          data-track-category='CANVAS'
          data-track-name='Close_Canvas_Preview'
          data-track-metadata={JSON.stringify({ canvasId })}
        >
          <X size={14} className='text-muted-foreground' />
        </button>
      )}
    </div>
  );
};

export const CanvasPreview: React.FC<CanvasPreviewProps> = ({
  canvasId: propCanvasId,
  onClose,
  expanded = false,
}) => {
  const navigate = useNavigate();
  const shareableOrigin = useShareableOrigin();
  const location = useLocation();
  const { baseRoute } = useRouteContext();
  const { openCanvas } = useContext(ThreadNavigationContext);
  const { isMobile } = usePlatform();
  const { theme } = useTheme();
  const blockNoteTheme = theme === 'midnight' ? 'dark' : 'light';
  const { canvasId: paramsCanvasId, channelId } = useParams<{
    canvasId: string;
    channelId: string;
  }>();
  const canvasId = propCanvasId || paramsCanvasId;

  const [zeroCanvas, zeroCanvasDetails] = useCachedQuery(
    queries.getCanvas({ canvasId: canvasId || '' }),
    {
      enabled: !!canvasId,
    },
  );
  const canvas = zeroCanvas as unknown as Canvas;

  // A content-encrypted canvas keeps a current blob: open it with `/api/canvas/key`.
  const blob = isEncryptedBlob(canvas?.content) ? canvas.content : null;
  const { data: blobBlocks } = useQuery({
    queryKey: ['canvas-preview-content', canvas?.id, blob?.data],
    queryFn: () => readCanvasBlocks(canvas.id, blob),
    enabled: Boolean(blob),
    staleTime: Infinity,
  });
  const content = blob ? blobBlocks : canvas?.content;

  const blocks = useMemo(
    () => (Array.isArray(content) && content.length > 0 ? (content as PartialBlock[]) : undefined),
    [content],
  );

  const editorContent = useMemo(
    () => (expanded && blocks ? removeUnknownBlocks(blocks, knownCanvasBlockTypes) : undefined),
    [blocks, expanded],
  );

  const previewLines = useMemo(
    () =>
      blocks
        ? canvasPreviewLines(withoutRepeatedTitle(blocks, canvas?.title), PREVIEW_LINE_LIMIT)
        : [],
    [blocks, canvas?.title],
  );

  // Create a read-only editor instance with URL resolver
  const editor = useCreateBlockNote({
    schema: canvasSchema,
    resolveFileUrl,
    ...(editorContent ? { initialContent: editorContent } : {}),
  });

  useEffect(() => {
    if (editorContent && editor) {
      editor.replaceBlocks(editor.document, editorContent);
    }
  }, [editorContent, editor]);

  const canvasLink = (id: string): string => `${shareableOrigin}/chat/canvas/${id}`;

  const handleClose = (event: React.MouseEvent): void => {
    event.stopPropagation();
    if (onClose) {
      onClose();
    }
  };

  const handleNavigate = (event?: React.MouseEvent): void => {
    // Check for Cmd/Ctrl+Click to open in new tab (desktop only)
    const isCmdClick = event?.metaKey || event?.ctrlKey;
    if (!isMobile && isCmdClick && canvasId) {
      window.open(canvasLink(canvasId), '_blank');
      return;
    }

    if (canvasId && openCanvas) {
      openCanvas(canvasId);
      return;
    }

    // Hash-based overlay is only handled by ChatView (under /chat/*). Outside of
    // /chat/* (e.g. /support/*) the hash listener doesn't exist, so fall through
    // to a full-page navigation to /chat/canvas/{id}.
    const isChatRoute = location.pathname.startsWith('/chat/');
    if (channelId && canvasId && isChatRoute) {
      void navigate(`${location.pathname}#canvas=${canvasId}`);
    } else if (canvasId) {
      void navigate(`/chat/canvas/${canvasId}`);
    } else {
      void navigate(`${baseRoute}/canvas/`);
    }
  };

  if (!canvas) {
    const isLoading = zeroCanvasDetails?.type !== 'complete';

    if (isLoading) {
      return (
        <div className='relative flex w-full max-w-chat-card animate-pulse flex-col overflow-hidden rounded-xl border border-border bg-background'>
          <div className='flex items-center gap-2.5 py-2.5 pl-3 pr-9'>
            <div className='size-9 shrink-0 rounded-lg bg-muted' />
            <div className='min-w-0 flex-1 space-y-1.5'>
              <div className='h-3.5 w-1/2 rounded bg-muted' />
              <div className='h-3 w-1/4 rounded bg-muted' />
            </div>
          </div>
          <div className='space-y-2 border-t border-border px-3 py-3'>
            <div className='h-3 w-11/12 rounded bg-muted' />
            <div className='h-3 w-2/3 rounded bg-muted' />
            <div className='h-3 w-3/4 rounded bg-muted' />
          </div>
        </div>
      );
    }

    return (
      <div className='relative flex w-full max-w-chat-card items-center gap-3 rounded-[10px] border border-border bg-background p-3'>
        {onClose && (
          <button
            type='button'
            className='absolute top-2 right-2 z-10 p-1 rounded-full bg-muted/80 hover:bg-muted transition-colors duration-150 focus:outline-hidden'
            onClick={handleClose}
            aria-label='Close preview'
            data-track-category='CANVAS'
            data-track-name='Close_Canvas_Preview'
            data-track-metadata={JSON.stringify({ canvasId })}
          >
            <X size={12} className='text-muted-foreground' />
          </button>
        )}
        <div className='shrink-0 p-2 bg-muted rounded-md text-muted-foreground'>
          <FileText size={20} />
        </div>
        <div className='flex-1 min-w-0 mr-4'>
          <h4 className='text-sm font-medium text-muted-foreground italic'>
            Canvas not found or access denied
          </h4>
        </div>
      </div>
    );
  }

  // Legacy collaborative canvases show a placeholder: their DB content is stale.
  if (blob ? !blocks : !canvas.content || canvas.isCollaborative) {
    return (
      <div
        className='group/canvas-card relative flex w-full max-w-chat-card cursor-pointer flex-col overflow-hidden rounded-xl border border-border bg-background transition-colors hover:border-input'
        onClick={handleNavigate}
        role='button'
        tabIndex={0}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') {
            handleNavigate();
          }
        }}
        data-track-category='CANVAS'
        data-track-name='Navigate_To_Canvas'
        data-track-metadata={JSON.stringify({ canvasId: canvas.id })}
      >
        <CanvasCardActions
          canvasId={canvas.id}
          canvasUrl={canvasLink(canvas.id)}
          onClose={onClose ? handleClose : undefined}
        />
        <CanvasCardHeader title={canvas.title} detail='Canvas · Open canvas' />
      </div>
    );
  }

  if (expanded) {
    return (
      <div className='w-full canvas-surface'>
        <BlockNoteView
          editor={
            editor as unknown as BlockNoteEditor<BlockSchema, InlineContentSchema, StyleSchema>
          }
          editable={false}
          theme={blockNoteTheme}
          sideMenu={false}
          formattingToolbar={false}
        />
      </div>
    );
  }

  return (
    <div
      className='group/canvas-card relative flex w-full max-w-chat-card cursor-pointer flex-col overflow-hidden rounded-xl border border-border bg-background transition-colors hover:border-input'
      onClick={handleNavigate}
      data-track-category='CANVAS'
      data-track-name='Navigate_To_Canvas'
      data-track-metadata={JSON.stringify({ canvasId: canvas.id })}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          handleNavigate();
        }
      }}
      role='button'
      tabIndex={0}
    >
      <CanvasCardActions
        canvasId={canvas.id}
        canvasUrl={canvasLink(canvas.id)}
        onClose={onClose ? handleClose : undefined}
      />

      <CanvasCardHeader
        title={canvas.title}
        detail={['Canvas', updatedLabel(canvas)].filter(Boolean).join(' · ')}
      />

      {previewLines.length > 0 && (
        <div className='border-t border-border px-3 pt-2.5 pb-3'>
          <div className='max-h-20 overflow-hidden text-[13px] leading-5 text-foreground'>
            {previewLines.map((line, index) => (
              <div key={index} className='flex min-w-0 gap-1.5'>
                {line.marker && (
                  <span className='shrink-0 text-muted-foreground'>{line.marker}</span>
                )}
                <span className={`min-w-0 break-words ${line.strong ? 'font-semibold' : ''}`}>
                  {line.text}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
