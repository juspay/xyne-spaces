/**
 * The conversation-access route authenticates by claw-auth's SIGNED service
 * assertion, never the legacy shared x-s2s-key.
 *
 * The regression this pins: the route sat on the legacy s2sKey gate while its
 * only caller (claw-auth's conversation-access.ts) sends only
 * x-service-assertion — every check 401'd, and fail-closed callers (the v2
 * run-start ownership backstop) refused every interactive run.
 */
import { generateKeyPairSync, randomUUID, sign, type KeyExportOptions, type KeyObject } from 'crypto';

const pem = (k: KeyObject, type: 'pkcs8' | 'spki') => k.export({ type, format: 'pem' } as KeyExportOptions<'pem'>).toString();
const claw = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

const mockConfig = {
  internalS2sKey: 'legacy-shared-key',
  xyneClaw: {
    delegationPrivateKey: '',
    delegationKeyId: 'spaces-1',
    servicePublicKeys: JSON.stringify({ 'claw-1': pem(claw.publicKey, 'spki') }),
    runtimePublicKeys: '',
  },
};
jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() } }));
const seen = new Set<string>();
jest.mock('@/services/redisService', () => ({
  redisService: { set: jest.fn(async (k: string) => (seen.has(k) ? false : (seen.add(k), true))) },
}));
const db = {
  conversation: { findUnique: jest.fn() },
  channelParticipant: { findUnique: jest.fn() },
  channel: { findUnique: jest.fn() },
  user: { findUnique: jest.fn() },
};
jest.mock('@/database/client', () => ({ DatabaseClient: { getInstance: () => db } }));
// The controller module's import graph drags heavy app modules (transform,
// spec contracts, chat/bot controllers) that jest cannot parse and this suite
// never executes — the controller() wrapper only BUNDLES {contract, options,
// fn}, so stub contracts are exact.
jest.mock('@xyne/transform', () => ({ runComposeTemplate: jest.fn(), runExtractors: jest.fn() }));
jest.mock('@xyne/spec', () => ({
  isComposeTemplateName: () => false,
  EXTRACTORS: [],
  api: new Proxy({}, { get: () => new Proxy({}, { get: () => ({}) }) }),
}));
jest.mock('@/apps/controllers/chatController', () => ({ ChatController: class {} }));
jest.mock('@/bots/unified/services/unified-dm-service', () => ({ unifiedDMService: {} }));
jest.mock('@/automations/routes/claw-callback.handler', () => ({ handleClawCallback: jest.fn() }));
jest.mock('@/controllers/autodraftCallback.handler', () => ({ handleAutoDraftCallback: jest.fn() }));
jest.mock('@/controllers/clawCallAiCallback.handler', () => ({ handleClawCallAiCallback: jest.fn() }));
jest.mock('@/controllers/deskReportCallback.handler', () => ({ handleDeskReportCallback: jest.fn() }));
jest.mock('@/controllers/deskThreadCanvasCallback.handler', () => ({ handleDeskThreadCanvasCallback: jest.fn() }));
jest.mock('@/services/reactionService', () => ({ addReactionAsUser: jest.fn() }));
jest.mock('@/utils/canvasContentWriter', () => ({ replaceBlocksDiff: jest.fn() }));
jest.mock('@/services/twinReplyDraftService', () => ({ coerceTwinReplyDraft: jest.fn(), createTwinReplyDraft: jest.fn(), destinationNameLookup: jest.fn() }));
jest.mock('@/workflowsV2/agents/callback', () => ({ handleWorkflowClawCallback: jest.fn() }));
jest.mock('@/utils/ysweetUtils', () => ({ getServerEditor: jest.fn(), YSweetHttpError: class extends Error {} }));
jest.mock('../sdlc.controller', () => ({ s2sKey: jest.fn() }));
// framework/api itself drags the shared→zero ESM chain. Its two pieces used
// here are trivial and mirrored exactly: controller() BUNDLES its arguments
// (framework/api.ts:1178), and ContractError carries a status.
jest.mock('@/framework/api', () => ({
  controller: (contract: unknown, options: unknown, fn: unknown) => ({ kind: 'CONTROLLER', contract, options, fn }),
  ContractError: class ContractError extends Error {
    status: number; body: unknown;
    constructor(status: number, body: unknown) { super('contract'); this.status = status; this.body = body; }
  },
}));

import { clawService } from '../clawService';
import { internalConversationAccess } from '../s2s.controller';

const PATH = '/api/internal/conversation-access';
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function assertion(claims: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const input = `${b64({ alg: 'ES256', typ: 'xyne-service+jwt', kid: 'claw-1' })}.${b64({
    iss: 'xyne-claw-auth', aud: 'xyne-spaces', iat: now, exp: now + 60, jti: randomUUID(), htm: 'POST', htu: PATH, ...claims,
  })}`;
  return `${input}.${sign('sha256', Buffer.from(input), { key: claw.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}
const checkInput = (headers: Record<string, unknown>) =>
  ({ params: {}, query: {}, body: {}, user: undefined, app: undefined, route: { method: 'POST', path: PATH }, headers }) as never;

describe('conversation-access authenticates by signed assertion', () => {
  it('the route is wired to clawService ALONE — the legacy s2sKey gate is gone', () => {
    const checks = (internalConversationAccess as unknown as { options: { checks: Record<string, unknown> } }).options.checks;
    expect(Object.keys(checks)).toEqual(['clawService']);
    expect(checks['clawService']).toBe(clawService);
  });

  it('accepts a valid claw-auth assertion bound to this route', async () => {
    await expect(clawService(checkInput({ 'x-service-assertion': assertion() }))).resolves.toBeUndefined();
  });

  it('rejects a missing assertion', async () => {
    await expect(clawService(checkInput({}))).rejects.toMatchObject({ status: 401 });
  });

  it('rejects a garbage assertion', async () => {
    await expect(clawService(checkInput({ 'x-service-assertion': 'not.a.token' }))).rejects.toMatchObject({ status: 401 });
  });

  it('rejects the legacy shared key alone — a correct x-s2s-key buys nothing', async () => {
    await expect(
      clawService(checkInput({ 'x-s2s-key': 'legacy-shared-key' })),
    ).rejects.toMatchObject({ status: 401 });
  });

  it('rejects an assertion bound to a DIFFERENT route', async () => {
    await expect(
      clawService(checkInput({ 'x-service-assertion': assertion({ htu: '/api/internal/postAsUser' }) })),
    ).rejects.toMatchObject({ status: 401 });
  });
});

describe('the ownership logic behind the gate is unchanged', () => {
  const fn = (internalConversationAccess as unknown as { fn: (i: { body: unknown }) => Promise<unknown> }).fn;
  beforeEach(() => jest.clearAllMocks());

  it('requires conversationId and userId', async () => {
    await expect(fn({ body: {} })).rejects.toMatchObject({ status: 400 });
  });

  it('an unknown conversation is absent, not an error', async () => {
    db.conversation.findUnique.mockResolvedValue(null);
    await expect(fn({ body: { conversationId: 'c1', userId: 'u1' } })).resolves.toEqual({ exists: false, canAccess: false });
  });

  it('a channel participant can access', async () => {
    db.conversation.findUnique.mockResolvedValue({ channelId: 'ch1' });
    db.channelParticipant.findUnique.mockResolvedValue({ id: 'p1' });
    await expect(fn({ body: { conversationId: 'c1', userId: 'u1' } })).resolves.toEqual({ exists: true, canAccess: true });
  });

  it('a non-participant is denied on a private channel', async () => {
    db.conversation.findUnique.mockResolvedValue({ channelId: 'ch1' });
    db.channelParticipant.findUnique.mockResolvedValue(null);
    db.channel.findUnique.mockResolvedValue({ visibility: 'PRIVATE', workspaceId: 'ws1' });
    await expect(fn({ body: { conversationId: 'c1', userId: 'u1' } })).resolves.toEqual({ exists: true, canAccess: false });
  });
});
