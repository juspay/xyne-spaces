jest.mock('ioredis', () => jest.fn());
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), error: jest.fn(), debug: jest.fn(), warn: jest.fn() } }));
jest.mock('@xyne/spec', () => ({ orgMemberNotificationEvent: {} }));
jest.mock('./redisFactory', () => ({ createRedisClient: jest.fn(), getBaseRedisOptions: jest.fn(), connectWithRetryForever: jest.fn() }));
jest.mock('@/framework/unreadableEvent', () => ({ eventForWire: jest.fn(), eventFromWire: jest.fn() }));

import { parseAgentDispatch, redisService } from './redisService';

/** Just enough of Redis for the dispatch record and its claim. */
function fakeRedis() {
  const keys = new Map<string, string>();
  return {
    keys,
    get: async (key: string) => keys.get(key) ?? null,
    set: async (key: string, value: string, ...args: unknown[]) => {
      if (args.includes('NX') && keys.has(key)) return null;
      keys.set(key, value);
      return 'OK';
    },
  };
}

describe('agent dispatch records', () => {
  let redis: ReturnType<typeof fakeRedis>;
  beforeEach(() => {
    redis = fakeRedis();
    (redisService as unknown as { redis: unknown }).redis = redis;
  });

  it("keeps the transcriber's record as the room alone, and the colleague's role in the same key", async () => {
    await redisService.recordAgentDispatch('d-1', 'room-1', 60);
    await redisService.recordAgentDispatch('d-2', 'room-1', 60, 'colleague');
    expect(redis.keys.get('agent-dispatch:d-1')).toBe('room-1');
    expect(parseAgentDispatch(redis.keys.get('agent-dispatch:d-2') ?? null)).toEqual({ role: 'colleague', room: 'room-1' });
    expect([...redis.keys.keys()]).toEqual(['agent-dispatch:d-1', 'agent-dispatch:d-2']);
  });

  it('answers a claim with the role the dispatch was made for', async () => {
    await redisService.recordAgentDispatch('d-1', 'room-1', 60);
    await redisService.recordAgentDispatch('d-2', 'room-1', 60, 'colleague');
    expect(await redisService.claimAgentDispatch('d-1', 'room-1', 'pk', 60)).toEqual({ claim: 'claimed_by_caller', role: 'transcription' });
    expect(await redisService.claimAgentDispatch('d-2', 'room-1', 'pk', 60)).toEqual({ claim: 'claimed_by_caller', role: 'colleague' });
    expect(await redisService.claimAgentDispatch('d-2', 'room-1', 'other', 60)).toEqual({ claim: 'claimed', role: 'colleague' });
    expect(await redisService.claimAgentDispatch('d-2', 'room-2', 'pk', 60)).toEqual({ claim: 'unknown' });
    expect(await redisService.claimAgentDispatch('d-3', 'room-1', 'pk', 60)).toEqual({ claim: 'unknown' });
  });

  it('refuses a record naming an agent it does not know, rather than taking it for the transcriber', async () => {
    for (const record of ['{"role":"recorder","room":"room-1"}', '{"room":"room-1"}', '{not json']) {
      redis.keys.set('agent-dispatch:d-9', record);
      expect(await redisService.claimAgentDispatch('d-9', 'room-1', 'pk', 60)).toEqual({ claim: 'unknown' });
    }
  });
});
