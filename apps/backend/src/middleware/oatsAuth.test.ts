import type { IncomingMessage } from 'http';
import type { Request, Response } from 'express';
import jwt from 'jsonwebtoken';

const session = { user: undefined as { id: string } | undefined };
const authenticateWithBearer = jest.fn(
  async (req: { user?: unknown }, res: { status(code: number): { json(body: object): void } }, next: () => void) => {
    if (!session.user) return res.status(401).json({});
    req.user = session.user;
    next();
  },
);
const markAnswerTransformed = jest.fn();
jest.mock('./auth', () => ({
  authMiddleware: { authenticateWithBearer: (...given: Parameters<typeof authenticateWithBearer>) => authenticateWithBearer(...given) },
}));
jest.mock('./decryptionMiddleware', () => ({ markAnswerTransformed: (req: unknown) => markAnswerTransformed(req) }));

const flag = { on: true };
jest.mock('@/services/speechFlags', () => ({ isOatsAppEnabled: async () => flag.on }));

jest.mock('@/services/jwtService', () => ({ jwtService: { verifyToken: (given: string) => jwt.verify(given, 'any') } }));

import { authenticateOatsAppUpgrade, requireOatsAppEnabled, requireOatsAppToken } from './oatsAuth';

const token = jwt.sign({ sub: 'user-1' }, 'any', { issuer: 'xyne', audience: 'xyne-user' });
const upgrade = (headers: Record<string, string>) =>
  authenticateOatsAppUpgrade({ headers, url: '/api/oats/x', socket: {} } as unknown as IncomingMessage);

beforeEach(() => {
  session.user = { id: 'user-1' };
  jest.clearAllMocks();
});

describe('before a body is read', () => {
  const ask = (authorization?: string) => {
    const next = jest.fn();
    const status = jest.fn(() => ({ json: jest.fn() }));
    requireOatsAppToken({ headers: { authorization } } as unknown as Request, { status } as unknown as Response, next);
    return next.mock.calls.length ? 'read' : status.mock.calls[0];
  };

  it('only a token this server signed gets that far', () => {
    const forged = jwt.sign({ sub: 'user-1' }, 'other', { issuer: 'xyne', audience: 'xyne-user' });
    const expired = jwt.sign({ sub: 'user-1' }, 'any', { issuer: 'xyne', audience: 'xyne-user', expiresIn: -1 });
    expect(ask(`Bearer ${token}`)).toBe('read');
    for (const given of [undefined, 'Bearer x', `Bearer ${forged}`, `Bearer ${expired}`]) expect(ask(given)).toEqual([401]);
  });
});

describe('the Xyne Oats login', () => {
  it('takes a session as a Bearer, and sends its answers as they are', async () => {
    expect(await upgrade({ authorization: `Bearer ${token}` })).toEqual({ id: 'user-1' });
    expect(markAnswerTransformed).toHaveBeenCalledTimes(1);
  });

  it('never takes a cookie, alone or beside another kind of Bearer', async () => {
    const cookie = `xyne_ws_1_token=${token}`;
    expect(await upgrade({ cookie })).toBeNull();
    expect(await upgrade({ cookie, authorization: 'Bearer xoxb-bot-token' })).toBeNull();
    expect(authenticateWithBearer).not.toHaveBeenCalled();
  });

  it('refuses what the session login refuses', async () => {
    session.user = undefined;
    expect(await upgrade({ authorization: `Bearer ${token}` })).toBeNull();
    expect(markAnswerTransformed).not.toHaveBeenCalled();
  });
});

describe('the Xyne Oats flag', () => {
  const ask = async (path: string) => {
    const answer = { status: 200 };
    const res = { status: (code: number) => ({ json: () => (answer.status = code) }) };
    const next = jest.fn();
    await requireOatsAppEnabled({ path, user: { id: 'user-1' } } as never, res as never, next);
    return next.mock.calls.length > 0 ? 'let on' : answer.status;
  };

  it('lets on only who has it, and everyone sign out', async () => {
    expect(await ask('/api/oats/v1/audio/transcriptions')).toBe('let on');
    flag.on = false;
    expect(await ask('/api/oats/v1/audio/transcriptions')).toBe(403);
    expect(await ask('/api/oats/api/auth/app/revoke')).toBe('let on');
    flag.on = true;
  });
});
