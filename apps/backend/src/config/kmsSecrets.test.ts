const mockDecrypt = jest.fn(async ({ ciphertext }: { ciphertext: Buffer }) => [{ plaintext: Buffer.from(`opened ${ciphertext.toString()}`) }]);
jest.mock('@google-cloud/kms', () => ({ KeyManagementServiceClient: jest.fn(() => ({ decrypt: mockDecrypt })) }));
// As the private build reads them: every file of the mounted Secret, listed or not.
const base64 = (text: string) => Buffer.from(text).toString('base64');
jest.mock('@/config/kmsCiphertextSource', () => ({
  readCiphertexts: () => [
    ['JWT_SECRET', base64('jwt')],
    ['LIVEKIT_SEALED_API_KEY', base64('key')],
    ['LIVEKIT_SEALED_API_SECRET', base64('secret')],
  ],
}));

import { getKmsSecrets, loadKmsSecrets } from './kmsSecrets';

it('opens its secrets, and passes on the sealed LiveKit pair as it is', async () => {
  await loadKmsSecrets({ SECRETS_KMS_KEY_NAME: 'projects/p/key' } as NodeJS.ProcessEnv);
  expect(getKmsSecrets()).toEqual({ JWT_SECRET: 'opened jwt', LIVEKIT_SEALED_API_KEY: base64('key'), LIVEKIT_SEALED_API_SECRET: base64('secret') });
  expect(mockDecrypt).toHaveBeenCalledTimes(1);
});
