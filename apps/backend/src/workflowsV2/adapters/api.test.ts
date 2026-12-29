import { prepareSealedHttpRequests } from './api';

let mockEncrypted = true;

// The SDK root is ESM, which jest does not load; only the class this file extends is used.
jest.mock('@xyne/workflow-sdk', () => ({ DefaultApiAdapter: class {} }), { virtual: true });
jest.mock('@/config/env', () => ({ config: {} }));
jest.mock('@/services/encryption/egress', () => ({
  EgressGatewayRefusal: class extends Error {},
  deliverThroughGateway: jest.fn(),
  isEgressGatewayOn: () => true,
}));
jest.mock('@/services/encryption/provider', () => ({
  ProviderRequestError: class extends Error {},
}));
jest.mock('../encryption/embeddedSealed', () => ({
  STORED_CIPHERTEXT_PATTERN: /ENC:v1\|[A-Za-z0-9+/=|]+/g,
  URL_CLOSE: '\uE001',
  URL_OPEN: '\uE000',
  holdsEmbeddedSealed: (text: unknown) => typeof text === 'string' && text.includes('\uE000'),
  joinSealedTexts: jest.fn(),
  markSealed: (text: string) => text,
  urlPieceCiphertext: jest.fn(),
}));
jest.mock('../encryption/workflowTransit', () => ({
  isStorageCiphertext: (text: unknown) => typeof text === 'string' && text.startsWith('ENC:v1|'),
  storeGatewayReply: jest.fn(),
  workflowTransitRequired: () => mockEncrypted,
}));
jest.mock('../utils', () => ({
  attrsOf: (a: unknown) => a,
  mapStrings: (v: unknown) => v,
  stringsOf: () => [],
}));

const file = {
  name: 'ENC:v1|abc',
  mimeType: 'application/pdf',
  handle: 'workflows/attachments/k1',
  size: 10,
};
const ctx = { runtime: { attributes: { workspaceId: 'ws-1' } } };

function httpStep() {
  const execute = jest.fn(async () => 'sent');
  const step = { type: 'HTTP_REQUEST', execute };
  prepareSealedHttpRequests([step]);
  return { step: step as unknown as { execute: (...a: unknown[]) => Promise<unknown> }, execute };
}

const multipart = (files: unknown[]) => ({
  url: 'https://example.com/upload',
  body: { mode: 'formdata', fields: [{ key: 'note', value: 'plain' }], files },
});

describe('prepareSealedHttpRequests: file attachments', () => {
  beforeEach(() => {
    mockEncrypted = true;
  });

  it('refuses a multipart body that attaches a file while run data is encrypted, before sending', async () => {
    const { step, execute } = httpStep();
    await expect(step.execute(multipart([{ key: 'file', value: file }]), ctx)).rejects.toThrow(
      'File attachments in an HTTP request are not available yet with encryption on'
    );
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    ['no file entries', []],
    ['a disabled file', [{ key: 'file', value: file, enabled: false }]],
    ['a file entry with no value', [{ key: 'file' }]],
  ])('sends a multipart body with %s', async (_name, files) => {
    const { step, execute } = httpStep();
    await expect(step.execute(multipart(files), ctx)).resolves.toBe('sent');
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('sends files as before when run data is not encrypted', async () => {
    mockEncrypted = false;
    const { step, execute } = httpStep();
    await expect(step.execute(multipart([{ key: 'file', value: [file] }]), ctx)).resolves.toBe(
      'sent'
    );
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
