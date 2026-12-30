import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * The bot's secrets as the cluster hands them over: never in env, but as Cloud KMS
 * ciphertext (base64), one file per name in KMS_CIPHERTEXT_DIR, decrypted once at startup
 * with the key SECRETS_KMS_KEY_NAME names (Workload Identity, no key files). As the backend's
 * config/kmsSecrets.ts. Without SECRETS_KMS_KEY_NAME nothing happens and env (.env) is used, but not in
 * production: there the bot refuses to start with a secret that didn't come from KMS.
 * The plaintext stays in this module; it is never written back to process.env.
 */
export const KMS_SECRET_NAMES = ["MEET_BOT_API_KEY", "MEET_BOT_CALLBACK_KEY"] as const;
export type KmsSecretName = (typeof KMS_SECRET_NAMES)[number];

export const KMS_CIPHERTEXT_DIR = "/etc/secrets/kms";

/** Decrypts one ciphertext with the named KMS key. */
export type Decrypt = (keyName: string, ciphertext: Buffer) => Promise<Buffer>;

let decrypted: Partial<Record<KmsSecretName, string>> = {};

/** A secret decrypted at startup, or undefined (then the env variable of that name applies). */
export function kmsSecret(name: KmsSecretName): string | undefined {
  return decrypted[name];
}

/** [name, ciphertext] for each of the bot's secrets that has a file in `dir`. */
export function readCiphertexts(dir: string): Array<[KmsSecretName, string]> {
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return KMS_SECRET_NAMES.flatMap((name): Array<[KmsSecretName, string]> => {
    if (!files.includes(name)) return [];
    const ciphertext = readFileSync(path.join(dir, name), "utf8").trim();
    return ciphertext ? [[name, ciphertext]] : [];
  });
}

/**
 * Decrypts the bot's secrets when SECRETS_KMS_KEY_NAME is set; returns the names it loaded.
 * Fails startup when the key is set but nothing can be decrypted, so a broken Secret never
 * looks like "not configured".
 */
export async function loadKmsSecrets(env: NodeJS.ProcessEnv = process.env, decrypt?: Decrypt): Promise<KmsSecretName[]> {
  decrypted = {};
  const keyName = env.SECRETS_KMS_KEY_NAME?.trim();
  const production = env.NODE_ENV === "production";
  if (!keyName) {
    if (production) throw new Error("SECRETS_KMS_KEY_NAME is required in production");
    return [];
  }
  const dir = env.KMS_CIPHERTEXT_DIR?.trim() || KMS_CIPHERTEXT_DIR;
  const ciphertexts = readCiphertexts(dir);
  if (ciphertexts.length === 0) {
    throw new Error(`SECRETS_KMS_KEY_NAME is set but ${dir} holds none of ${KMS_SECRET_NAMES.join(", ")}`);
  }
  const missing = KMS_SECRET_NAMES.filter((name) => !ciphertexts.some(([found]) => found === name));
  if (production && missing.length > 0) throw new Error(`${dir} is missing ${missing.join(", ")}`);
  const run = decrypt ?? (await kmsDecrypt());
  const entries = await Promise.all(
    ciphertexts.map(async ([name, ciphertext]) => {
      try {
        const plaintext = await run(keyName, Buffer.from(ciphertext, "base64"));
        return [name, plaintext.toString("utf8").trim()] as const;
      } catch (error) {
        throw new Error(`KMS decryption failed for ${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }),
  );
  decrypted = Object.fromEntries(entries);
  return entries.map(([name]) => name);
}

/** Cloud KMS, loaded only when used (local runs never need it). */
async function kmsDecrypt(): Promise<Decrypt> {
  const { KeyManagementServiceClient } = await import("@google-cloud/kms");
  const client = new KeyManagementServiceClient();
  return async (name, ciphertext) => {
    const [result] = await client.decrypt({ name, ciphertext });
    return Buffer.from(result.plaintext as Uint8Array);
  };
}
