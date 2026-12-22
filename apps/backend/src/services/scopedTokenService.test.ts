jest.mock('@/config/env', () => ({ config: { jwt: { secret: 'test-secret-that-is-long-enough-for-hs256' } } }));

import jwt from 'jsonwebtoken';
import { isAgentSessionFor, signAgentSession, signMeetCallback, verifyMeetCallback } from './scopedTokenService';

const session = signAgentSession({ callId: 'room-1', dispatchId: 'd-1', role: 'transcription' });
const meet = { workspaceId: 'ws-1', xyneTicketId: 'T-1', threadId: 'th-1', meetCode: 'abc-defg-hij' };

it('takes an agent session only for its call and its role', () => {
  expect(isAgentSessionFor(session, 'room-1', ['transcription', 'media'])).toBe(true);
  expect(isAgentSessionFor(session, 'room-2', ['transcription'])).toBe(false);
  expect(isAgentSessionFor(session, 'room-1', ['voice-agent'])).toBe(false);
});

it('refuses a missing, forged, tampered or repeated header', () => {
  const forged = jwt.sign({ callId: 'room-1', role: 'transcription' }, 'another-secret', { issuer: 'xyne-scoped-token', audience: 'xyne-agent-session' });
  for (const token of [undefined, '', forged, `${session}x`, [session]]) {
    expect(isAgentSessionFor(token, 'room-1', ['transcription'])).toBe(false);
  }
});

it('keeps each kind of token to its own purpose', () => {
  expect(verifyMeetCallback(signMeetCallback(meet))).toMatchObject(meet);
  expect(verifyMeetCallback(session)).toBeNull();
  expect(isAgentSessionFor(signMeetCallback(meet), 'room-1', ['transcription'])).toBe(false);
});
