import { createDecipheriv, createECDH, hkdfSync } from 'node:crypto';

// The encryption service's side, as encryption-rust does it: ECDH(server, worker point), then
// HKDF-SHA256 with salt = worker point | server point and info "transit-in/v1" (what a client
// encrypts to the service, F-002), then AES-256-GCM.
const worker = createECDH('prime256v1');
worker.generateKeys();
const server = createECDH('prime256v1');
server.generateKeys();
const other = createECDH('prime256v1');
other.generateKeys();

const mockConfig = {
  enc: { enableDbEncryption: true },
  workflows: {
    transitClientKey: `3:${worker.getPrivateKey('hex').padStart(64, '0')}`,
    proxyServerKeys: `2:${server.getPublicKey().toString('base64')}`,
  },
};
jest.mock('@/config/env', () => ({ config: mockConfig }));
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

const transformRequest = jest.fn();
jest.mock('@/services/encryption/provider', () => ({
  getEncryptionProvider: () => ({ transformRequest }),
}));

import {
  assertWorkflowTransitConfigured,
  isStorageCiphertext,
  resetWorkflowTransitForTests,
  sealForWorkflow,
  sealTransitValue,
  workflowTransitCaller,
} from './workflowTransit';

/** DEK ciphertext as the service writes it: IV and tag (28 bytes), then the text; here the text is left readable to check it. */
const dek = (workspaceId: string, plain: string) =>
  `ENC:v1|dek-${workspaceId}|${Buffer.concat([Buffer.alloc(28), Buffer.from(plain)]).toString('base64')}`;

// The encryption service opening what the worker sealed to it.
function openAsServer(value: string, clientPoint = worker.getPublicKey()): string {
  const m = /^ENC:v1\|tk-(\d+)\|(.+)$/s.exec(value);
  if (!m || m[1] !== '2') throw new Error(`not sealed under server key 2: ${value}`);
  const serverPoint = server.getPublicKey();
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      server.computeSecret(clientPoint),
      Buffer.concat([clientPoint, serverPoint]),
      Buffer.from('transit-in/v1'),
      32
    )
  );
  const raw = Buffer.from(m[2], 'base64');
  const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(raw.length - 16));
  return Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString('utf8');
}

// What transform-request does with the workflow.seal rule: transit ciphertext → DEK ciphertext.
transformRequest.mockImplementation(
  async (input: { body: Record<string, string>; entityId: string }) => ({
    body: Object.fromEntries(
      Object.entries(input.body).map(([k, v]) => [k, dek(input.entityId, openAsServer(v))])
    ),
  })
);

beforeEach(() => {
  resetWorkflowTransitForTests();
  transformRequest.mockClear();
  mockConfig.workflows.transitClientKey = `3:${worker.getPrivateKey('hex').padStart(64, '0')}`;
  mockConfig.workflows.proxyServerKeys = `2:${server.getPublicKey().toString('base64')}`;
});

describe('workflow transit lane', () => {
  it('names its own pinned key version on the workflow lane', () => {
    expect(workflowTransitCaller()).toEqual({ proxyClient: { role: 'workflow', version: 3 } });
  });

  it('refuses to start without its keys', () => {
    mockConfig.workflows.transitClientKey = '';
    expect(() => assertWorkflowTransitConfigured()).toThrow(/WORKFLOW_TRANSIT_CLIENT_KEY/);
    mockConfig.workflows.transitClientKey = 'not-a-key';
    expect(() => assertWorkflowTransitConfigured()).toThrow(/must be/);
  });

  it('refuses to start with a malformed server key, rather than on the first job', () => {
    mockConfig.workflows.proxyServerKeys = `2:${server.getPublicKey().toString('base64')},3`;
    expect(() => assertWorkflowTransitConfigured()).toThrow(/WORKFLOW_PROXY_SERVER_KEYS/);
    resetWorkflowTransitForTests();
    mockConfig.workflows.proxyServerKeys = `2:${Buffer.from('not a point').toString('base64')}`;
    expect(() => assertWorkflowTransitConfigured()).toThrow();
  });

  it('takes whole storage ciphertext only', () => {
    expect(isStorageCiphertext(dek('ws_a', ''))).toBe(true);
    for (const value of [
      'ENC:v1|dek-ws_a|',
      'ENC:v1|dek-ws_a|c2VhbGVk',
      `${dek('ws_a', '')} trailing`,
      sealTransitValue('x'),
      42,
    ]) {
      expect(isStorageCiphertext(value)).toBe(false);
    }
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
    expect(out).toEqual([dek('ws_a', 'a1'), dek('ws_b', 'b1'), dek('ws_a', 'a2')]);
    expect(transformRequest).toHaveBeenCalledTimes(2);
    const first = transformRequest.mock.calls[0][0];
    expect(first).toMatchObject({
      proxyClient: { role: 'workflow', version: 3 },
      mutator: 'workflow.seal',
      entityId: 'ws_a',
      entityType: 'WORKSPACE',
    });
    // Nothing in the request is plaintext.
    for (const v of Object.values(first.body as Record<string, string>))
      expect(v).toMatch(/^ENC:v1\|tk-2\|/);
    expect(JSON.stringify(transformRequest.mock.calls)).not.toMatch(/"a1"|"a2"|"b1"/);
  });

  it('refuses to seal any other entity', async () => {
    await expect(
      sealForWorkflow([{ value: 's', entityId: 'u1', entityType: 'USER' }])
    ).rejects.toThrow(/workspace data only/);
    expect(transformRequest).not.toHaveBeenCalled();
  });

  it('fails closed when the service does not answer with DEK ciphertext', async () => {
    transformRequest.mockResolvedValueOnce({ body: { 0: 'plaintext back' } });
    await expect(
      sealForWorkflow([{ value: 'x', entityId: 'ws_a', entityType: 'WORKSPACE' }])
    ).rejects.toThrow(/DEK ciphertext/);
  });
});
