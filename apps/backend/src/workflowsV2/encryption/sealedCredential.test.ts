// A credential's secret is sealed with its hosts by the encryption service (seal-workflow-credential):
// a secret as typed goes as `secrets`, a stored one as `values`, which the service reseals only
// with hosts no wider than its own.
const sealWorkflowCredential = jest.fn();
class ProviderRequestError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly body?: unknown
  ) {
    super(message);
  }
}
jest.mock('@/services/encryption/provider', () => ({
  ProviderRequestError,
  getEncryptionProvider: () => ({
    sealWorkflowCredential: (...args: unknown[]) => sealWorkflowCredential(...args),
  }),
}));
let encrypted = true;
jest.mock('./storedRunJson', () => ({ runDataEncrypted: () => encrypted }));
const isStorageCiphertext = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith('ENC:v1|');
const encryptWorkspaceTexts = jest.fn(async (texts: string[]) =>
  texts.map((t) => `ENC:v1|ws|${t}`)
);
jest.mock('./workflowTransit', () => ({
  encryptWorkspaceTexts: (texts: string[]) => encryptWorkspaceTexts(texts),
  isStorageCiphertext: (value: unknown) => isStorageCiphertext(value),
  storedOf: () => null,
}));
jest.mock('@/services/encryptionService', () => ({
  encrypt: (text: string) => `old:${Buffer.from(text).toString('base64')}`,
  decrypt: (text: string) => Buffer.from(text.slice('old:'.length), 'base64').toString(),
}));
jest.mock(
  '@xyne/workflow-sdk',
  () => ({
    CREDENTIAL_AUTH_REGISTRY: [
      {
        type: 'bearer',
        fields: [{ key: 'token', label: 'Token', control: 'password' }],
      },
      {
        type: 'basic',
        fields: [
          { key: 'username', label: 'Username', control: 'text' },
          { key: 'password', label: 'Password', control: 'password' },
        ],
      },
      { type: 'secret', fields: [{ key: 'secret', label: 'Secret', control: 'password' }] },
    ],
  }),
  { virtual: true }
);
jest.mock(
  '@xyne/spec',
  () => ({ UnreadableString: { make: (v: string) => v }, hmacSha256HexTemplate: {} }),
  {
    virtual: true,
  }
);
jest.mock('@/services/encryption/unreadableBuilder', () => ({
  composeSafe: jest.fn(),
  matchTextSafe: jest.fn(),
}));
jest.mock('@/utils/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));
jest.mock('../utils', () => ({ attrsOf: () => undefined }));

import {
  CredentialSecretNeededError,
  OldCredentialError,
  credentialDataToStore,
  resealedSecretFields,
  sendableCredentialValues,
} from './sealedCredential';

const sealed = (text: string) => `ENC:v1|ws|sealed(${text})`;

beforeEach(() => {
  encrypted = true;
  sealWorkflowCredential.mockReset();
  sealWorkflowCredential.mockImplementation(
    async (input: { hosts: string[]; values?: string[]; secrets?: string[] }) => ({
      hosts: input.hosts,
      values: (input.values ?? []).map(sealed),
      secrets: (input.secrets ?? []).map(sealed),
    })
  );
  encryptWorkspaceTexts.mockClear();
});

describe('credentialDataToStore', () => {
  it('sends a typed secret as a secret, never first as plain workspace ciphertext', async () => {
    const data = await credentialDataToStore(
      'bearer',
      { token: 'tok' } as never,
      'ws1',
      ['api.example.com'],
      'all'
    );
    expect(sealWorkflowCredential).toHaveBeenCalledWith({
      entityId: 'ws1',
      hosts: ['api.example.com'],
      values: [],
      secrets: ['tok'],
    });
    expect(encryptWorkspaceTexts).not.toHaveBeenCalled();
    expect(JSON.parse(data)).toEqual({ token: sealed('tok') });
  });

  it('sends a stored secret as a value, and keeps a plain field as it is', async () => {
    const data = await credentialDataToStore(
      'basic',
      { username: 'ann', password: 'ENC:v1|ws|stored' } as never,
      'ws1',
      ['api.example.com'],
      []
    );
    expect(sealWorkflowCredential).toHaveBeenCalledWith(
      expect.objectContaining({ values: ['ENC:v1|ws|stored'], secrets: [] })
    );
    expect(JSON.parse(data)).toEqual({ username: 'ann', password: sealed('ENC:v1|ws|stored') });
  });

  it('asks for the secret again when the service refuses wider hosts or an unsealed value', async () => {
    for (const code of ['ENC_CREDENTIAL_HOSTS_WIDER', 'ENC_CREDENTIAL_UNSEALED']) {
      sealWorkflowCredential.mockRejectedValueOnce(new ProviderRequestError('403', 403, { code }));
      await expect(
        credentialDataToStore(
          'bearer',
          { token: 'ENC:v1|ws|stored' } as never,
          'ws1',
          ['evil.example'],
          []
        )
      ).rejects.toBeInstanceOf(CredentialSecretNeededError);
    }
    // Only the service's own refusal asks for the secret: a look-alike error is passed on.
    sealWorkflowCredential.mockRejectedValueOnce(
      Object.assign(new Error('403'), { body: { code: 'ENC_CREDENTIAL_HOSTS_WIDER' } })
    );
    await expect(
      credentialDataToStore(
        'bearer',
        { token: 'ENC:v1|ws|stored' } as never,
        'ws1',
        ['evil.example'],
        []
      )
    ).rejects.toThrow('403');
    sealWorkflowCredential.mockRejectedValueOnce(new Error('down'));
    await expect(
      credentialDataToStore('bearer', { token: 'tok' } as never, 'ws1', [], 'all')
    ).rejects.toThrow('down');
  });

  it("seals a typed value as the text it is, even one that looks like another credential's ciphertext", async () => {
    // Pasted as a new credential's secret: never re-sealed as a stored value with its own secret.
    for (const typed of ['all', ['token']] as const) {
      sealWorkflowCredential.mockClear();
      await credentialDataToStore(
        'bearer',
        { token: 'ENC:v1|ws|other' } as never,
        'ws1',
        ['api.example.com'],
        typed
      );
      expect(sealWorkflowCredential).toHaveBeenCalledWith(
        expect.objectContaining({ values: [], secrets: ['ENC:v1|ws|other'] })
      );
    }
  });

  it("seals a row's own value not yet ciphertext as typed, and keeps a sealed one as stored", async () => {
    await credentialDataToStore(
      'basic',
      { username: 'ann', password: 'plain-old-form' } as never,
      'ws1',
      ['api.example.com'],
      []
    );
    expect(sealWorkflowCredential).toHaveBeenCalledWith(
      expect.objectContaining({ values: [], secrets: ['plain-old-form'] })
    );
  });

  it('encrypts a signing secret under the workspace key, with no hosts', async () => {
    const data = await credentialDataToStore('secret', { secret: 's' } as never, 'ws1', [], 'all');
    expect(sealWorkflowCredential).not.toHaveBeenCalled();
    expect(JSON.parse(data)).toEqual({ secret: 'ENC:v1|ws|s' });
  });

  it('keeps the old form while run data is not encrypted', async () => {
    encrypted = false;
    const data = await credentialDataToStore('bearer', { token: 'tok' } as never, 'ws1', [], 'all');
    expect(data.startsWith('old:')).toBe(true);
    expect(sealWorkflowCredential).not.toHaveBeenCalled();
  });
});

describe('sendableCredentialValues', () => {
  const old = `old:${Buffer.from(JSON.stringify({ token: 'tok' })).toString('base64')}`;

  it('refuses an old-form row with a secret while run data is encrypted', () => {
    expect(() => sendableCredentialValues('gh', 'bearer', old)).toThrow(OldCredentialError);
    expect(() => sendableCredentialValues('gh', 'bearer', old)).toThrow(
      'Credential "gh" could not be used because of an internal issue'
    );
    expect(
      sendableCredentialValues('gh', 'bearer', JSON.stringify({ token: sealed('tok') }))
    ).toEqual({
      token: sealed('tok'),
    });
  });

  it('reads an old-form row while run data is not encrypted', () => {
    encrypted = false;
    expect(sendableCredentialValues('gh', 'bearer', old)).toEqual({ token: 'tok' });
  });
});

describe('resealedSecretFields', () => {
  it('names the secret fields of a shape a request sends, while hosts are sealed', () => {
    expect(resealedSecretFields('basic')).toEqual([{ key: 'password', label: 'Password' }]);
    expect(resealedSecretFields('secret')).toEqual([]);
    encrypted = false;
    expect(resealedSecretFields('basic')).toEqual([]);
  });
});
