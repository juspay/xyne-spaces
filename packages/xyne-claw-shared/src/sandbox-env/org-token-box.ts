/**
 *
 * Human explanation of this file :
 *
 * the browser's end of a git org's token: it is encrypted here for the git gateway, which alone can open it. claw-auth,
 * the data plane and the vault only pass the box on.
 *
 *   parseOrgTokenPublicKey -> the gateway's public key as the dashboard's build has it (VITE_GIT_ORG_TOKEN_PUBLIC_KEY:
 *                             "<kid>:<SPKI DER, base64, one line>"), or null when it is empty or not such a key
 *   sealOrgToken           -> a typed token in its box, for one Claw org and one git org. Refuses a value that is not a
 *                             token of the git org's host: nothing between this browser and the gateway can check that
 *                             any more
 *
 * Why this is required : whoever can swap the public key can read the next token. So the key comes with the dashboard
 * itself, never from claw-auth and never from an answer claw-auth hands on.
 *
 * How: a new AES-256-GCM key encrypts the token, with the Claw org, the host and the git org as additional data, so the
 * box opens for no other git org, and for the same git org not for another Claw org; RSA-OAEP-SHA256 with the gateway's key (Cloud KMS, 3072 bits, no label) encrypts that AES key. The box's
 * shape is org-tokens.ts's isOrgTokenBox.
 *
 * Browser-safe: Web Crypto only.
 */
import { isOrgTokenBox, orgTokenValueProblem } from "./org-tokens.js";

export interface OrgTokenPublicKey {
  /** The version of the Cloud KMS key, so the gateway asks for the same one. */
  kid: string;
  spki: Uint8Array<ArrayBuffer>;
}

/** A 3072-bit RSA public key with the exponent 65537 has one DER form: these bytes, the modulus, these bytes. */
const SPKI_START = "308201a2300d06092a864886f70d01010105000382018f003082018a0282018100";
const SPKI_END = "0203010001";
const MODULUS_BYTES = 384;

const bytesOf = (hex: string): number[] => hex.match(/../g)!.map((pair) => Number.parseInt(pair, 16));

export function parseOrgTokenPublicKey(value: string): OrgTokenPublicKey | null {
  const [, kid, base64] = /^([0-9]{1,20}):([A-Za-z0-9+/]+={0,2})$/.exec(value) ?? [];
  if (kid === undefined || base64 === undefined || base64.length % 4 !== 0) return null;
  const spki = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const [start, end] = [bytesOf(SPKI_START), bytesOf(SPKI_END)];
  if (spki.length !== start.length + MODULUS_BYTES + end.length) return null;
  if (start.some((byte, index) => spki[index] !== byte) || end.some((byte, index) => spki[start.length + MODULUS_BYTES + index] !== byte)) return null;
  // the modulus has all its 3072 bits
  return spki[start.length]! >= 0x80 ? { kid, spki } : null;
}

const base64url = (bytes: ArrayBuffer | Uint8Array): string =>
  btoa(Array.from(new Uint8Array(bytes), (byte) => String.fromCharCode(byte)).join(""))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const CLAW_ORG_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * `token` in a box only the git gateway can open, for `clawOrg`'s use of `org` ("<host>/<org>"). An error never repeats
 * the token.
 */
export async function sealOrgToken(key: OrgTokenPublicKey, clawOrg: string, org: string, token: string): Promise<string> {
  // claw-auth's answer says it, so it may be no text at all
  if (typeof clawOrg !== "string" || !CLAW_ORG_RE.test(clawOrg)) throw new Error(`The token for ${org} was not encrypted: your organization's id is missing.`);
  const problem = orgTokenValueProblem(org, token);
  if (problem) throw new Error(`The token for ${org} ${problem}.`);
  const { subtle } = globalThis.crypto;
  const text = new TextEncoder();
  const gateway = await subtle.importKey("spki", key.spki, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
  // both new for every box
  const secret = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const aes = await subtle.importKey("raw", secret, "AES-GCM", false, ["encrypt"]);
  const ct = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: text.encode(`xyne-org-git-token/v2/${clawOrg}/${org}`) }, aes, text.encode(token));
  const wrapped = await subtle.encrypt({ name: "RSA-OAEP" }, gateway, secret);
  secret.fill(0);
  const box = `v2.${key.kid}.${base64url(wrapped)}.${base64url(iv)}.${base64url(ct)}`;
  if (!isOrgTokenBox(box)) throw new Error(`The token for ${org} could not be encrypted for the git gateway.`);
  return box;
}
