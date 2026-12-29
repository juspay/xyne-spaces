import * as Y from 'yjs';

const mockRedis = new Map<string, string>();
let mockDoc: Uint8Array;
let mockCanEdit = true;
const mockWrite = jest.fn();

jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/framework/api', () => ({ ContractError: class ContractError extends Error {} }));
jest.mock('@/database/client', () => ({ db: { canvas: { findUnique: async () => ({ createdBy: 'u-1' }) } } }));
jest.mock('@/services/canvasAuthService', () => ({ canvasAuthService: { checkCanvasAccess: async () => ({ canEdit: mockCanEdit }) } }));
jest.mock('@/services/canvasService', () => ({ convertMarkdownToBlockNote: async (markdown: string) => [{ markdown }] }));
jest.mock('@/services/deskThreadCanvasService', () => ({ paragraphBlocks: (text: string) => [{ text }] }));
jest.mock('@/services/redisService', () => ({
  redisService: {
    set: async (key: string, value: string) => void mockRedis.set(key, value),
    get: async (key: string) => mockRedis.get(key) ?? null,
    getClient: () => ({
      eval: async (_lua: string, _n: number, key: string, value: string) => (mockRedis.get(key) === value && mockRedis.delete(key) ? 1 : 0),
    }),
  },
}));
jest.mock('@/utils/canvasContentWriter', () => ({
  withCanvasWriteLock: (_id: string, fn: () => unknown) => fn(),
  writeCanvasContent: (...args: unknown[]) => mockWrite(...args),
}));
jest.mock('@/utils/ysweetUtils', () => ({ YSWEET_XML_FRAGMENT: 'document-store', ysweetGetAsUpdate: async () => mockDoc }));

import { registerDeskCanvasRun } from '@/services/deskCanvasRunStore';
import { handleDeskThreadCanvasCallback } from './deskThreadCanvasCallback.handler';

/** The live doc with one more paragraph holding `text`. */
function withParagraph(state: Uint8Array | null, text: string): Uint8Array {
  const doc = new Y.Doc();
  if (state) Y.applyUpdate(doc, state);
  const paragraph = new Y.XmlElement('paragraph');
  if (text) paragraph.insert(0, [new Y.XmlText(text)]);
  const block = new Y.XmlElement('blockContainer');
  block.insert(0, [paragraph]);
  const root = doc.getXmlFragment('document-store');
  root.insert(root.length, [block]);
  return Y.encodeStateAsUpdate(doc);
}

const result = { status: 'completed', result: '# Done' };
let runId: string;

beforeEach(async () => {
  mockRedis.clear();
  mockWrite.mockReset().mockResolvedValue({});
  mockCanEdit = true;
  mockDoc = withParagraph(null, 'Generating');
  runId = await registerDeskCanvasRun('cv-1', mockDoc);
});

const dropped = { success: true, persisted: false };

it('writes the result of a dispatched run once', async () => {
  expect(await handleDeskThreadCanvasCallback({ canvasId: 'cv-1', runId }, result)).toEqual({ success: true, persisted: true });
  expect(mockWrite).toHaveBeenCalledWith('cv-1', [{ markdown: '# Done' }], { locked: true });
  expect(await handleDeskThreadCanvasCallback({ canvasId: 'cv-1', runId }, result)).toEqual(dropped);
  expect(mockWrite).toHaveBeenCalledTimes(1);
});

it('drops a result with no run, for another canvas, or when its person can no longer edit', async () => {
  expect(await handleDeskThreadCanvasCallback({ canvasId: 'cv-1' }, result)).toEqual(dropped);
  expect(await handleDeskThreadCanvasCallback({ canvasId: 'cv-2', runId }, result)).toEqual(dropped);
  mockCanEdit = false;
  expect(await handleDeskThreadCanvasCallback({ canvasId: 'cv-1', runId }, result)).toEqual(dropped);
  expect(mockWrite).not.toHaveBeenCalled();
});

it('fills a canvas someone only opened, and leaves one they typed in', async () => {
  const opened = withParagraph(mockDoc, '');
  mockDoc = withParagraph(opened, 'my notes');
  expect(await handleDeskThreadCanvasCallback({ canvasId: 'cv-1', runId }, result)).toEqual(dropped);
  mockDoc = opened;
  expect(await handleDeskThreadCanvasCallback({ canvasId: 'cv-1', runId }, result)).toEqual({ success: true, persisted: true });
});

it('writes why a run failed, and takes the result again after a failed write', async () => {
  mockWrite.mockResolvedValueOnce(null);
  await expect(handleDeskThreadCanvasCallback({ canvasId: 'cv-1', runId }, { status: 'failed' })).rejects.toThrow();
  await handleDeskThreadCanvasCallback({ canvasId: 'cv-1', runId }, { status: 'failed' });
  expect(mockWrite).toHaveBeenLastCalledWith('cv-1', [{ text: expect.stringContaining('Agent run failed') }], { locked: true });
});
