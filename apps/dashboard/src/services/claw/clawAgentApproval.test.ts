// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Zero } from '@rocicorp/zero';

const { messageRunSignature, clawRequest } = vi.hoisted(() => ({
  messageRunSignature: vi.fn((..._args: unknown[]) => Promise.resolve('signature')),
  clawRequest: vi.fn((..._args: unknown[]) => Promise.resolve({})),
}));
vi.mock('./clawDevice', () => ({ isDesktopApp: () => false }));
vi.mock('../../../../../packages/xyne-claw-shared/browser/device', async importOriginal => ({
  ...(await importOriginal<object>()),
  currentDevice: vi.fn(),
  messageRunSignature,
}));
vi.mock('./clawRequest', () => ({
  clawRequest,
  ClawApiError: class extends Error {},
}));
vi.mock('../../zero/queries', () => ({ queries: { messagesByIds: (args: unknown) => args } }));
vi.mock('../../utils/logger', () => ({ logger: {}, Event: {} }));

import { afterApproval } from '../../components/ClawDeviceApproval/ClawDeviceApproval.utils';
import { commandIn, NotStarted, startAfterApproval } from './clawAgentApproval';
import { ClawApiError } from './clawRequest';

const AT = '<span data-mention="" data-user-id="bot">@Agent</span>';
const GROUP = '<span data-mention="" data-mention-type="group">@team</span>';

describe('commandIn', () => {
  it('reads the command beside the mentions', () => {
    for (const html of [
      `<p>${AT} /clear</p>`,
      `<p>${AT}&nbsp;/clear</p>`,
      `<p>${AT}</p><p>/clear</p>`,
      `<p>${AT} ${GROUP} /clear</p>`,
      `<p>/clear ${AT}</p><p></p>`,
    ]) {
      expect(commandIn(html), html).toBe('/clear');
    }
    expect(commandIn(`<p>${AT}<br>/design a<br>page</p>`)).toBe('/design');
  });

  it('reads none in a message that only writes about one', () => {
    for (const html of [
      `<p>${AT} <code>/goal</code> isn't working, why?</p>`,
      `<blockquote><p>/review took an hour</p></blockquote><p>${AT} why?</p>`,
      `<pre><code>/design foo</code></pre><p>${AT} why?</p>`,
      `<p>${AT} please /clear</p>`,
    ]) {
      expect(commandIn(html), html).toBeUndefined();
    }
  });
});

describe('startAfterApproval', () => {
  const request = {
    retryToken: 'token',
    userId: 'me',
    conversationId: 'conv',
    messageId: 'msg',
    agent: 'app',
    passkey: true,
  };
  const zeroWith = (message?: object): Zero =>
    ({ run: () => Promise.resolve(message ? [message] : []) }) as unknown as Zero;
  const mine = { conversationId: 'conv', senderId: 'me', content: `<p>${AT} /clear</p>` };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("signs the message's command", async () => {
    await startAfterApproval(zeroWith(mine), request);
    expect(messageRunSignature).toHaveBeenCalledWith('conv', 'msg', 'app', '/clear');
    expect(clawRequest).toHaveBeenCalledTimes(1);
  });

  it('says in words why claw-auth did not start it, and passes other failures on', async () => {
    clawRequest.mockRejectedValueOnce(
      new (ClawApiError as unknown as new (m: string) => Error)('command-used'),
    );
    await expect(startAfterApproval(zeroWith(mine), request)).rejects.toEqual(
      new NotStarted('This command was already used. Send it again.'),
    );
    clawRequest.mockRejectedValueOnce(new Error('offline'));
    await expect(startAfterApproval(zeroWith(mine), request)).rejects.toThrow('offline');
  });

  it('offers the button again only where pressing it again can work', async () => {
    const refusals = { 'queue-full': true, 'command-failed': true, 'not-found': false };
    for (const [reason, canRetry] of Object.entries(refusals)) {
      clawRequest.mockRejectedValueOnce(
        new (ClawApiError as unknown as new (m: string) => Error)(reason),
      );
      const err: unknown = await startAfterApproval(zeroWith(mine), request).catch(
        (e: unknown) => e,
      );
      expect(afterApproval(err).canRetry, reason).toBe(canRetry);
    }
    expect(afterApproval(new Error('offline')).canRetry).toBe(true);
  });

  it("signs nothing but the person's own message in this conversation, once it can be read", async () => {
    for (const message of [
      undefined,
      { ...mine, conversationId: 'other' },
      { ...mine, senderId: 'someone' },
    ]) {
      await expect(startAfterApproval(zeroWith(message), request)).rejects.toThrow(
        'no longer there',
      );
    }
    expect(messageRunSignature).not.toHaveBeenCalled();
  });
});
