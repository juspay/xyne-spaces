// Adding a host to a credential takes its secret again, as the user types it (`secrets`). Only the
// credential's own secret fields are taken, each must be filled in, and the values must pass the
// same rules as when the credential is saved.
const findUnique = jest.fn();
const updateMany = jest.fn(async () => ({ count: 1 }));
jest.mock('@/database/client', () => ({
  db: {
    workflowCredential: {
      findUnique: (...a: unknown[]) => findUnique(...(a as [])),
      updateMany: (...a: unknown[]) => updateMany(...(a as [])),
    },
  },
}));
const validateCredentialValues = jest.fn();
jest.mock(
  '@xyne/workflow-sdk',
  () => ({ validateCredentialValues: (...a: unknown[]) => validateCredentialValues(...(a as [])) }),
  { virtual: true }
);
const credentialDataToStore = jest.fn(async () => '{"token":"ENC:v1|ws|sealed"}');
class CredentialHostsError extends Error {}
jest.mock('./encryption/sealedCredential', () => ({
  CredentialHostsError,
  credentialDataToStore: (...a: unknown[]) => credentialDataToStore(...(a as [])),
  credentialHosts: (raw: readonly string[]) => [...raw],
  resealedSecretFields: () => [{ key: 'token', label: 'Token' }],
  storedCredentialValues: () => ({ token: 'ENC:v1|ws|stored' }),
}));

import { setCredentialHosts } from './credentialHosts';

beforeEach(() => {
  jest.clearAllMocks();
  findUnique.mockResolvedValue({
    id: 'c1',
    authType: 'bearer',
    data: '{"token":"ENC:v1|ws|stored"}',
    updatedAt: new Date(0),
  });
});

describe('setCredentialHosts with a secret typed again', () => {
  it('seals the typed secret with the new hosts', async () => {
    await expect(
      setCredentialHosts('ws1', 'api', ['api.example.com'], { secrets: { token: 'tok' } })
    ).resolves.toEqual(['api.example.com']);
    expect(validateCredentialValues).toHaveBeenCalledWith('bearer', { token: 'tok' });
    expect(credentialDataToStore).toHaveBeenCalledWith(
      'bearer',
      { token: 'tok' },
      'ws1',
      ['api.example.com'],
      ['token']
    );
  });

  it("says a pasted value is typed, even one that looks like another credential's ciphertext", async () => {
    await setCredentialHosts('ws1', 'api', ['api.example.com'], {
      secrets: { token: 'ENC:v1|ws|other' },
    });
    expect(credentialDataToStore).toHaveBeenCalledWith(
      'bearer',
      { token: 'ENC:v1|ws|other' },
      'ws1',
      ['api.example.com'],
      ['token']
    );
  });

  it('refuses a field that is not one of its secrets, or one left blank, naming the field by its label', async () => {
    await expect(
      setCredentialHosts('ws1', 'api', [], { secrets: { username: 'ann' } })
    ).rejects.toThrow('"username" is not a secret of this credential');
    await expect(
      setCredentialHosts('ws1', 'api', [], { secrets: { token: '  ' } })
    ).rejects.toThrow("Enter the credential's Token to add a host");
    expect(credentialDataToStore).not.toHaveBeenCalled();
  });

  it('refuses a value the credential could not use, without quoting it', async () => {
    validateCredentialValues.mockImplementationOnce(() => {
      throw new Error('token: cannot contain a line break (tok\nX-Evil: 1)');
    });
    const refused = setCredentialHosts('ws1', 'api', [], { secrets: { token: 'tok\nX-Evil: 1' } });
    await expect(refused).rejects.toBeInstanceOf(CredentialHostsError);
    await expect(refused).rejects.not.toThrow(/X-Evil/);
    expect(credentialDataToStore).not.toHaveBeenCalled();
  });

  it('checks nothing more when no secret is typed', async () => {
    await setCredentialHosts('ws1', 'api', ['api.example.com']);
    expect(validateCredentialValues).not.toHaveBeenCalled();
    expect(credentialDataToStore).toHaveBeenCalledWith(
      'bearer',
      { token: 'ENC:v1|ws|stored' },
      'ws1',
      ['api.example.com'],
      []
    );
  });
});
