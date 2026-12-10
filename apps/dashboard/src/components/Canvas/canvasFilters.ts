import type { Canvas } from './Canvas.types';

/** Any row with a canvas's metadata (a full Canvas, or a lighter picker row). */
type CanvasWithMetadata = { metadata?: Canvas['metadata'] | null | undefined };

const EXCLUDED_CALL_GENERATED_SOURCES = new Set([
  'call_prd',
  'genius_dm_response',
  'genius_canvas_long_response',
  'jira_migration_report',
  'release_notes',
  'commit_analysis',
  'genius_investigation',
  // Retired generators — kept so their existing legacy canvases stay filtered.
  'xyne_auto_rca',
  'workflow_knowledge',
]);

const RECORDING_GENERATED_SOURCES = new Set(['call_notes', 'call_detailed_summary']);

function getCanvasMetadataSource(canvas: CanvasWithMetadata): string | undefined {
  const metadata = canvas.metadata;
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return undefined;
  }

  const source = metadata['source'];
  return typeof source === 'string' ? source : undefined;
}

export function isExcludedCallGeneratedCanvas(canvas: CanvasWithMetadata): boolean {
  const source = getCanvasMetadataSource(canvas);
  return source ? EXCLUDED_CALL_GENERATED_SOURCES.has(source) : false;
}

export function filterExcludedCallGeneratedCanvases(
  canvases: Canvas[],
  excludeCallGeneratedCanvases: boolean,
): Canvas[] {
  if (!excludeCallGeneratedCanvases) {
    return canvases;
  }

  return canvases.filter(canvas => !isExcludedCallGeneratedCanvas(canvas));
}

export function isExcludedRecordingGeneratedCanvas(canvas: CanvasWithMetadata): boolean {
  const source = getCanvasMetadataSource(canvas);
  return source ? RECORDING_GENERATED_SOURCES.has(source) : false;
}

export function getCanvasCallId(canvas: Canvas): string | null {
  const metadata = canvas.metadata;
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return null;
  }

  const callId = metadata['callId'];
  return typeof callId === 'string' && callId ? callId : null;
}

export function isRecordingCanvas(canvas: Canvas): boolean {
  const metadata = canvas.metadata;
  return Boolean(
    metadata &&
    typeof metadata === 'object' &&
    !Array.isArray(metadata) &&
    metadata['isRecording'] === true,
  );
}

export function filterExcludedRecordingGeneratedCanvases(
  canvases: Canvas[],
  excludeRecordingGeneratedCanvases: boolean,
): Canvas[] {
  if (!excludeRecordingGeneratedCanvases) {
    return canvases;
  }

  return canvases.filter(canvas => !isExcludedRecordingGeneratedCanvas(canvas));
}

/**
 * The Filters menu item a channel's Canvas tab needs on to show this canvas; null when the
 * tab shows it by default. The tab hides these kinds unless their filter is on.
 */
export function getCanvasTabHiddenKind(
  canvas: CanvasWithMetadata,
): 'System generated' | 'Recording' | null {
  if (isExcludedRecordingGeneratedCanvas(canvas)) return 'Recording';
  if (isExcludedCallGeneratedCanvas(canvas)) return 'System generated';
  return null;
}

export function isAnyCallGeneratedCanvas(canvas: Canvas): boolean {
  return isExcludedCallGeneratedCanvas(canvas) || isExcludedRecordingGeneratedCanvas(canvas);
}

export function filterStarredCanvases(canvases: Canvas[], showStarredOnly: boolean): Canvas[] {
  if (!showStarredOnly) {
    return canvases;
  }

  return canvases.filter(canvas => canvas.isStarred);
}

export function filterArchivedCanvases(
  canvases: Canvas[],
  options: { includeArchived?: boolean; onlyArchived?: boolean },
): Canvas[] {
  if (options.onlyArchived) {
    return canvases.filter(canvas => canvas.isArchived);
  }

  if (options.includeArchived) {
    return canvases;
  }

  return canvases.filter(canvas => !canvas.isArchived);
}

export function withStarredCanvasState(canvases: Canvas[]): Canvas[] {
  return canvases.map(canvas => ({
    ...canvas,
    isStarred: canvas.userStatuses?.some(status => status.isStarred) ?? canvas.isStarred ?? false,
  }));
}
