import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import { runComposeTemplate } from '../dist/index.js';

const pair = { apiKey: 'key', apiSecret: 'secret', now: 1000 };
/** What the signed token holds, after checking its signature, issuer and start. */
const claims = async (operation, body) => {
  const { token, ...rest } = JSON.parse(await runComposeTemplate('livekitToken', { ...pair, operation, ...(body !== undefined && { body }) }));
  const [header, payload, signature] = token.split('.');
  assert.equal(signature, createHmac('sha256', 'secret').update(`${header}.${payload}`).digest('base64url'));
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), { alg: 'HS256', typ: 'JWT' });
  const { iss, nbf, exp, ...signed } = JSON.parse(Buffer.from(payload, 'base64url'));
  assert.deepEqual([iss, nbf], ['key', 1000]);
  return { claims: signed, ttlSecs: exp - nbf, ...rest };
};
const api = (service, method) => ({ type: 'api', service, method });
const join = { type: 'join-token', room: 'r', identity: 'u', name: 'Zoë', ttlSecs: 600, canPublishSources: ['microphone'] };

describe('livekitToken', () => {
  it('allows a join token one room and never more', async () => {
    assert.deepEqual(await claims(join), {
      claims: { sub: 'u', name: 'Zoë', video: { roomJoin: true, room: 'r', canPublish: true, canSubscribe: true, canPublishData: true, canPublishSources: ['microphone'] } },
      ttlSecs: 600,
    });
    assert.equal((await claims({ ...join, canPublishSources: [] })).claims.video.canPublish, false);
    const { canPublishSources: _, ...all } = join;
    assert.deepEqual((await claims(all)).claims.video, { roomJoin: true, room: 'r', canPublish: true, canSubscribe: true, canPublishData: true });
  });

  it('refuses a join token that is out of range or asks for a permission', async () => {
    for (const bad of [{ room: '' }, { identity: '' }, { ttlSecs: 0 }, { ttlSecs: 1.5 }, { ttlSecs: 86400 }, { canPublishSources: ['all'] }, { roomAdmin: true }, { video: { roomAdmin: true } }]) {
      await assert.rejects(claims({ ...join, ...bad }), undefined, JSON.stringify(bad));
    }
  });

  it('lets an agent token only register an agent', async () => {
    assert.deepEqual(await claims({ type: 'agent-token' }), { claims: { video: { agent: true } }, ttlSecs: 300 });
  });

  it("gives an API call only its method's permission, for the room its body names", async () => {
    for (const method of ['CreateRoom', 'DeleteRoom']) assert.deepEqual((await claims(api('RoomService', method))).claims, { video: { roomCreate: true } });
    assert.deepEqual((await claims(api('RoomService', 'ListRooms'))).claims, { video: { roomList: true } });
    const roomMethods = [
      ...['ListParticipants', 'RemoveParticipant', 'MutePublishedTrack', 'UpdateParticipant', 'UpdateRoomMetadata'].map(m => ['RoomService', m]),
      ...['CreateDispatch', 'DeleteDispatch', 'ListDispatch'].map(m => ['AgentDispatchService', m]),
    ];
    for (const [service, method] of roomMethods) {
      assert.deepEqual(await claims(api(service, method), '{"room":"r"}'), {
        claims: { video: { roomAdmin: true, room: 'r' } }, ttlSecs: 60, path: `/twirp/livekit.${service}/${method}`,
      });
    }
  });

  it('refuses any other method, a room method without a room, and an unknown operation', async () => {
    for (const [service, method] of [['Egress', 'StartRoomCompositeEgress'], ['RoomService', '../ListRooms'], ['AgentDispatchService', 'ListRooms']]) {
      await assert.rejects(claims(api(service, method), '{"room":"r"}'), /Not a LiveKit method/);
    }
    for (const body of [undefined, '{}', '{"room":""}', '{"room":1}', 'null']) await assert.rejects(claims(api('RoomService', 'RemoveParticipant'), body), /names no room/);
    // The message never quotes the body.
    await assert.rejects(claims(api('RoomService', 'RemoveParticipant'), 'secret text'), e => /not JSON/.test(e.message) && !e.message.includes('secret'));
    await assert.rejects(claims({ type: 'verify-webhook', token: 't' }));
  });

  it('lets the server send a data message to the voice agents it names only', async () => {
    const send = api('RoomService', 'SendData');
    const to = (destinations, extra = {}) => JSON.stringify({ room: 'r', data: 'e30=', kind: 'RELIABLE', ...(destinations && { destinationIdentities: destinations }), ...extra });
    assert.deepEqual(await claims(send, to(['agent-voice-xyne-colleague-AJ_1'])), {
      claims: { video: { roomAdmin: true, room: 'r' } }, ttlSecs: 60, path: '/twirp/livekit.RoomService/SendData',
    });
    // The whole room, a person, a bare prefix, or destinations named another way.
    for (const body of [to(undefined), to([]), to(['u1']), to(['agent-voice-x', 'u1']), to(['agent-voice-']), to([1]),
      to(['agent-voice-x'], { destinationSids: ['PA_1'] }), to(['agent-voice-x'], { destination_identities: ['u1'] }), to(['agent-voice-x'], { destination_sids: ['PA_1'] })]) {
      await assert.rejects(claims(send, body), /voice agents/, body);
    }
    await assert.rejects(claims(send, JSON.stringify({ destinationIdentities: ['agent-voice-x'] })), /names no room/);
  });

  it('never signs with an empty secret', async () => {
    await assert.rejects(runComposeTemplate('livekitToken', { ...pair, apiSecret: '', operation: { type: 'agent-token' } }));
  });
});

const b64 = value => Buffer.from(value).toString('base64url');
const signed = (claims, secret = 'secret') => {
  const input = `${b64('{"alg":"HS256"}')}.${b64(JSON.stringify(claims))}`;
  return `${input}.${createHmac('sha256', secret).update(input).digest('base64url')}`;
};
const check = async token => JSON.parse(await runComposeTemplate('livekitWebhook', { token, ...pair })).signedBodySha256;
const good = { iss: 'key', nbf: 1000, exp: 1300, sha256: 'h' };

it('livekitWebhook answers the hash in a token LiveKit signed, within the clock difference allowed', async () => {
  for (const claims of [good, { ...good, nbf: 1010 }, { ...good, nbf: undefined, exp: 991 }]) assert.equal(await check(signed(claims)), 'h', JSON.stringify(claims));
});

it('livekitWebhook answers null for any other token', async () => {
  for (const bad of [{ nbf: 1011 }, { nbf: 'x' }, { exp: 990 }, { exp: undefined }, { iss: 'other' }, { iss: undefined }, { sha256: '' }, { sha256: undefined }]) {
    assert.equal(await check(signed({ ...good, ...bad })), null, JSON.stringify(bad));
  }
  const [header, , signature] = signed(good).split('.');
  for (const forged of [signed(good, 'another'), `${header}.${b64(JSON.stringify({ ...good, sha256: 'x' }))}.${signature}`, `${signed(good)}x`, signed(good).slice(0, -1), 'not a token', 'a.b', '']) {
    assert.equal(await check(forged), null, forged);
  }
});
