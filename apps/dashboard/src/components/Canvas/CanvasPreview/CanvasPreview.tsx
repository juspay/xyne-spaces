import React, { useContext, useEffect, useMemo } from 'react';
import { FileText, X } from 'lucide-react';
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
import { openCanvasInArtifactPanel } from '../../ArtifactPanel/artifactPanelStore';

interface CanvasPreviewProps {
  canvasId?: string;
  onClose?: () => void;
  expanded?: boolean;
}

const inlineItemText = (item: unknown): string => {
  if (typeof item === 'string') return item;
  if (typeof item !== 'object' || item === null || !('text' in item)) return '';
  const { text } = item as { text: unknown };
  return typeof text === 'string' ? text : '';
};

const inlineText = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as unknown[]).map(inlineItemText).join('');
};

const withoutRepeatedTitle = (
  blocks: PartialBlock[],
  title: string | undefined,
): PartialBlock[] => {
  const [first, ...rest] = blocks;
  if (!first || first.type !== 'heading' || rest.length === 0 || !title) return blocks;
  const heading = inlineText(first.content).trim().toLowerCase();
  const normalizedTitle = title.trim().toLowerCase();
  if (!heading) return blocks;
  return normalizedTitle === heading || normalizedTitle.startsWith(`${heading} `) ? rest : blocks;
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

  // Ensure we have valid content for BlockNote (blocks unknown to the schema stripped)
  const validContent = useMemo(
    () =>
      content && Array.isArray(content) && content.length > 0
        ? withoutRepeatedTitle(
            removeUnknownBlocks(content as PartialBlock[], knownCanvasBlockTypes),
            canvas?.title,
          )
        : undefined,
    [content, canvas?.title],
  );

  // Create a read-only editor instance with URL resolver
  const editor = useCreateBlockNote({
    schema: canvasSchema,
    resolveFileUrl,
    ...(validContent ? { initialContent: validContent } : {}),
  });

  useEffect(() => {
    if (validContent && editor) {
      editor.replaceBlocks(editor.document, validContent);
    }
  }, [validContent, editor]);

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
      const canvasUrl = `${shareableOrigin}/chat/canvas/${canvasId}`;
      window.open(canvasUrl, '_blank');
      return;
    }

    if (canvasId && openCanvasInArtifactPanel(canvasId)) return;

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
        <div className='relative flex w-full max-w-[720px] animate-pulse flex-col overflow-hidden rounded-xl border border-border bg-background'>
          <div className='flex items-start gap-3 p-3 pr-8 border-b border-border'>
            <div className='shrink-0 p-2 bg-muted rounded-lg'>
              <FileText size={18} className='text-muted-foreground/30' />
            </div>
            <div className='flex-1 min-w-0 space-y-2 py-1'>
              <div className='h-4 bg-muted rounded w-3/4' />
              <div className='h-3 bg-muted rounded w-1/4' />
            </div>
          </div>
          <div className='w-full bg-card p-4'>
            <div className='h-[220px] bg-muted rounded' />
          </div>
        </div>
      );
    }

    return (
      <div className='relative flex w-full max-w-[560px] items-center gap-3 rounded-[10px] border border-border bg-background p-3'>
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
  if (blob ? !validContent : !canvas.content || canvas.isCollaborative) {
    return (
      <div
        className='relative flex w-full max-w-[560px] cursor-pointer items-center gap-3 rounded-[10px] border border-border bg-background p-3 transition-colors hover:border-input'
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
        {onClose && (
          <button
            type='button'
            className='absolute top-2 right-2 z-10 p-1 rounded-full bg-muted/80 hover:bg-muted focus:outline-hidden focus:ring-2 focus:ring-border'
            onClick={handleClose}
            aria-label='Close preview'
            data-track-category='CANVAS'
            data-track-name='Close_Canvas_Preview'
            data-track-metadata={JSON.stringify({ canvasId })}
          >
            <X size={14} className='text-muted-foreground' />
          </button>
        )}
        <div className='shrink-0 p-2 bg-status-success rounded-lg text-white'>
          <FileText size={18} />
        </div>
        <div className='flex-1 min-w-0'>
          <h4 className='text-[13px] font-semibold text-foreground truncate'>{canvas.title}</h4>
          <div className='text-xs text-muted-foreground mt-0.5'>Click to open canvas</div>
        </div>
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
      className='relative flex w-full max-w-[720px] cursor-pointer flex-col overflow-hidden rounded-xl border border-border bg-background transition-colors hover:border-input'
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
      {onClose && (
        <button
          type='button'
          className='absolute top-2 right-2 z-10 rounded-md p-1 hover:bg-foreground/4 focus:outline-hidden focus:ring-2 focus:ring-border'
          onClick={handleClose}
          aria-label='Close preview'
          data-track-category='CANVAS'
          data-track-name='Close_Canvas_Preview'
          data-track-metadata={JSON.stringify({ canvasId })}
        >
          <X size={14} className='text-muted-foreground' />
        </button>
      )}

      <div className='flex min-w-0 items-center gap-2 py-2.5 pl-3 pr-9'>
        <FileText size={16} className='shrink-0 text-muted-foreground' />
        <h4 className='truncate text-[13px] font-medium text-foreground'>{canvas.title}</h4>
        <span className='shrink-0 text-[13px] text-muted-foreground'>Canvas</span>
      </div>

      <div className='relative w-full bg-background'>
        <div className='pointer-events-none relative max-h-[96px] select-none overflow-hidden'>
          <div className='canvas-surface canvas-surface-preview'>
            <BlockNoteView
              editor={
                editor as unknown as BlockNoteEditor<BlockSchema, InlineContentSchema, StyleSchema>
              }
              editable={false} // Read-only mode
              theme={blockNoteTheme}
              sideMenu={false} // Hide side menu
              formattingToolbar={false} // Hide formatting toolbar
            />
          </div>
          <div className='pointer-events-none absolute right-0 bottom-0 left-0 h-8 bg-linear-to-t from-background to-transparent' />
        </div>
      </div>
    </div>
  );
};
