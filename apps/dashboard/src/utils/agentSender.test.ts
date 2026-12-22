import { describe, expect, it } from 'vitest';
import { UserType } from '@xyne/shared';
import { isAgentSender } from './agentSender';

describe('isAgentSender', () => {
  it('counts agents and the apps agents post as', () => {
    expect(isAgentSender(UserType.AGENT)).toBe(true);
    expect(isAgentSender(UserType.APP)).toBe(true);
  });

  it('leaves people, bots and unknown senders out', () => {
    expect(isAgentSender(UserType.BOT)).toBe(false);
    expect(isAgentSender(undefined)).toBe(false);
    expect(isAgentSender(null)).toBe(false);
  });
});
