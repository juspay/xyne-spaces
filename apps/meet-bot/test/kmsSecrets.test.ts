import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { kmsSecret, loadKmsSecrets, readCiphertexts } from "../src/kmsSecrets.js";

const KEY = "projects/p/locations/l/keyRings/xyne-meet-bot/cryptoKeys/meet-bot-secrets";
// A stand-in for KMS: "decrypts" by reversing the bytes, so a test can tell it ran.
const reverse = vi.fn(async (_key: string, ciphertext: Buffer) => Buffer.from([...ciphertext].reverse()));
const encrypt = (plaintext: string) => Buffer.from([...Buffer.from(plaintext)].reverse()).toString("base64");

const dirs: string[] = [];
function secretsDir(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "kms-"));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(dir, name), content);
  return dir;
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  reverse.mockClear();
  await loadKmsSecrets({});
});

describe("KMS secrets", () => {
  it("does nothing without SECRETS_KMS_KEY_NAME", async () => {
    expect(await loadKmsSecrets({}, reverse)).toEqual([]);
    expect(reverse).not.toHaveBeenCalled();
    expect(kmsSecret("MEET_BOT_API_KEY")).toBeUndefined();
  });

  it("decrypts the bot's secrets with the named key, ignoring other files", async () => {
    const dir = secretsDir({
      MEET_BOT_API_KEY: encrypt("k".repeat(40)),
      MEET_BOT_CALLBACK_KEY: `${encrypt("c".repeat(40))}\n`,
      "..data": "kubernetes' own entry",
      OTHER: encrypt("not ours"),
    });

    const loaded = await loadKmsSecrets({ SECRETS_KMS_KEY_NAME: KEY, KMS_CIPHERTEXT_DIR: dir }, reverse);

    expect(loaded).toEqual(["MEET_BOT_API_KEY", "MEET_BOT_CALLBACK_KEY"]);
    expect(reverse.mock.calls.every(([key]) => key === KEY)).toBe(true);
    expect(kmsSecret("MEET_BOT_API_KEY")).toBe("k".repeat(40));
    expect(kmsSecret("MEET_BOT_CALLBACK_KEY")).toBe("c".repeat(40));
  });

  it("fails startup when the key is set but there is nothing to decrypt", async () => {
    await expect(loadKmsSecrets({ SECRETS_KMS_KEY_NAME: KEY, KMS_CIPHERTEXT_DIR: secretsDir({}) }, reverse)).rejects.toThrow(
      /holds none of MEET_BOT_API_KEY/,
    );
    await expect(
      loadKmsSecrets({ SECRETS_KMS_KEY_NAME: KEY, KMS_CIPHERTEXT_DIR: path.join(tmpdir(), "no-such-kms-dir") }, reverse),
    ).rejects.toThrow(/holds none/);
  });

  it("starts in production only with every secret from KMS", async () => {
    const production = { NODE_ENV: "production" };
    await expect(loadKmsSecrets(production, reverse)).rejects.toThrow("SECRETS_KMS_KEY_NAME is required");
    const dir = secretsDir({ MEET_BOT_API_KEY: encrypt("k") });
    await expect(loadKmsSecrets({ ...production, SECRETS_KMS_KEY_NAME: KEY, KMS_CIPHERTEXT_DIR: dir }, reverse)).rejects.toThrow(
      "missing MEET_BOT_CALLBACK_KEY",
    );
  });

  it("names the secret KMS could not decrypt, without its value", async () => {
    const dir = secretsDir({ MEET_BOT_API_KEY: encrypt("secret-value") });
    const failing = vi.fn(async () => {
      throw new Error("PERMISSION_DENIED");
    });
    const error = await loadKmsSecrets({ SECRETS_KMS_KEY_NAME: KEY, KMS_CIPHERTEXT_DIR: dir }, failing).catch((e: Error) => e);
    expect(String(error)).toContain("KMS decryption failed for MEET_BOT_API_KEY: PERMISSION_DENIED");
    expect(String(error)).not.toContain("secret-value");
  });

  it("reads only non-empty files of the bot's own names", () => {
    const dir = secretsDir({ MEET_BOT_API_KEY: "  ", MEET_BOT_CALLBACK_KEY: "Y2VydA==" });
    expect(readCiphertexts(dir)).toEqual([["MEET_BOT_CALLBACK_KEY", "Y2VydA=="]]);
  });
});
