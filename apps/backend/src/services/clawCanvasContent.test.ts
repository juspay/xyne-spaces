import { UnreadableString } from '@xyne/spec';
import { AppError } from '@/middleware/errorHandler';

const findCanvas = jest.fn();
const findVersion = jest.fn();
const checkCanvasAccess = jest.fn();
const canvasMarkdownForClaw = jest.fn();
const composeCanvasMarkdownEdit = jest.fn();
const ysweetUpdateDoc = jest.fn();
const writeCanvasEdit = jest.fn();

jest.mock('@/database/client', () => ({
  DatabaseClient: { getInstance: () => ({ canvas: { findFirst: findCanvas }, canvasVersion: { findFirst: findVersion } }) },
}));
jest.mock('@/services/canvasAuthService', () => ({ canvasAuthService: { checkCanvasAccess } }));
jest.mock('@/services/canvasService', () => ({ convertBlockNoteToMarkdown: async () => 'plain text', getCanvasUrl: (id: string) => `/${id}` }));
jest.mock('@/services/encryption', () => ({ getEncryptionProvider: () => ({ canvasMarkdownForClaw }) }));
jest.mock('@/services/encryption/unreadableBuilder', () => ({ composeCanvasMarkdownEdit }));
jest.mock('@/bypassAcl/ysweetServices', () => ({ writeCanvasEdit, isCanvasRevConflict: () => false }));
jest.mock('@/bypassAcl/transactions/SdlcHubService', () => ({ writeArtifactContentTx: jest.fn() }));
jest.mock('@/bypassAcl/transactions/SdlcWikiPageStore', () => ({ editTx: jest.fn() }));
jest.mock('@/sdlc/SdlcHubService', () => ({ SdlcHubService: class {} }));
jest.mock('@/sdlc/wiki/SdlcWikiPageStore', () => ({ sdlcWikiPageStore: {} }));
jest.mock('@/queues/vespaQueue', () => ({ vespaQueue: { addJob: async () => undefined } }));
jest.mock('@/vespa/src/types', () => ({ fileSchema: 'file', SubApp: { CANVAS: 'canvas' } }));
jest.mock('@xyne/shared/crypto/canvasBlob', () => ({
  isEncryptedBlob: (v: { _enc?: string } | null) => v?._enc === 'v1',
  stateHash: async () => 'hash',
}));
// The real module loads Zero's client, which jest can't.
jest.mock('@xyne/shared/zero/mutators', () => ({
  canvasContentRev: (c: { rev?: number }) => c.rev ?? 0,
  isCanvasContentKeyed: (c: { content: { _enc?: string } }) => c.content._enc === 'v1',
  isCanvasMigrating: () => false,
  checkCanvasContentWrite: (_c: unknown, next: object, rev: number) => (Array.isArray(next) ? next : { ...next, rev: rev + 1 }),
}));
jest.mock('@xyne/transform', () => ({
  runComposeTemplate: async (_name: string, input: { markdown: string }) => JSON.stringify({ blocks: [{ type: 'paragraph', content: input.markdown }], update: 'AAA=' }),
}));
jest.mock('@xyne/transform/utils/canvas', () => ({ docOf: () => new (jest.requireActual('yjs').Doc)() }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));
jest.mock('@/utils/ysweetUtils', () => ({ ysweetGetAsUpdate: async () => new Uint8Array([0, 0]), ysweetUpdateDoc }));
jest.mock('@/utils/canvasContentWriter', () => ({
  readCanvasContent: async (c: { content: unknown }) => (Array.isArray(c.content) ? { encrypted: false, blocks: c.content } : { encrypted: true, blob: c.content }),
  withCanvasWriteLock: async (_id: string, fn: () => unknown) => fn(),
}));

import { readClawCanvas, writeClawCanvas } from './clawCanvasContent';

const user = { id: 'u1', workspaceId: 'w1' };
const claw = { proxyClient: { role: 'claw' as const, version: 7 } };
const blob = { _enc: 'v1', data: 'sealed', rev: 4 };
const row = (content: unknown) => ({ id: 'c1', workspaceId: 'w1', title: UnreadableString.make('t'), content, metadata: null, isCollaborative: true });
const access = (canView: boolean, canEdit: boolean) => checkCanvasAccess.mockResolvedValue({ hasAccess: canView, canView, canEdit });
const status = (p: Promise<unknown>) => p.then(() => 200, (e: AppError) => `${e.statusCode} ${e.code ?? ''}`.trim());

beforeEach(() => {
  jest.clearAllMocks();
  findCanvas.mockResolvedValue(row(blob));
  access(true, true);
  canvasMarkdownForClaw.mockResolvedValue('ENC:v1|tk-7|x');
  composeCanvasMarkdownEdit.mockResolvedValue({ content: { _enc: 'v1', data: 'new' }, update: new Uint8Array([0, 0]) });
});

describe('readClawCanvas', () => {
  it("looks only in the caller's workspace and answers the text sealed to the caller's Claw key", async () => {
    expect((await readClawCanvas(user, 'c1', {}, claw)).markdown).toBe('ENC:v1|tk-7|x');
    expect(findCanvas.mock.calls[0][0].where.workspaceId).toBe('w1');
    expect(checkCanvasAccess).toHaveBeenCalledWith('c1', 'u1');
    expect(canvasMarkdownForClaw).toHaveBeenCalledWith({ workspaceId: 'w1', canvasId: 'c1', content: blob, proxyClient: claw.proxyClient });
  });

  it('refuses a caller with no access, no login, or no Claw key', async () => {
    expect(await status(readClawCanvas(undefined, 'c1', {}, claw))).toBe('401');
    expect(await status(readClawCanvas(user, 'c1', {}, {}))).toBe('403');
    access(false, false);
    expect(await status(readClawCanvas(user, 'c1', {}, claw))).toBe('403');
    expect(canvasMarkdownForClaw).not.toHaveBeenCalled();
  });

  it('reads a version of this canvas only', async () => {
    findVersion.mockResolvedValue(null);
    expect(await status(readClawCanvas(user, 'c1', { versionId: 'v9' }, claw))).toBe('404');
    expect(findVersion.mock.calls[0][0].where).toEqual({ id: 'v9', canvasId: 'c1' });
  });
});

describe('writeClawCanvas', () => {
  const markdown = UnreadableString.make('sealed');

  it('merges sealed text into a keyed canvas and stores it at the next rev', async () => {
    await writeClawCanvas(user, 'c1', { markdown });
    expect(composeCanvasMarkdownEdit.mock.calls[0][0].markdown).toBe(markdown);
    expect(ysweetUpdateDoc).toHaveBeenCalledTimes(1);
    expect(writeCanvasEdit.mock.calls[0].slice(0, 3)).toEqual(['c1', expect.objectContaining({ _enc: 'v1', data: 'new', rev: 5 }), 4]);
  });

  it('writes nothing when it refuses', async () => {
    expect(await status(writeClawCanvas(user, 'c1', { plainMarkdown: 'x' }))).toBe('400 CANVAS_CONTENT_MUST_BE_ENCRYPTED');
    expect(await status(writeClawCanvas(user, 'c1', { markdown, baseRev: 3 }))).toBe('409 CANVAS_REV_CONFLICT');
    findCanvas.mockResolvedValue(row([]));
    expect(await status(writeClawCanvas(user, 'c1', { markdown }))).toBe('409 CANVAS_NOT_KEYED');
    access(true, false);
    expect(await status(writeClawCanvas(user, 'c1', { markdown }))).toBe('403');
    expect(ysweetUpdateDoc).not.toHaveBeenCalled();
    expect(writeCanvasEdit).not.toHaveBeenCalled();
  });

  it('writes plain text to a canvas with no key', async () => {
    findCanvas.mockResolvedValue(row([]));
    await writeClawCanvas(user, 'c1', { plainMarkdown: '# Title' });
    expect(writeCanvasEdit.mock.calls[0][1][0].type).toBe('paragraph');
  });
});
