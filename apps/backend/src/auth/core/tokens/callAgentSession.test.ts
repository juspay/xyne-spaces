jest.mock('@/config/env', () => ({ config: { jwt: { secret: 'test-secret-that-is-long-enough-for-hs256' } } }));

import jwt from 'jsonwebtoken';
import { isAgentSessionFor, signAgentSession } from '@/auth/core/tokens/callAgentSession';

const SECRET = 'test-secret-that-is-long-enough-for-hs256';
const claims = { issuer: 'xyne-scoped-token', audience: 'xyne-agent-session' };
const session = signAgentSession({ callId: 'room-1', dispatchId: 'd-1' });

it('takes a session only for its call', () => {
  expect(isAgentSessionFor(session, 'room-1')).toBe(true);
  expect(isAgentSessionFor(session, 'room-2')).toBe(false);
});

it('refuses a missing, forged, tampered, repeated or expired one, and a token made for something else', () => {
  const forged = jwt.sign({ callId: 'room-1' }, 'another-secret', claims);
  const expired = jwt.sign({ callId: 'room-1' }, SECRET, { ...claims, expiresIn: -1 });
  const login = jwt.sign({ callId: 'room-1' }, SECRET);
  for (const token of [undefined, '', forged, `${session}x`, [session], expired, login]) {
    expect(isAgentSessionFor(token, 'room-1')).toBe(false);
  }
});
