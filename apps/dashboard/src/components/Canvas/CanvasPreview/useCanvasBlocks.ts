import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { PartialBlock } from '@blocknote/core';
import { isEncryptedBlob } from '@xyne/shared/crypto/canvasBlob';
import { queries } from '../../../zero/queries';
import { useCachedQuery } from '../../../hooks/useCachedQuery';
import { readCanvasBlocks } from '../../../utils/canvasVersioning';
import type { Canvas } from '../Canvas.types';

export interface CanvasBlocks {
  canvas: Canvas | undefined;
  isLoading: boolean;
  isEncrypted: boolean;
  blocks: PartialBlock[] | undefined;
}

export function useCanvasBlocks(canvasId: string | undefined): CanvasBlocks {
  const [zeroCanvas, zeroCanvasDetails] = useCachedQuery(
    queries.getCanvas({ canvasId: canvasId || '' }),
    {
      enabled: !!canvasId,
    },
  );
  const canvas = (zeroCanvas ?? undefined) as unknown as Canvas | undefined;

  const blob = isEncryptedBlob(canvas?.content) ? canvas.content : null;
  const { data: blobBlocks, isPending: blobPending } = useQuery({
    queryKey: ['canvas-preview-content', canvas?.id, blob?.data],
    queryFn: () => readCanvasBlocks(canvas?.id ?? '', blob),
    enabled: Boolean(blob && canvas),
    staleTime: Infinity,
  });
  const content = blob ? blobBlocks : canvas?.content;

  const blocks = useMemo(
    () => (Array.isArray(content) && content.length > 0 ? (content as PartialBlock[]) : undefined),
    [content],
  );

  return {
    canvas,
    isLoading: zeroCanvasDetails?.type !== 'complete' || (Boolean(blob) && blobPending),
    isEncrypted: Boolean(blob),
    blocks,
  };
}
