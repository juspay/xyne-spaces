// The transformer's secret as the cluster hands it over, like the backend's config/kmsSecrets.ts:
// Cloud KMS ciphertext (base64), a file per name in /etc/secrets/kms (else the env variable of that
// name holds the ciphertext), decrypted once at startup with the key SECRETS_KMS_KEY_NAME names
// (Workload Identity, no key files). Without SECRETS_KMS_KEY_NAME nothing is decrypted and env is
// used as plaintext (local runs). The plaintext is never written back to process.env.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const KMS_SECRET_NAMES = ['TRANSFORMER_S2S_KEY', 'BRAIN_HASH_KEY'] as const;
/** Not needed to start: without it only the Brain's requests fail (server.ts). */
const OPTIONAL: readonly KmsSecretName[] = ['BRAIN_HASH_KEY'];
/**
 * Secrets a deployment may leave out. DLP_S2S_KEY_TRANSFORMER: the key the DLP service accepts
 * from the transformer, needed only where DLP_SERVICE_URL is set.
 */
export const OPTIONAL_KMS_SECRET_NAMES = ['DLP_S2S_KEY_TRANSFORMER'] as const;
export type KmsSecretName = (typeof KMS_SECRET_NAMES)[number] | (typeof OPTIONAL_KMS_SECRET_NAMES)[number];
export type KmsSecrets = Partial<Record<KmsSecretName, string>>;

export const KMS_CIPHERTEXT_DIR = '/etc/secrets/kms';

/** Decrypts one ciphertext with the named KMS key. */
export type Decrypt = (keyName: string, ciphertext: Buffer) => Promise<Buffer>;

/** [name, ciphertext] for each secret: its file in `dir` if `dir` exists, else its env variable. */
export function readCiphertexts(env: NodeJS.ProcessEnv, dir: string): Array<[KmsSecretName, string]> {
  let files: string[] | null;
  try {
    files = readdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    files = null;
  }
  return [...KMS_SECRET_NAMES, ...OPTIONAL_KMS_SECRET_NAMES].flatMap((name): Array<[KmsSecretName, string]> => {
    const ciphertext = files ? (files.includes(name) ? readFileSync(join(dir, name), 'utf8') : '') : (env[name] ?? '');
    return ciphertext.trim() ? [[name, ciphertext.trim()]] : [];
  });
}

/**
 * Decrypts the secrets when SECRETS_KMS_KEY_NAME is set. Fails startup when the key is set but a
 * secret is missing or does not decrypt, so a broken Secret never falls back to env.
 */
export async function loadKmsSecrets(env: NodeJS.ProcessEnv = process.env, decrypt?: Decrypt): Promise<KmsSecrets> {
  const keyName = env.SECRETS_KMS_KEY_NAME?.trim();
  if (!keyName) return {};
  const dir = env.KMS_CIPHERTEXT_DIR?.trim() || KMS_CIPHERTEXT_DIR;
  const ciphertexts = readCiphertexts(env, dir);
  const missing = KMS_SECRET_NAMES.filter((name) => !OPTIONAL.includes(name) && !ciphertexts.some(([found]) => found === name));
  if (missing.length > 0) {
    throw new Error(`SECRETS_KMS_KEY_NAME is set but no ciphertext for ${missing.join(', ')} (${dir} or env)`);
  }
  const run = decrypt ?? (await kmsDecrypt());
  const entries = await Promise.all(
    ciphertexts.map(async ([name, ciphertext]) => {
      try {
        const plaintext = await run(keyName, Buffer.from(ciphertext, 'base64'));
        return [name, plaintext.toString('utf8').trim()] as const;
      } catch (error) {
        throw new Error(`KMS decryption failed for ${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    })
  );
  return Object.fromEntries(entries);
}

/** Cloud KMS, loaded only when used (local runs never need it). */
async function kmsDecrypt(): Promise<Decrypt> {
  const { KeyManagementServiceClient } = await import('@google-cloud/kms');
  const client = new KeyManagementServiceClient();
  return async (name, ciphertext) => {
    const [result] = await client.decrypt({ name, ciphertext });
    return Buffer.from(result.plaintext as Uint8Array);
  };
}
