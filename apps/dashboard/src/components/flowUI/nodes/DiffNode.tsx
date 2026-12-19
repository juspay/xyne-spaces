import React, { useContext, useMemo, useState } from 'react';
import { parsePatchFiles } from '@pierre/diffs';
import { PatchDiff } from '@pierre/diffs/react';
import { CopyCopied, CopyDefault, GitCompare } from '@xyne/icons';
import type { DiffProps, FlowComponent } from '@xyne/shared';
import { useCopyButton } from '../../../hooks/useCopyButton';
import { useFlow } from '../FlowContext';
import { ArtifactRenderBoundary } from './ArtifactRenderBoundary';
import { CARD_ICON_BUTTON, CardFoldToggle, CardHeader, CardShell } from './cardPrimitives';
import { cn } from '../../../utils/classNames';
import { DIFFS_TYPOGRAPHY, SOFT_DIFF_TINTS, useDiffsTheme } from './useDiffsTheme';
import { InsideWidgetPreviewContext, WidgetPreview } from './WidgetPreview';
import { expandIntoPanel } from './panelExpand';

function diffStat(patch: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  let inHunk = false;
  for (const line of patch.split('\n')) {
    if (line.startsWith('@@')) {
      inHunk = true;
      continue;
    }
    // `--- `/`+++ ` are file headers, not changed lines — counting them inflates
    // every stat by one on each side.
    if (!inHunk || line.startsWith('+++ ') || line.startsWith('--- ')) continue;
    if (line.startsWith('+')) added++;
    else if (line.startsWith('-')) removed++;
  }
  return { added, removed };
}

/**
 * @pierre/diffs fails SILENTLY on a malformed patch: bare `@@` headers or
 * missing `--- `/`+++ ` headers make its parser emit zero hunks and log rather
 * than throw, so `PatchDiff` renders an empty box and ArtifactRenderBoundary —
 * which only catches exceptions — never fires. Producers now normalize the
 * patch before it is stored (xyne-claw-shared flow/unified-patch.ts), but cards
 * posted before that are already in the DB, and nothing stops a future producer
 * from sending something unparseable. So ask the parser up front whether it can
 * draw this patch, and fall back to plain text when it cannot.
 */
function isRenderablePatch(patch: string): boolean {
  try {
    return parsePatchFiles(patch).some(entry => entry.files.some(file => file.hunks.length > 0));
  } catch {
    return false;
  }
}

function rawLineClass(line: string): string {
  if (line.startsWith('@@')) return 'text-muted-foreground';
  if (line.startsWith('+++ ') || line.startsWith('--- ')) return 'text-muted-foreground';
  if (line.startsWith('+')) return 'text-(--diff-stat-add-fg)';
  if (line.startsWith('-')) return 'text-(--diff-stat-del-fg)';
  return 'text-foreground';
}

/** Last-resort view for a patch the diff parser cannot draw: the raw text, with
 *  +/− lines tinted, so the reader still sees the change. */
const RawPatch: React.FC<{ patch: string }> = ({ patch }) => (
  <pre className='overflow-x-auto p-4 font-mono text-xs leading-5'>
    {patch.split('\n').map((line, index) => (
      // Patch lines have no stable identity; index is the only key available.
      <div key={index} className={rawLineClass(line)}>
        {line === '' ? '\u00a0' : line}
      </div>
    ))}
  </pre>
);

const PatchView: React.FC<{ patch: string; renderable: boolean }> = ({ patch, renderable }) => {
  const themeOptions = useDiffsTheme();
  if (!renderable) return <RawPatch patch={patch} />;
  return (
    <ArtifactRenderBoundary fallbackText={patch}>
      <PatchDiff
        patch={patch}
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
  );
};

const COLLAPSED_LINES = 10;

function hunkLineCount(patch: string): number {
  const lines = patch.split('\n');
  const first = lines.findIndex(line => line.startsWith('@@'));
  if (first === -1) return lines.length;
  return lines.slice(first).filter(line => !line.startsWith('@@') && line !== '').length;
}

const DiffStat: React.FC<{ added: number; removed: number }> = ({ added, removed }) => (
  <span className='shrink-0 font-mono text-xs tabular-nums'>
    <span className='text-(--diff-stat-add-fg)'>+{added}</span>{' '}
    <span className='text-(--diff-stat-del-fg)'>−{removed}</span>
  </span>
);

export const DiffNode: React.FC<{ node: FlowComponent; children?: React.ReactNode }> = ({
  node,
}) => {
  const props = node.props as DiffProps | undefined;
  const [expanded, setExpanded] = useState(false);
  const { copied, copy } = useCopyButton();
  const flow = useFlow();
  const { conversationId } = flow;
  // A copy of this card lives inside its own widget-preview thread panel; hide the
  // Maximize there so it can't open a nested preview.
  const insidePreview = useContext(InsideWidgetPreviewContext);
  const stat = useMemo(() => diffStat(props?.patch ?? ''), [props?.patch]);
  const renderable = useMemo(() => isRenderablePatch(props?.patch ?? ''), [props?.patch]);
  const lineCount = useMemo(() => hunkLineCount(props?.patch ?? ''), [props?.patch]);
  const [showAll, setShowAll] = useState(false);

  if (!props?.patch || !props.path) return null;
  const { path, patch } = props;
  const foldable = lineCount > COLLAPSED_LINES;

  const patchView = <PatchView patch={patch} renderable={renderable} />;
  const previewBody = (
    <>
      <div className='flex min-w-0 items-center justify-between gap-2'>
        <span className='truncate font-mono text-sm text-foreground' title={path}>
          {path}
        </span>
        <DiffStat added={stat.added} removed={stat.removed} />
      </div>
      <div
        className={cn(
          'overflow-auto rounded-xl border border-border',
          DIFFS_TYPOGRAPHY,
          SOFT_DIFF_TINTS,
        )}
      >
        <PatchView patch={patch} renderable={renderable} />
      </div>
    </>
  );
  const expand = (): void =>
    expandIntoPanel(
      flow,
      {
        nodeId: node.id,
        kind: 'diff',
        title: path.split('/').pop() || path,
        render: () => previewBody,
      },
      () => setExpanded(true),
    );

  return (
    <CardShell style={node.style}>
      <CardHeader
        className='px-4 py-2.5'
        icon={<GitCompare size={16} aria-label='Diff' />}
        title={
          <span className='font-mono text-xs font-normal' title={path}>
            {path}
          </span>
        }
        meta={<DiffStat added={stat.added} removed={stat.removed} />}
        actions={
          <button
            type='button'
            onClick={() => copy(patch)}
            aria-label={copied ? 'Copied' : 'Copy diff'}
            className={CARD_ICON_BUTTON}
            data-track-category='DIFF_ARTIFACT'
            data-track-name='COPY_DIFF'
          >
            {copied ? (
              <CopyCopied size={16} className='shrink-0' />
            ) : (
              <CopyDefault size={16} className='shrink-0' />
            )}
          </button>
        }
        onExpand={insidePreview ? undefined : expand}
        expandAriaLabel='Expand diff'
        trackCategory='DIFF_ARTIFACT'
        trackName='EXPAND_DIFF'
      />

      <div
        className={cn(
          'border-t border-border',
          DIFFS_TYPOGRAPHY,
          SOFT_DIFF_TINTS,
          foldable && !showAll ? 'max-h-[216px] overflow-hidden' : 'max-h-[560px] overflow-auto',
        )}
      >
        {patchView}
      </div>
      {foldable && (
        <CardFoldToggle
          expanded={showAll}
          onToggle={() => setShowAll(open => !open)}
          collapsedLabel={`Show all ${lineCount} lines`}
          trackCategory='DIFF_ARTIFACT'
        />
      )}

      <WidgetPreview
        open={expanded}
        onOpenChange={setExpanded}
        idPrefix='diff-preview'
        label='Diff'
        title={path}
        description='Proposed change'
        conversationId={conversationId ?? undefined}
        tracking={{ category: 'DIFF_ARTIFACT', closeName: 'CLOSE_DIFF_PREVIEW' }}
      >
        {previewBody}
      </WidgetPreview>
    </CardShell>
  );
};
