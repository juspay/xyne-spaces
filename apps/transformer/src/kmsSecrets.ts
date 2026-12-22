// The transformer's secret as the cluster hands it over, like the backend's config/kmsSecrets.ts:
// Cloud KMS ciphertext (base64), a file per name in /etc/secrets/kms (else the env variable of that
// name holds the ciphertext), decrypted once at startup with the key SECRETS_KMS_KEY_NAME names
// (Workload Identity, no key files). Without SECRETS_KMS_KEY_NAME nothing is decrypted and env is
// used as plaintext (local runs). The plaintext is never written back to process.env.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Without these the service does not start once SECRETS_KMS_KEY_NAME is set. */
export const REQUIRED_KMS_SECRET_NAMES = ['TRANSFORMER_S2S_KEY'] as const;
/**
 * Decrypted when mounted, absent without complaint otherwise: the transit key pairs are rolled out
 * after the image, and a transformer without them still answers unsealed calls (see transit.ts).
 */
export const OPTIONAL_KMS_SECRET_NAMES = ['TRANSFORMER_TRANSIT_KEYS'] as const;
export const KMS_SECRET_NAMES = [...REQUIRED_KMS_SECRET_NAMES, ...OPTIONAL_KMS_SECRET_NAMES] as const;
export type KmsSecretName = (typeof KMS_SECRET_NAMES)[number];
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
  return KMS_SECRET_NAMES.flatMap((name): Array<[KmsSecretName, string]> => {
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
  const missing = REQUIRED_KMS_SECRET_NAMES.filter((name) => !ciphertexts.some(([found]) => found === name));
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
