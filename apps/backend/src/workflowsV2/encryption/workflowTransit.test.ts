import { createCipheriv, createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';

// The encryption service's side, as encryption-rust does it: ECDH(server, worker point), then
// HKDF-SHA256 with salt = worker point | server point and info "transit/v1", then AES-256-GCM.
const worker = createECDH('prime256v1');
worker.generateKeys();
const server = createECDH('prime256v1');
server.generateKeys();
const other = createECDH('prime256v1');
other.generateKeys();

const mockConfig = {
  enc: { enableDbEncryption: true, apiClientEncryptionEnabled: true },
  workflows: {
    transitClientKey: `3:${worker.getPrivateKey('hex').padStart(64, '0')}`,
    proxyServerKeys: `2:${server.getPublicKey().toString('base64')}`,
  },
};
jest.mock('@/config/env', () => ({ config: mockConfig }));

const transformResponse = jest.fn();
const transformRequest = jest.fn();
jest.mock('@/services/encryption/provider', () => ({ getEncryptionProvider: () => ({ transformResponse, transformRequest }) }));

import { UnreadableString } from '@xyne/spec';
import { isDekPassthrough, isSealedOnly } from '@/services/encryption/dekPassthrough';
import { currentSealedWriter } from '@/services/encryption/sealedWrites';
import {
  assertWorkflowTransitConfigured,
  openForWorkflow,
  openStoredValue,
  openTransitValue,
  resetWorkflowTransitForTests,
  runAsWorkflowJob,
  sealForWorkflow,
  sealTransitValue,
  workflowTransitCaller,
} from './workflowTransit';

function sealFor(clientPoint: Buffer, text: string, serverKey = server, version = 2): string {
  const serverPoint = serverKey.getPublicKey();
  const key = Buffer.from(
    hkdfSync('sha256', serverKey.computeSecret(clientPoint), Buffer.concat([clientPoint, serverPoint]), Buffer.from('transit/v1'), 32),
  );
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return `ENC:v1|tk-${version}|${Buffer.concat([iv, ct, cipher.getAuthTag()]).toString('base64')}`;
}

// The encryption service opening what the worker sealed to it.
function openAsServer(value: string, clientPoint = worker.getPublicKey()): string {
  const m = /^ENC:v1\|tk-(\d+)\|(.+)$/s.exec(value);
  if (!m || m[1] !== '2') throw new Error(`not sealed under server key 2: ${value}`);
  const serverPoint = server.getPublicKey();
  const key = Buffer.from(
    hkdfSync('sha256', server.computeSecret(clientPoint), Buffer.concat([clientPoint, serverPoint]), Buffer.from('transit/v1'), 32),
  );
  const raw = Buffer.from(m[2], 'base64');
  const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(raw.length - 16));
  return Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString('utf8');
}

// What transform-request does with the workflow.seal rule: transit ciphertext → DEK ciphertext.
transformRequest.mockImplementation(async (input: { body: Record<string, string>; entityId: string }) => ({
  body: Object.fromEntries(Object.entries(input.body).map(([k, v]) => [k, `ENC:v1|dek-${input.entityId}|${Buffer.from(openAsServer(v)).toString('base64')}`])),
}));

// What transform-response does for the workflow lane: storage ciphertext → transit ciphertext.
const stored: Record<string, string> = { 'ENC:v1|dek1|AAAA': 'hello from the db', 'ENC:v1|dek1|BBBB': 'second value' };
transformResponse.mockImplementation(async (body: string[]) => ({
  body: body.map((v) => sealFor(worker.getPublicKey(), stored[v])),
}));

beforeEach(() => {
  resetWorkflowTransitForTests();
  transformResponse.mockClear();
  transformRequest.mockClear();
  mockConfig.workflows.transitClientKey = `3:${worker.getPrivateKey('hex').padStart(64, '0')}`;
});

describe('workflow transit lane', () => {
  it('asks for answers encrypted to its own pinned key version', () => {
    expect(workflowTransitCaller()).toEqual({ proxyClient: { role: 'workflow', version: 3 } });
  });

  it('opens what the encryption service encrypted to the worker', () => {
    expect(openTransitValue(sealFor(worker.getPublicKey(), 'secret text'))).toBe('secret text');
  });

  it('refuses a value encrypted to another key', () => {
    expect(() => openTransitValue(sealFor(other.getPublicKey(), 'not yours'))).toThrow(/does not open/);
  });

  it('refuses a server key version it does not pin', () => {
    expect(() => openTransitValue(sealFor(worker.getPublicKey(), 'x', server, 9))).toThrow(/version 9/);
  });

  it('opens every stored value in one call and leaves the rest as it is', async () => {
    const value = { a: 'ENC:v1|dek1|AAAA', nested: [{ b: 'ENC:v1|dek1|BBBB' }, 'ENC:v1|dek1|AAAA'], plain: 'kept', n: 4 };
    await expect(openForWorkflow(value)).resolves.toEqual({
      a: 'hello from the db',
      nested: [{ b: 'second value' }, 'hello from the db'],
      plain: 'kept',
      n: 4,
    });
    expect(transformResponse).toHaveBeenCalledTimes(1);
    expect(transformResponse).toHaveBeenCalledWith(['ENC:v1|dek1|AAAA', 'ENC:v1|dek1|BBBB'], {
      proxyClient: { role: 'workflow', version: 3 },
    });
  });

  it('opens a sealed read as the database layer hands it out (an UnreadableString)', async () => {
    const row = { id: 'm1', content: UnreadableString.make('ENC:v1|dek1|AAAA'), title: UnreadableString.make('plain, not stored ciphertext') };
    const opened = await openForWorkflow(row);
    expect(opened.content).toBe('hello from the db');
    // Anything else in a box stays in its box.
    expect(opened.title).toBe(row.title);
    expect(transformResponse).toHaveBeenCalledWith(['ENC:v1|dek1|AAAA'], { proxyClient: { role: 'workflow', version: 3 } });
  });

  it('makes no call when nothing is stored ciphertext', async () => {
    await expect(openForWorkflow({ a: 'plain', t: 'ENC:v1|tk-1|xyz' })).resolves.toEqual({ a: 'plain', t: 'ENC:v1|tk-1|xyz' });
    expect(transformResponse).not.toHaveBeenCalled();
  });

  it('fails closed when an answer is not encrypted to the lane', async () => {
    transformResponse.mockResolvedValueOnce({ body: ['plaintext the service should never send'] });
    await expect(openForWorkflow(['ENC:v1|dek1|AAAA'])).rejects.toThrow(/workflow lane/);
  });

  it('refuses to start without its keys', () => {
    mockConfig.workflows.transitClientKey = '';
    expect(() => assertWorkflowTransitConfigured()).toThrow(/WORKFLOW_TRANSIT_CLIENT_KEY/);
    mockConfig.workflows.transitClientKey = 'not-a-key';
    expect(() => assertWorkflowTransitConfigured()).toThrow(/must be/);
  });

  it('seals a value the encryption service opens with its proxy lane key', () => {
    const sealed = sealTransitValue('to store');
    expect(sealed).toMatch(/^ENC:v1\|tk-2\|/);
    expect(openAsServer(sealed)).toBe('to store');
    expect(() => openAsServer(sealed, other.getPublicKey())).toThrow();
  });

  it('turns writes into DEK ciphertext without sending plaintext, one call per workspace', async () => {
    const out = await sealForWorkflow([
      { value: 'a1', entityId: 'ws_a', entityType: 'WORKSPACE' },
      { value: 'b1', entityId: 'ws_b', entityType: 'WORKSPACE' },
      { value: 'a2', entityId: 'ws_a', entityType: 'WORKSPACE' },
    ]);
    expect(out).toEqual([
      `ENC:v1|dek-ws_a|${Buffer.from('a1').toString('base64')}`,
      `ENC:v1|dek-ws_b|${Buffer.from('b1').toString('base64')}`,
      `ENC:v1|dek-ws_a|${Buffer.from('a2').toString('base64')}`,
    ]);
    expect(transformRequest).toHaveBeenCalledTimes(2);
    const first = transformRequest.mock.calls[0][0];
    expect(first).toMatchObject({ proxyClient: { role: 'workflow', version: 3 }, mutator: 'workflow.seal', entityId: 'ws_a', entityType: 'WORKSPACE' });
    // Nothing in the request is plaintext.
    for (const v of Object.values(first.body as Record<string, string>)) expect(v).toMatch(/^ENC:v1\|tk-2\|/);
    expect(JSON.stringify(transformRequest.mock.calls)).not.toMatch(/"a1"|"a2"|"b1"/);
  });

  it('seals secrets-vault values under their own entity, separately from workspace data', async () => {
    const out = await sealForWorkflow([
      { value: 'tok', entityId: 'secrets-vault', entityType: 'SecretVersion' },
      { value: 'a1', entityId: 'ws_a', entityType: 'WORKSPACE' },
    ]);
    expect(out[0]).toBe(`ENC:v1|dek-secrets-vault|${Buffer.from('tok').toString('base64')}`);
    expect(transformRequest).toHaveBeenCalledTimes(2);
    expect(transformRequest.mock.calls[0][0]).toMatchObject({ entityId: 'secrets-vault', entityType: 'SecretVersion', mutator: 'workflow.seal' });
    expect(JSON.stringify(transformRequest.mock.calls)).not.toMatch(/"tok"/);
  });

  it('refuses to seal any other entity', async () => {
    await expect(sealForWorkflow([{ value: 's', entityId: 'u1', entityType: 'USER' }])).rejects.toThrow(/workspace and secrets-vault data only/);
    expect(transformRequest).not.toHaveBeenCalled();
  });

  it('opens one stored value, and refuses anything else', async () => {
    await expect(openStoredValue('ENC:v1|dek1|AAAA')).resolves.toBe('hello from the db');
    await expect(openStoredValue('plain')).rejects.toThrow(/not storage ciphertext/);
    await expect(openStoredValue('ENC:v1|tk-2|AAAA')).rejects.toThrow(/not storage ciphertext/);
    expect(transformResponse).toHaveBeenCalledTimes(1);
  });

  it('fails closed when the service does not answer with DEK ciphertext', async () => {
    transformRequest.mockResolvedValueOnce({ body: { 0: 'plaintext back' } });
    await expect(sealForWorkflow([{ value: 'x', entityId: 'ws_a', entityType: 'WORKSPACE' }])).rejects.toThrow(/DEK ciphertext/);
  });

  it('runs a job with passthrough reads and sealed writes, only in the worker', async () => {
    const seen = async () => ({ passthrough: isDekPassthrough(), sealed: currentSealedWriter() === sealForWorkflow, sealedOnly: isSealedOnly() });
    await expect(runAsWorkflowJob(seen)).resolves.toEqual({ passthrough: false, sealed: false, sealedOnly: false });
    assertWorkflowTransitConfigured();
    await expect(runAsWorkflowJob(seen)).resolves.toEqual({ passthrough: true, sealed: true, sealedOnly: true });
  });
});
