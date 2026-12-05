const mockDb = {
  $transaction: jest.fn(async (ops: unknown[]) => ops),
  canvas: { create: jest.fn((args: unknown) => ({ op: 'canvas.create', args })) },
  connectGroup: { create: jest.fn((args: unknown) => ({ op: 'connectGroup.create', args })) },
  canvasParticipant: {
    upsert: jest.fn((args: unknown) => ({ op: 'canvasParticipant.upsert', args })),
    create: jest.fn((args: unknown) => ({ op: 'canvasParticipant.create', args })),
  },
  channel: { findUnique: jest.fn() },
  channelParticipant: { findUnique: jest.fn() },
  canvasFolder: { findUnique: jest.fn() },
  user: { findUnique: jest.fn() },
};

jest.mock('@/database/client', () => ({ db: mockDb }));
jest.mock('@/database/connectGroup', () => ({
  newConnectId: () => 'connect-1',
  ConnectEntityType: { CANVAS: 'CANVAS' },
}));
jest.mock('@/database/repositories', () => ({ repositories: {} }));
jest.mock('@/queues/vespaQueue', () => ({ vespaQueue: { addJob: jest.fn() } }));
jest.mock('@/vespa/src/types', () => ({ fileSchema: 'file', SubApp: { CANVAS: 'canvas' } }));
jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), debug: jest.fn(), warn: jest.fn() },
}));
// @xyne/shared ships ESM that jest's transform ignores — stub what the service uses.
jest.mock('@xyne/shared', () => ({
  resolveCanvasHierarchy: async (input: {
    folderId?: string;
    projectId?: string;
    channelId?: string;
  }) => ({ folderId: input.folderId, projectId: input.projectId, channelId: input.channelId }),
  CanvasRole: { OWNER: 'OWNER', EDITOR: 'EDITOR', VIEWER: 'VIEWER' },
  CanvasVisibility: { PRIVATE: 'PRIVATE', PUBLIC: 'PUBLIC' },
  GuestEntity: {},
  ChannelRole: {},
  ChannelType: {},
  WorkspaceRole: {},
  SDLC_HUB_KNOWLEDGE_FOLDER: 'sdlc',
}));

import { canvasAuthService } from './canvasAuthService';

type Op = { op: string; args: { data: Record<string, unknown> } };
const transactionOps = (): Op[] => mockDb.$transaction.mock.calls[0][0] as Op[];
// The channel row is written after the transaction (the write ACL needs the canvas to exist).
const channelViewerRows = (): Op[] =>
  mockDb.canvasParticipant.create.mock.calls.map(([args]) => ({
    op: 'canvasParticipant.create',
    args: args as Op['args'],
  }));

describe('createCanvasForUser — home channel Viewer', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDb.channel.findUnique.mockResolvedValue({ id: 'ch-1', isArchived: false });
    mockDb.channelParticipant.findUnique.mockResolvedValue({ id: 'cp-1' });
    mockDb.user.findUnique.mockResolvedValue({ workspaceId: 'ws-1' });
  });

  it('adds the home channel as VIEWER after the canvas is created when asked', async () => {
    await canvasAuthService.createCanvasForUser('canvas-1', 'user-1', {
      channelId: 'ch-1',
      grantChannelViewer: true,
    });

    expect(channelViewerRows()).toHaveLength(1);
    expect(channelViewerRows()[0].args.data).toEqual({
      canvasId: 'canvas-1',
      channelId: 'ch-1',
      workspaceId: 'ws-1',
      role: 'VIEWER',
      canvasConnectId: 'connect-1',
    });
    // General access stays Restricted.
    const canvasCreate = transactionOps().find(o => o.op === 'canvas.create');
    expect(canvasCreate?.args.data.visibility).toBe('PRIVATE');
    // Written after the canvas + owner transaction commits.
    expect(mockDb.$transaction.mock.invocationCallOrder[0]).toBeLessThan(
      mockDb.canvasParticipant.create.mock.invocationCallOrder[0],
    );
  });

  it('still creates the canvas when the channel share is rejected', async () => {
    mockDb.canvasParticipant.create.mockImplementationOnce(() => {
      throw new Error('Not authorized to create CanvasParticipant');
    });

    await expect(
      canvasAuthService.createCanvasForUser('canvas-1', 'user-1', {
        channelId: 'ch-1',
        grantChannelViewer: true,
      }),
    ).resolves.toBeUndefined();
    expect(transactionOps().some(o => o.op === 'canvas.create')).toBe(true);
  });

  it('does not share with the channel when the flag is off (call notes, composer, recordings)', async () => {
    await canvasAuthService.createCanvasForUser('canvas-1', 'user-1', { channelId: 'ch-1' });

    expect(channelViewerRows()).toHaveLength(0);
  });

  it('does not add a channel row for a canvas without a channel', async () => {
    await canvasAuthService.createCanvasForUser('canvas-1', 'user-1', { grantChannelViewer: true });

    expect(channelViewerRows()).toHaveLength(0);
  });
});
