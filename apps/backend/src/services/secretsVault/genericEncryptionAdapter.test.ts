const lane = { configured: false };
const openStoredValue = jest.fn(async (v: string) => `opened:${v}`);
const sealForWorkflow = jest.fn(async (items: { value: string }[]) => items.map(() => 'ENC:v1|dek-vault|SEALED'));
jest.mock('@/workflowsV2/encryption/workflowTransit', () => ({
  workflowLaneConfigured: () => lane.configured,
  openStoredValue: (v: string) => openStoredValue(v),
  sealForWorkflow: (items: { value: string }[]) => sealForWorkflow(items),
}));

const encryptBatch = jest.fn(async () => ['ENC:v1|dek-vault|BATCH']);
const decryptBatch = jest.fn(async () => ['batch-plain']);
jest.mock('@/services/encryption/provider', () => ({ getEncryptionProvider: () => ({ encryptBatch, decryptBatch }) }));

import { genericEncryptionAdapter } from './genericEncryptionAdapter';

beforeEach(() => {
  jest.clearAllMocks();
  lane.configured = false;
});

describe('secrets vault generic adapter', () => {
  it('uses the server routes outside the workflow worker', async () => {
    await expect(genericEncryptionAdapter.encrypt('tok', 'aad')).resolves.toBe('ENC:v1|dek-vault|BATCH');
    await expect(genericEncryptionAdapter.decrypt('ENC:v1|dek-vault|X', 'aad')).resolves.toBe('batch-plain');
    expect(sealForWorkflow).not.toHaveBeenCalled();
    expect(openStoredValue).not.toHaveBeenCalled();
  });

  it('in the workflow worker, opens and seals only on its lane: no batch-decrypt, no batch-encrypt', async () => {
    lane.configured = true;
    await expect(genericEncryptionAdapter.decrypt('ENC:v1|dek-vault|X', 'aad')).resolves.toBe('opened:ENC:v1|dek-vault|X');
    await expect(genericEncryptionAdapter.encrypt('tok', 'aad')).resolves.toBe('ENC:v1|dek-vault|SEALED');
    expect(sealForWorkflow).toHaveBeenCalledWith([{ value: 'tok', entityId: 'secrets-vault', entityType: 'SecretVersion' }]);
    expect(decryptBatch).not.toHaveBeenCalled();
    expect(encryptBatch).not.toHaveBeenCalled();
  });

  it('in the workflow worker, a secret that does not open fails instead of falling back', async () => {
    lane.configured = true;
    openStoredValue.mockRejectedValueOnce(new Error('not storage ciphertext'));
    await expect(genericEncryptionAdapter.decrypt('garbage', 'aad')).rejects.toThrow(/not storage ciphertext/);
    expect(decryptBatch).not.toHaveBeenCalled();
  });
});
