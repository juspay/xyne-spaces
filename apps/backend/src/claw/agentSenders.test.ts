const findAppIdOfBotUser = jest.fn();
const isSpacesAppClawAgent = jest.fn();

jest.mock('@xyne/shared', () => ({ UserType: { APP: 'APP', AGENT: 'AGENT', USER: 'USER' } }));
jest.mock('@/bypassAcl/workspace/claw', () => ({
  findAppIdOfBotUser: (...args: unknown[]) => findAppIdOfBotUser(...args),
}));
jest.mock('@/services/clawAgentService', () => ({
  isSpacesAppClawAgent: (...args: unknown[]) => isSpacesAppClawAgent(...args),
}));

import { isClawAgentAppWithin } from './agentSenders';

const app = (id: string) => ({ id, userType: 'APP', workspaceId: 'ws-1' });

describe('isClawAgentAppWithin', () => {
  beforeEach(() => {
    findAppIdOfBotUser.mockReset().mockResolvedValue('app-1');
    isSpacesAppClawAgent.mockReset();
    jest.useRealTimers();
  });

  it('answers from claw-auth when it replies in time', async () => {
    isSpacesAppClawAgent.mockResolvedValue(true);
    await expect(isClawAgentAppWithin(app('bot-fast'), 1_000)).resolves.toBe(true);
  });

  it('gives up after the timeout instead of waiting for a slow claw-auth', async () => {
    isSpacesAppClawAgent.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(true), 5_000))
    );
    const started = Date.now();
    await expect(isClawAgentAppWithin(app('bot-slow'), 50)).resolves.toBe(false);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('skips the lookup for a while after it failed', async () => {
    isSpacesAppClawAgent.mockRejectedValue(new Error('claw-auth unreachable'));
    await expect(isClawAgentAppWithin(app('bot-down'), 1_000)).rejects.toThrow(
      'claw-auth unreachable'
    );
    await expect(isClawAgentAppWithin(app('bot-down'), 1_000)).resolves.toBe(false);
    expect(isSpacesAppClawAgent).toHaveBeenCalledTimes(1);
  });

  it('does not leave a late failure unhandled after timing out', async () => {
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    isSpacesAppClawAgent.mockImplementation(
      () => new Promise((_, reject) => setTimeout(() => reject(new Error('late')), 100)),
    );
    await expect(isClawAgentAppWithin(app('bot-late'), 20)).resolves.toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 200));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('never looks up a sender that is not an app', async () => {
    await expect(
      isClawAgentAppWithin({ id: 'u1', userType: 'USER', workspaceId: 'ws-1' }, 1_000)
    ).resolves.toBe(false);
    expect(findAppIdOfBotUser).not.toHaveBeenCalled();
  });
});
