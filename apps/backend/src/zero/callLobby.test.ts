jest.mock('@xyne/shared', () => ({ InvitationResponse: { ACCEPTED: 'ACCEPTED', REQUESTED: 'REQUESTED' } }));

import { assertLobbyDecision, assertNotRemovedByHost } from './callLobby';

describe('assertLobbyDecision', () => {
  const call = { id: 'c-1', createdByUserId: 'host' };
  const request = { callId: 'c-1', response: 'REQUESTED' };

  it('lets the host decide a request waiting in the call', () => {
    expect(() => assertLobbyDecision(call, request, 'host')).not.toThrow();
  });

  it('refuses anyone else, the person asking included', () => {
    expect(() => assertLobbyDecision(call, request, 'guest')).toThrow('Only the host');
  });

  it('refuses a row of another call, and one that is not a waiting request', () => {
    expect(() => assertLobbyDecision(call, { ...request, callId: 'c-2' }, 'host')).toThrow('not found');
    expect(() => assertLobbyDecision(call, { ...request, response: 'DECLINED' }, 'host')).toThrow('not found');
    expect(() => assertLobbyDecision(call, undefined, 'host')).toThrow('not found');
  });
});

describe('assertNotRemovedByHost', () => {
  const removed = { callId: 'c-1', response: 'DECLINED', metadata: { removedByHost: true } };

  it('keeps a removed person out until the host admits them', () => {
    expect(() => assertNotRemovedByHost(removed)).toThrow('removed you');
    expect(() => assertNotRemovedByHost({ ...removed, response: 'INVITED' })).toThrow('removed you');
    expect(() => assertNotRemovedByHost({ ...removed, response: 'ACCEPTED' })).not.toThrow();
  });

  it('lets in everyone else', () => {
    expect(() => assertNotRemovedByHost(undefined)).not.toThrow();
    expect(() => assertNotRemovedByHost({ ...removed, metadata: null })).not.toThrow();
  });
});
