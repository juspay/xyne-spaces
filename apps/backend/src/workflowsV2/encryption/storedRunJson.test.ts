// The manifest's workflowRun rule, as the provider serves it with the request rules.
const rule = {
  plaintextKeys: ['status', 'method'],
  plaintextEndings: ['Id'],
  sealedUnder: ['body'],
  plaintextUnder: {},
  addressPlainKeys: ['url'],
};
const encryptBatch = jest.fn();
jest.mock('@/services/encryption/provider', () => ({
  getEncryptionProvider: () => ({
    getRequestRules: async () =>
      new Map([['default', { runJson: new Map([['workflowRun', rule]]) }]]),
    encryptBatch: (...args: unknown[]) => encryptBatch(...args),
  }),
}));
// Encryption on, outside the worker's lane (the API process): text goes through encryptBatch.
jest.mock('@/config/env', () => ({
  config: { enc: { enableDbEncryption: true }, workflows: {}, internal: {} },
}));
// The resolver embeddedSealed.ts extends; nothing here resolves a template.
jest.mock('@xyne/workflow-sdk', () => ({ VariableResolver: class {} }), { virtual: true });
jest.mock('@/services/encryption/unreadableBuilder', () => ({ composeBatch: async () => [] }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), info: jest.fn() } }));
// The package root is ESM, which jest does not load: its ciphertext checks as @xyne/shared reads them
// (field-decrypt.ts: a base64 tail of at least 40 characters, the IV and tag; a transit key is `tk-…`).
jest.mock('@xyne/shared', () => {
  const isCiphertextValue = (value: unknown): value is string =>
    typeof value === 'string' &&
    (/^ENC:v\d+\|[A-Za-z0-9_-]+\|([A-Za-z0-9+/]+={0,2})$/.exec(value)?.[1]?.length ?? 0) >= 40;
  return {
    isCiphertextValue,
    isTransitCiphertextValue: (value: unknown) =>
      isCiphertextValue(value) && value.split('|')[1].startsWith('tk-'),
  };
});

const executionUpdate = jest.fn(async () => ({ count: 1 }));
const stateUpdate = jest.fn(async () => ({ count: 1 }));
jest.mock('@/database/client', () => ({
  db: {
    workflowExecution: { updateMany: (...a: unknown[]) => executionUpdate(...(a as [])) },
    workflowExecutionState: { updateMany: (...a: unknown[]) => stateUpdate(...(a as [])) },
  },
}));

import { UNSEALED_RUN_REASON, sealRunJson, sealStepOutputs } from './storedRunJson';

const CT = (n: string) => `ENC:v1|dek1|${Buffer.from(n.padEnd(32, '.')).toString('base64')}`;
const piece = (n: string) => `%EE%80%80${encodeURIComponent(CT(n))}%EE%80%81`;

beforeEach(() => {
  encryptBatch.mockReset();
  encryptBatch.mockImplementation(async (items: { value: string }[]) =>
    items.map(({ value }) => `ENC:v1|dek1|sealed(${value})`)
  );
});

const stored = async (value: unknown) =>
  JSON.parse(await sealRunJson(JSON.stringify(value), 'ws1')) as Record<string, unknown>;

describe('sealRunJson', () => {
  it('encrypts an outside object keyed by written text whole, as one text: a key is never sealed alone', async () => {
    const byEmail = { 'ann@example.com': { role: 'admin' }, 'bob@example.com': { role: 'viewer' } };
    const out = await stored({
      status: 'done',
      body: { users: byEmail, page: { next: 'p2' }, '1043': 'x' },
    });
    // The body has a key that is no name ("1043"): the whole body is one text.
    expect(out).toEqual({
      status: 'done',
      body: `ENC:v1|dek1|sealed(${JSON.stringify({ users: byEmail, page: { next: 'p2' }, '1043': 'x' })})`,
    });
    // Names only: each text on its own, the keys kept; the object keyed by emails is one text.
    const named = await stored({ body: { users: byEmail, page: { next: 'p2' } } });
    expect(named).toEqual({
      body: {
        users: `ENC:v1|dek1|sealed(${JSON.stringify(byEmail)})`,
        page: { next: 'ENC:v1|dek1|sealed(p2)' },
      },
    });
    // Outside a payload key, keys are the engine's and stay as they are.
    expect(await stored({ vars: { 'ann@example.com': 'x' } })).toEqual({
      vars: { 'ann@example.com': 'ENC:v1|dek1|sealed(x)' },
    });
  });

  it("encrypts every text but the rule's plain keys, and every text under a sealed key", async () => {
    const out = await stored({
      status: 'done',
      ticketId: 't1',
      note: 'refund please',
      body: { status: 'kept?' },
      n: 2,
    });
    expect(out).toEqual({
      status: 'done',
      ticketId: 't1',
      note: 'ENC:v1|dek1|sealed(refund please)',
      body: { status: 'ENC:v1|dek1|sealed(kept?)' },
      n: 2,
    });
    expect(encryptBatch).toHaveBeenCalledWith([
      { value: 'refund please', entityId: 'ws1', entityType: 'WORKSPACE' },
      { value: 'kept?', entityId: 'ws1', entityType: 'WORKSPACE' },
    ]);
  });

  it('leaves ciphertext as it is', async () => {
    await expect(stored({ note: CT('a') })).resolves.toEqual({ note: CT('a') });
    expect(encryptBatch).not.toHaveBeenCalled();
  });

  it('encrypts text that only looks like ciphertext: a bare prefix, a short tail', async () => {
    for (const note of ['ENC:v1|dek1|', 'ENC:v1|dek1|c2VhbGVk']) {
      await expect(stored({ note })).resolves.toEqual({ note: `ENC:v1|dek1|sealed(${note})` });
    }
  });

  it('keeps a URL the step input split left (host plain, pieces sealed) under an address-plain key', async () => {
    const split = `https://api.example.com:8443/${piece('v2')}?token=${piece('t')}&ids[]=${piece('1')}`;
    await expect(stored({ url: split })).resolves.toEqual({ url: split });
    expect(encryptBatch).not.toHaveBeenCalled();
  });

  it('encrypts a URL whole when it is not one the split makes, or under another key', async () => {
    for (const url of [
      'https://api.example.com/plain/path',
      `https://user@api.example.com/${piece('a')}`,
      `https://h%40evil/${piece('a')}`,
      `https://h/${piece('a')}?caf%C3%A9=${piece('b')}`,
      `http://h/${piece('a')}`,
      `https://h/${piece('a')}#frag`,
    ]) {
      await expect(stored({ url })).resolves.toEqual({ url: `ENC:v1|dek1|sealed(${url})` });
    }
    const split = `https://h/${piece('a')}`;
    await expect(stored({ link: split })).resolves.toEqual({
      link: `ENC:v1|dek1|sealed(${split})`,
    });
  });
});

describe('sealStepOutputs', () => {
  const withOutput = () => {
    const execute = jest.fn(async () => ({ note: 'refund please' }));
    const step = { type: 'SEND', execute };
    sealStepOutputs([step]);
    const ctx = { runtime: { attributes: { workspaceId: 'ws1' } } };
    return { execute, run: () => (step.execute as (...a: unknown[]) => Promise<unknown>)({}, ctx) };
  };

  it("retries sealing a step's output, and never runs the step again", async () => {
    encryptBatch
      .mockRejectedValueOnce(new Error('encryption service unavailable'))
      .mockRejectedValueOnce(new Error('encryption service unavailable'));
    const { execute, run } = withOutput();
    await expect(run()).resolves.toEqual({ note: 'ENC:v1|dek1|sealed(refund please)' });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('stops the run when sealing keeps failing, without failing or repeating the step', async () => {
    encryptBatch.mockRejectedValue(new Error('encryption service unavailable'));
    const later = jest.fn(async () => ({ sent: true }));
    const next = { type: 'HTTP_REQUEST', execute: later };
    const execute = jest.fn(async () => ({ note: 'refund please' }));
    const step = { type: 'SEND', execute };
    sealStepOutputs([step, next]);
    const ctx = (executionId: string) => ({
      runtime: { executionId, attributes: { workspaceId: 'ws1' } },
    });
    const call = (s: { execute: unknown }, id: string) =>
      (s.execute as (...a: unknown[]) => Promise<unknown>)({}, ctx(id));

    await expect(call(step, 'run1')).resolves.toEqual({ note: 'refund please' });
    expect(execute).toHaveBeenCalledTimes(1);
    // Marked cancelled, with the reason, so the engine runs no further top-level step.
    expect(executionUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'run1' }), data: { status: 'CANCELLED' } })
    );
    expect(stateUpdate).toHaveBeenCalledWith({
      where: { workflowExecutionId: 'run1' },
      data: { endReason: UNSEALED_RUN_REASON },
    });
    // A later step of that run fails before it does anything; another run is untouched.
    await expect(call(next, 'run1')).rejects.toThrow(UNSEALED_RUN_REASON);
    expect(later).not.toHaveBeenCalled();
    encryptBatch.mockReset();
    encryptBatch.mockImplementation(async (items: { value: string }[]) =>
      items.map(({ value }) => `ENC:v1|dek1|sealed(${value})`)
    );
    await expect(call(next, 'run2')).resolves.toEqual({ sent: true });
  }, 10_000);
});
