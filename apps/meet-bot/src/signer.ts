import { createHash, createPrivateKey, createPublicKey, sign, type KeyObject } from "node:crypto";

/** The bot's SSO key: RSA, PKCS#1 v1.5 with SHA-256. */
export interface Signer {
  sign(data: Buffer): Promise<Buffer>;
}

/** The key itself, in this process: laptops only. */
export function localSigner(privateKeyPem: string): Signer {
  const key = createPrivateKey(privateKeyPem);
  return { sign: async (data) => sign("sha256", data, key) };
}

/**
 * A key that never leaves Cloud KMS: this process can ask for a signature while it runs, and
 * whoever breaks into it can't take the key along. `version` is the key version's full name, of an
 * RSA_SIGN_PKCS1_*_SHA256 key.
 */
export async function kmsSigner(version: string): Promise<Signer & { publicKey(): Promise<KeyObject> }> {
  const { KeyManagementServiceClient } = await import("@google-cloud/kms");
  const client = new KeyManagementServiceClient();
  return {
    async sign(data) {
      const digest = { sha256: createHash("sha256").update(data).digest() };
      const [{ signature }] = await client.asymmetricSign({ name: version, digest }, { timeout: 10_000 });
      if (!signature) throw new Error("Cloud KMS returned no signature");
      return Buffer.from(signature as Uint8Array);
    },
    async publicKey() {
      const [{ pem }] = await client.getPublicKey({ name: version });
      if (!pem) throw new Error("Cloud KMS returned no public key");
      return createPublicKey(pem);
    },
  };
}
