import { useState, type ReactElement } from 'react';
import type { FileDiffMetadata } from '@pierre/diffs';
import { FileDiff } from '@pierre/diffs/react';
import { cn } from '../../../utils/classNames';
import { ArtifactRenderBoundary } from '../../flowUI/nodes/ArtifactRenderBoundary';
import { CardFoldToggle } from '../../flowUI/nodes/cardPrimitives';
import { DIFFS_TYPOGRAPHY, SOFT_DIFF_TINTS, useDiffsTheme } from '../../flowUI/nodes/useDiffsTheme';

const FOLDED_LINES = 10;

export function ChangeFileDiff({
  id,
  diff,
  lineCount,
}: {
  id: string;
  diff: FileDiffMetadata;
  lineCount: number;
}): ReactElement {
  const themeOptions = useDiffsTheme();
  const [showAll, setShowAll] = useState(false);
  const foldable = lineCount > FOLDED_LINES;
  return (
    <div id={id} className='border-t border-border'>
      <div
        className={cn(
          DIFFS_TYPOGRAPHY,
          SOFT_DIFF_TINTS,
          foldable && !showAll ? 'max-h-[216px] overflow-hidden' : 'max-h-[560px] overflow-auto',
        )}
      >
        <ArtifactRenderBoundary fallbackText={diff.name}>
          <FileDiff
            fileDiff={diff}
            options={{
              ...themeOptions,
              disableFileHeader: true,
              diffStyle: 'unified',
              diffIndicators: 'classic',
              overflow: 'scroll',
            }}
            disableWorkerPool
          />
        </ArtifactRenderBoundary>
      </div>
      {foldable ? (
        <CardFoldToggle
          expanded={showAll}
          onToggle={() => setShowAll(open => !open)}
          collapsedLabel={`Show all ${lineCount} lines`}
          trackCategory='SHARED_WORKSPACE_PANEL'
        />
      ) : null}
    </div>
  );
}
