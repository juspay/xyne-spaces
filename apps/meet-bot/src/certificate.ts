import { randomBytes, type KeyObject } from "node:crypto";
import type { Signer } from "./signer.js";

/**
 * A self-signed certificate for the SSO key, for Google's SSO profile. Made here because the key can
 * be in Cloud KMS, which signs but makes no certificates. X.509 v3, RSA with SHA-256.
 */
export async function selfSigned(name: string, publicKey: KeyObject, signer: Signer, days: number, now = new Date()): Promise<string> {
  const algorithm = seq(oid("2a864886f70d01010b"), der(0x05));
  const subject = seq(der(0x31, seq(oid("550403"), der(0x0c, Buffer.from(name)))));
  const until = new Date(now.getTime() + days * 86_400_000);
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x40; // positive, and never with a needless leading zero
  const body = seq(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    algorithm,
    subject,
    seq(utcTime(now), utcTime(until)),
    subject,
    publicKey.export({ type: "spki", format: "der" }),
  );
  const signature = der(0x03, Buffer.from([0]), await signer.sign(body));
  const lines = seq(body, algorithm, signature).toString("base64").match(/.{1,64}/g)!;
  return ["-----BEGIN CERTIFICATE-----", ...lines, "-----END CERTIFICATE-----", ""].join("\n");
}

function der(tag: number, ...parts: Buffer[]): Buffer {
  const value = Buffer.concat(parts);
  const size = value.length;
  const length = size < 0x80 ? [size] : size < 0x100 ? [0x81, size] : [0x82, size >> 8, size & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), value]);
}

const seq = (...parts: Buffer[]) => der(0x30, ...parts);
const oid = (hex: string) => der(0x06, Buffer.from(hex, "hex"));
/** YYMMDDHHMMSSZ, which X.509 uses until 2049. */
const utcTime = (at: Date) => der(0x17, Buffer.from(`${at.toISOString().slice(2, 19).replace(/[-:T]/g, "")}Z`));
