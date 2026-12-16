import type { EncryptionAdapter } from '@xyne/secrets-vault';
import { getEncryptionProvider } from '@/services/encryption/provider';
import type { EncryptBatchItem } from '@/services/encryption/types';
import { openStoredValue, sealForWorkflow, workflowLaneConfigured } from '@/workflowsV2/encryption/workflowTransit';

const SECRETS_VAULT_ENTITY: Omit<EncryptBatchItem, 'value'> = { entityId: 'secrets-vault', entityType: 'SecretVersion' };

/**
 * The vault's "generic" adapter: values encrypted by the encryption service under the
 * secrets-vault key. In the workflow worker every secret goes over the worker's own transit lane
 * (workflowsV2/encryption/workflowTransit.ts): opened through `transform-response`, sealed through
 * `transform-request`, never through `batch-decrypt` or `batch-encrypt`, and a secret that does not
 * open there throws. Other processes still use the server routes.
 */
export const genericEncryptionAdapter: EncryptionAdapter = {
  async encrypt(plaintext: string): Promise<string> {
    const item: EncryptBatchItem = { value: plaintext, ...SECRETS_VAULT_ENTITY };
    if (workflowLaneConfigured()) {
      const [sealed] = await sealForWorkflow([item]);
      return sealed;
    }
    const [encrypted] = await getEncryptionProvider().encryptBatch([item]);
    return encrypted;
  },

  async decrypt(packed: string): Promise<string> {
    if (workflowLaneConfigured()) return openStoredValue(packed);
    const [decrypted] = await getEncryptionProvider().decryptBatch([packed]);
    return decrypted;
  },
};
