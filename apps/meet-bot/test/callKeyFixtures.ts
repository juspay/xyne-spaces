import { createCipheriv, createECDH, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from "node:crypto";

/** The backend's sealKeyForAgent: a derived key sealed to the bot's one-time X25519 key. */
export function sealLikeBackend(roomName: string, key: string, botPublicKeyB64: string) {
  const ephemeral = generateKeyPairSync("x25519");
  const shared = diffieHellman({
    privateKey: ephemeral.privateKey,
    publicKey: createPublicKey({ key: { kty: "OKP", crv: "X25519", x: Buffer.from(botPublicKeyB64, "base64").toString("base64url") }, format: "jwk" }),
  });
  const wrapKey = Buffer.from(hkdfSync("sha256", shared, Buffer.alloc(0), Buffer.from("xyne-agent-call-key:v1"), 32));
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", wrapKey, nonce);
  cipher.setAAD(Buffer.from(roomName, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(key, "utf8"), cipher.final(), cipher.getAuthTag()]);
  const x = ephemeral.publicKey.export({ format: "jwk" }).x as string;
  return { ephemeralPublicKey: Buffer.from(x, "base64url").toString("base64"), nonce: nonce.toString("base64"), ciphertext: ciphertext.toString("base64") };
}

/** A bot transit key pair and an encryption-service key, with the service's encryption to the bot. */
export function transitFixture(serverVersion = 1, clientVersion = 7) {
  const client = createECDH("prime256v1");
  client.generateKeys();
  const server = createECDH("prime256v1");
  server.generateKeys();
  const serverPoint = server.getPublicKey();
  return {
    clientKey: `${clientVersion}:${client.getPrivateKey("hex").padStart(64, "0")}`,
    serverKeys: `${serverVersion}:${serverPoint.toString("base64")}`,
    /** What the encryption service's transform-response sends to the bot. */
    encrypt(plaintext: string): string {
      const shared = server.computeSecret(client.getPublicKey());
      const key = Buffer.from(hkdfSync("sha256", shared, Buffer.concat([client.getPublicKey(), serverPoint]), Buffer.from("transit/v1"), 32));
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const sealed = Buffer.concat([iv, cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
      return `ENC:v1|tk-${serverVersion}|${sealed.toString("base64")}`;
    },
  };
}
