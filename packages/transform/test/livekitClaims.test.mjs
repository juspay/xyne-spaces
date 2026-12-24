import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runComposeTemplate } from '../dist/index.js';

const claims = async (operation, body) => JSON.parse(await runComposeTemplate('livekitClaims', { operation, ...(body !== undefined && { body }) }));
const api = (service, method) => ({ type: 'api', service, method });
const join = { type: 'join-token', room: 'r', identity: 'u', name: 'N', ttlSecs: 600, canPublishSources: ['microphone'] };

describe('livekitClaims', () => {
  it('allows a join token one room and never more', async () => {
    assert.deepEqual(await claims(join), {
      claims: { sub: 'u', name: 'N', video: { roomJoin: true, room: 'r', canPublish: true, canSubscribe: true, canPublishData: true, canPublishSources: ['microphone'] } },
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
    for (const [service, method] of [['RoomService', 'SendData'], ['Egress', 'StartRoomCompositeEgress'], ['RoomService', '../ListRooms'], ['AgentDispatchService', 'ListRooms']]) {
      await assert.rejects(claims(api(service, method), '{"room":"r"}'), /Not a LiveKit method/);
    }
    for (const body of [undefined, '{}', '{"room":""}', '{"room":1}', 'null']) await assert.rejects(claims(api('RoomService', 'RemoveParticipant'), body), /names no room/);
    // The message never quotes the body.
    await assert.rejects(claims(api('RoomService', 'RemoveParticipant'), 'secret text'), e => /not JSON/.test(e.message) && !e.message.includes('secret'));
    await assert.rejects(claims({ type: 'verify-webhook', token: 't' }));
  });
});
