/**
 * Call notes kept in memory never outlive access to them: when Zero has its answer and the viewer
 * can no longer see the canvas, what was loaded before is dropped and not shown, and nothing is
 * fetched. Over a faked Zero answer and canvas server.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { renderHook } from '@testing-library/react-native';

let mockCanvasRow: unknown;
let mockDetails: { type: string };
const mockFetch = jest.fn<(canvasId: string) => Promise<Uint8Array | null>>();

// Its React Native build needs a native module; these paths decode nothing.
jest.mock('yjs', () => ({}));
jest.mock('@/src/hooks/useQuery', () => ({
  useQuery: () => [mockCanvasRow, mockDetails],
}));
jest.mock('@/src/zero/queries', () => ({
  queries: { getCanvas: (args: unknown) => args },
}));
jest.mock('@/src/features/call-detail/services/call-detail-service', () => ({
  callDetailService: {
    get fetchCanvasYjsUpdate() {
      return mockFetch;
    },
  },
}));

import { useCanvasDocument } from '@/src/features/call-detail/hooks/use-canvas-document';
import {
  canvasDocumentCache,
  clearCallDetailCaches,
} from '@/src/features/call-detail/utils/call-detail-caches';

const NOTES = [{ type: 'paragraph', text: 'Decided to ship Friday' }] as never;

beforeEach(() => {
  clearCallDetailCaches();
  mockFetch.mockReset();
  mockFetch.mockResolvedValue(null);
});

describe('call notes after access is lost', () => {
  it('shows the notes kept in memory while the canvas is visible', () => {
    canvasDocumentCache.set('canvas-1:0', NOTES);
    mockCanvasRow = { id: 'canvas-1', isCollaborative: true, title: 'Notes' };
    mockDetails = { type: 'complete' };

    const { result } = renderHook(() => useCanvasDocument('canvas-1', 0));

    expect(result.current.status).toBe('ready');
    expect(result.current.blocks).toBe(NOTES);
  });

  it('refuses them, drops every copy, and fetches nothing once Zero says it is gone', () => {
    canvasDocumentCache.set('canvas-1:0', NOTES);
    canvasDocumentCache.set('canvas-1:2', NOTES);
    canvasDocumentCache.set('canvas-9:0', NOTES);
    mockCanvasRow = undefined;
    mockDetails = { type: 'complete' };

    const { result } = renderHook(() => useCanvasDocument('canvas-1', 0));

    expect(result.current.status).toBe('denied');
    expect(result.current.blocks).toEqual([]);
    expect(result.current.isDenied).toBe(true);
    expect(canvasDocumentCache.has('canvas-1:0')).toBe(false);
    expect(canvasDocumentCache.has('canvas-1:2')).toBe(false);
    expect(canvasDocumentCache.has('canvas-9:0')).toBe(true);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('waits for Zero before calling it refused', () => {
    mockCanvasRow = undefined;
    mockDetails = { type: 'unknown' };

    const { result } = renderHook(() => useCanvasDocument('canvas-1', 0));

    expect(result.current.status).toBe('loading');
  });
});
