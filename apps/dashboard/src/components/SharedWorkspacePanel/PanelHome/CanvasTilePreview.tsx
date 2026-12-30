import { useMemo, type ReactElement, type ReactNode } from 'react';
import {
  canvasPreviewLines,
  withoutRepeatedTitle,
} from '../../Canvas/CanvasPreview/canvasPreviewLines';
import { useCanvasBlocks } from '../../Canvas/CanvasPreview/useCanvasBlocks';
import { MiniPageTile } from './MiniPageTile';

const CANVAS_TILE_LINES = 10;

export function CanvasTilePreview({
  canvasId,
  title,
  loading,
  fallback,
}: {
  canvasId: string;
  title: string;
  loading: ReactNode;
  fallback: ReactNode;
}): ReactElement {
  const { canvas, isLoading, isEncrypted, blocks } = useCanvasBlocks(canvasId);
  const lines = useMemo(
    () =>
      blocks
        ? canvasPreviewLines(
            withoutRepeatedTitle(blocks, canvas?.title ?? title),
            CANVAS_TILE_LINES,
          )
        : [],
    [blocks, canvas?.title, title],
  );
  if (!canvas || (isEncrypted && !blocks)) return <>{isLoading ? loading : fallback}</>;
  if (canvas.isCollaborative || lines.length === 0) return <>{fallback}</>;
  return <MiniPageTile title={canvas.title || title} lines={lines} />;
}
