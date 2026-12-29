const mockDecrypt = jest.fn(async ({ ciphertext }: { ciphertext: Buffer }) => [{ plaintext: Buffer.from(`opened ${ciphertext.toString()}`) }]);
jest.mock('@google-cloud/kms', () => ({ KeyManagementServiceClient: jest.fn(() => ({ decrypt: mockDecrypt })) }));
// As the private build reads them: every file of the mounted Secret, listed or not.
const base64 = (text: string) => Buffer.from(text).toString('base64');
jest.mock('@/config/kmsCiphertextSource', () => ({
  readCiphertexts: () => [
    ['JWT_SECRET', base64('jwt')],
    ['LIVEKIT_API_KEY', base64('key')],
    ['LIVEKIT_API_SECRET', base64('secret')],
    ['LIVEKIT_WEBHOOK_API_KEY', base64('webhook key')],
    ['LIVEKIT_WEBHOOK_API_SECRET', base64('webhook secret')],
  ],
}));

import { getKmsSecrets, loadKmsSecrets } from './kmsSecrets';

it('opens its secrets, and passes on the sealed LiveKit pairs as they are', async () => {
  await loadKmsSecrets({ SECRETS_KMS_KEY_NAME: 'projects/p/key' } as NodeJS.ProcessEnv);
  expect(getKmsSecrets()).toEqual({ JWT_SECRET: 'opened jwt', LIVEKIT_API_KEY: base64('key'), LIVEKIT_API_SECRET: base64('secret'), LIVEKIT_WEBHOOK_API_KEY: base64('webhook key'), LIVEKIT_WEBHOOK_API_SECRET: base64('webhook secret') });
  expect(mockDecrypt).toHaveBeenCalledTimes(1);
});
