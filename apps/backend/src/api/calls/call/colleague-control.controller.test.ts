import { ParticipantInfo_Kind } from '@livekit/protocol';
import { sendColleagueControl } from './colleague-control.controller';

// Only the controller's function and its refusals: the real framework pulls in Zero's ESM client.
jest.mock('@/framework/api', () => {
  class ContractError extends Error {
    constructor(
      readonly status: number,
      readonly body: unknown,
    ) {
      super(String(status));
    }
  }
  return { ContractError, controller: (_contract: unknown, _options: unknown, fn: unknown) => ({ fn }) };
});
jest.mock('@xyne/spec', () => ({ api: { calls: { call: { colleagueControl: {} } } } }));
// The shared package's index loads Zero's schema; only the agent identity rule is needed.
jest.mock('@xyne/shared', () => jest.requireActual('@xyne/shared/ai/agentIdentity'));
jest.mock('@/services/liveKitService', () => ({
  livekitService: { listParticipantsOrThrow: jest.fn(), sendDataTo: jest.fn() },
  isLiveKitNotFoundError: (error: { code?: string }) => error?.code === 'not_found',
}));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { livekitService } = require('@/services/liveKitService') as {
  livekitService: { listParticipantsOrThrow: jest.Mock; sendDataTo: jest.Mock };
};

const AGENT = 'agent-voice-colleague-AJ_1';
const room: Record<string, { identity: string; name: string; kind: ParticipantInfo_Kind }> = {
  u1: { identity: 'u1', name: 'Asha', kind: ParticipantInfo_Kind.STANDARD },
  u2: { identity: 'u2', name: 'Ravi', kind: ParticipantInfo_Kind.STANDARD },
  [AGENT]: { identity: AGENT, name: 'Xyne Colleague', kind: ParticipantInfo_Kind.AGENT },
};

type Body = { agent: string; command: 'talk' | 'stop' | 'ask' | 'approve'; newControllerId?: string };
const run = (body: Body, userId = 'u1') =>
  (sendColleagueControl as unknown as { fn: (input: unknown) => Promise<unknown> }).fn({
    params: { callId: 'call-1' },
    body,
    user: { id: userId },
  });

const refusal = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(Error);
  return (error as { status: number }).status;
};

beforeEach(() => {
  jest.clearAllMocks();
  livekitService.listParticipantsOrThrow.mockResolvedValue(Object.values(room));
  livekitService.sendDataTo.mockResolvedValue(undefined);
});

describe('POST /calls/:callId/colleague-control', () => {
  it('sends talk to the agent alone, from the caller as LiveKit has them (identity only)', async () => {
    await expect(run({ agent: AGENT, command: 'talk' })).resolves.toEqual({ success: true });
    expect(livekitService.sendDataTo).toHaveBeenCalledWith('call-1', [AGENT], {
      type: 'ai_voice_toggle',
      enabled: true,
      agent: AGENT,
      from: { id: 'u1' },
    });
  });

  it('asks for control as the signed-in caller', async () => {
    await run({ agent: AGENT, command: 'ask' }, 'u2');
    expect(livekitService.sendDataTo.mock.calls[0][2]).toEqual({
      type: 'ai_control_request',
      requester_id: 'u2',
      agent: AGENT,
      from: { id: 'u2' },
    });
  });

  it('hands control to someone in the call', async () => {
    await run({ agent: AGENT, command: 'approve', newControllerId: 'u2' });
    expect(livekitService.sendDataTo.mock.calls[0][2]).toMatchObject({
      type: 'ai_control_transfer',
      new_controller_id: 'u2',
      from: { id: 'u1' },
    });
  });

  it('refuses whoever is not in the call, a non-agent, an absent agent or an absent new controller', async () => {
    expect(await refusal(run({ agent: AGENT, command: 'talk' }, 'stranger'))).toBe(403);
    expect(await refusal(run({ agent: 'u2', command: 'talk' }))).toBe(400);
    expect(await refusal(run({ agent: 'agent-voice-colleague-gone', command: 'talk' }))).toBe(404);
    expect(await refusal(run({ agent: AGENT, command: 'approve' }))).toBe(400);
    expect(await refusal(run({ agent: AGENT, command: 'approve', newControllerId: 'stranger' }))).toBe(409);
    expect(livekitService.sendDataTo).not.toHaveBeenCalled();
  });

  it('looks at the room once, even to approve', async () => {
    await run({ agent: AGENT, command: 'approve', newControllerId: 'u2' });
    expect(livekitService.listParticipantsOrThrow).toHaveBeenCalledTimes(1);
  });

  it('refuses a room that is gone as one the caller is not in, and fails on anything else', async () => {
    livekitService.listParticipantsOrThrow.mockRejectedValueOnce({ code: 'not_found' });
    expect(await refusal(run({ agent: AGENT, command: 'talk' }))).toBe(403);
    livekitService.listParticipantsOrThrow.mockRejectedValueOnce(new Error('gateway down'));
    expect(await refusal(run({ agent: AGENT, command: 'talk' }))).toBe(502);
  });
});
