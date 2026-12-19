import { constants, createDecipheriv, createHash, generateKeyPairSync, privateDecrypt, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseOrgTokenPublicKey, sealOrgToken } from "./org-token-box.js";
import { isOrgTokenBox, isOrgTokenBoxHash } from "./org-tokens.js";

/** TEST ONLY: made new for every run. The real one never leaves Cloud KMS. */
const gateway = generateKeyPairSync("rsa", { modulusLength: 3072 });
const spki = (key: KeyObject): string => key.export({ type: "spki", format: "der" }).toString("base64");
const KEY = parseOrgTokenPublicKey(`7:${spki(gateway.publicKey)}`)!;
/** TEST ONLY: shaped like a fine-grained GitHub token, made up here. */
const TOKEN = `github_pat_${"TESTONLY".repeat(4)}`;

/** Who types: their Spaces member id. */
const PERSON = "om-user-1";
const seal = (clawOrg: string, org: string, token: string, person = PERSON): Promise<string> => sealOrgToken(KEY, { clawOrg, org, person }, token);

/** The gateway's end (git-gateway org-token-box.ts): RSA-OAEP-SHA256 with no label, then AES-256-GCM with the orgs and the person as AAD. */
function open(box: string, org: string, clawOrg = "org-a", person = PERSON): string {
  const [, , wrapped, iv, ct] = box.split(".").map((part) => Buffer.from(part, "base64url")) as Buffer[];
  const key = privateDecrypt({ key: gateway.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, wrapped!);
  const decipher = createDecipheriv("aes-256-gcm", key, iv!, { authTagLength: 16 });
  decipher.setAAD(Buffer.from(`xyne-org-git-token/v2/${clawOrg}/${org}/${person}`, "utf8"));
  decipher.setAuthTag(ct!.subarray(-16));
  return Buffer.concat([decipher.update(ct!.subarray(0, -16)), decipher.final()]).toString("utf8");
}

describe("a git org's token, encrypted for the git gateway", () => {
  it("is a box only the gateway's key opens, for exactly that host and org, and says which key version", async () => {
    const box = await seal("org-a", "github.com/acme", TOKEN);
    expect([isOrgTokenBox(box), box.startsWith("v2.7."), box.includes(TOKEN)]).toEqual([true, true, false]);
    expect(open(box, "github.com/acme")).toBe(TOKEN);
    for (const org of ["github.com/acme2", "git.example.net/acme", "github.com/ACME"]) expect(() => open(box, org), org).toThrow();
    const bitbucket = "TESTONLY".repeat(64);
    expect(open(await seal("org-a", "git.example.net/proj", bitbucket), "git.example.net/proj")).toBe(bitbucket);
  });

  it("opens for the Claw org it was typed for only, and is made for none without its id", async () => {
    const box = await seal("org-a", "github.com/acme", TOKEN);
    for (const clawOrg of ["org-b", "org-a/github.com", "", "ORG-A"]) expect(() => open(box, "github.com/acme", clawOrg), clawOrg).toThrow();
    for (const clawOrg of ["", "org a", "org/a", "org.a", "a".repeat(65), undefined as unknown as string]) {
      const error = await seal(clawOrg, "github.com/acme", TOKEN).then(() => null, (err: Error) => err.message);
      expect(error, String(clawOrg)).toBe("The token for github.com/acme was not encrypted: your organization's id is missing.");
    }
  });

  it("opens for the person who typed it only, and is made for nobody while the page doesn't know who that is", async () => {
    const box = await seal("org-a", "github.com/acme", TOKEN);
    for (const person of ["om-user-2", "", "OM-USER-1"]) expect(() => open(box, "github.com/acme", "org-a", person), person).toThrow();
    for (const person of ["", "om user", "om/user", "a".repeat(65), undefined, null]) {
      const error = await sealOrgToken(KEY, { clawOrg: "org-a", org: "github.com/acme", person: person as string }, TOKEN).then(() => null, (err: Error) => err.message);
      expect(error, String(person)).toContain("doesn't know yet who is signed in");
      expect(error).not.toContain(TOKEN);
    }
  });

  it("is another box every time, for the same token too", async () => {
    const boxes = await Promise.all([1, 2].map(() => seal("org-a", "github.com/acme", TOKEN)));
    for (const part of [2, 3, 4]) expect(boxes[0]!.split(".")[part]).not.toBe(boxes[1]!.split(".")[part]);
  });

  it("refuses a value that is not the host's token before anything is encrypted, and never repeats it", async () => {
    for (const [org, value] of [
      ["github.com/acme", `ghp_${"TESTONLY".repeat(5)}`],
      ["github.com/acme", `${TOKEN}\n`],
      ["github.com/acme", ""],
      ["git.example.net/proj", "TEST ONLY with spaces"],
    ] as const) {
      const error = await seal("org-a", org, value).then(() => null, (err: Error) => err.message);
      expect(error).toContain(`The token for ${org} must be`);
      if (value) expect(error).not.toContain(value.trim());
    }
  });
});

describe("the gateway's public key in the dashboard's build", () => {
  const good = spki(gateway.publicKey);

  it("is <kid>:<SPKI DER in base64>, a 3072-bit RSA key", () => {
    expect(KEY.kid).toBe("7");
    expect(Buffer.from(KEY.spki).toString("base64")).toBe(good);
    expect(parseOrgTokenPublicKey(`${"9".repeat(20)}:${good}`)?.kid).toBe("9".repeat(20));
  });

  it("anything else is no key: then no token can be typed", () => {
    const other = (bits: number, publicExponent = 65537): string => spki(generateKeyPairSync("rsa", { modulusLength: bits, publicExponent }).publicKey);
    const bent = (at: number): string => {
      const der = Buffer.from(good, "base64");
      der[at] = der[at]! ^ 0x80;
      return der.toString("base64");
    };
    for (const [what, value] of [
      ["nothing", ""],
      ["no kid", good],
      ["an empty kid", `:${good}`],
      ["a kid that is not digits", `1a:${good}`],
      ["a path as the kid", `1/../2:${good}`],
      ["a long kid", `${"9".repeat(21)}:${good}`],
      ["PEM", `1:-----BEGIN PUBLIC KEY-----${good}-----END PUBLIC KEY-----`],
      ["two lines", `1:${good.slice(0, 64)}\n${good.slice(64)}`],
      ["a line end", `1:${good}\n`],
      ["cut short", `1:${good.slice(0, -4)}`],
      ["base64 that does not add up", `1:${good.slice(0, -1)}`],
      ["a 2048-bit key", `1:${other(2048)}`],
      ["a 4096-bit key", `1:${other(4096)}`],
      ["another exponent", `1:${other(3072, 3)}`],
      ["another algorithm", `1:${bent(12)}`],
      ["a modulus without its top bit", `1:${bent(33)}`],
      ["an elliptic-curve key", `1:${spki(generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey)}`],
      ["the private key", `1:${gateway.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64")}`],
    ] as const) {
      expect(parseOrgTokenPublicKey(value), what).toBeNull();
    }
  });
});

// the same cases as the vault's own test (claw-encryption org_tokens.rs, "boxes")
describe("a box's shape", () => {
  const part = (bytes: number): string => Buffer.alloc(bytes, 7).toString("base64url");
  const made = (kid: string, wrapped: number, iv: number, ct: number): string => `v2.${kid}.${part(wrapped)}.${part(iv)}.${part(ct)}`;
  const good = made("1", 384, 12, 60);

  it("takes a box of every length there is", () => {
    for (const box of [made("1", 384, 12, 17), made("12", 384, 12, 18), made("9".repeat(20), 384, 12, 60), made("1", 384, 12, 1024)]) expect(isOrgTokenBox(box), box.slice(0, 30)).toBe(true);
  });

  it("refuses anything else, and another spelling of the same bytes", () => {
    for (const [what, box] of [
      ["nothing", ""],
      ["no text", undefined],
      ["a token", TOKEN],
      ["no kid", made("", 384, 12, 60)],
      ["a kid that isn't digits", made("1a", 384, 12, 60)],
      ["a path as the kid", made("1/../2", 384, 12, 60)],
      ["a long kid", made("9".repeat(21), 384, 12, 60)],
      ["a short wrapped key", made("1", 383, 12, 60)],
      ["a long wrapped key", made("1", 385, 12, 60)],
      ["a 2048-bit key's", made("1", 256, 12, 60)],
      ["a short iv", made("1", 384, 11, 60)],
      ["a long iv", made("1", 384, 13, 60)],
      ["only a tag", made("1", 384, 12, 16)],
      ["over 1024 bytes", made("1", 384, 12, 1025)],
      ["version 1", good.replace("v2", "v1")],
      ["a part more", `${good}.AA`],
      ["a part less", good.slice(0, good.lastIndexOf("."))],
      ["padded", `${good}=`],
      ["a space", `${good} `],
      ["a newline", `${good}\n`],
      ["plain base64", good.replace("BwcH", "B+cH")],
      ["a length no bytes have", `${made("1", 384, 12, 60)}A`],
      // 17 bytes end in a character with 2 unused bits, 19 in one with 4: only the ones with zeros are a box
      ["2 unused bits set", `${made("1", 384, 12, 17).slice(0, -1)}d`],
      ["4 unused bits set", `${made("1", 384, 12, 19).slice(0, -1)}x`],
    ] as const) {
      expect(isOrgTokenBox(box), what).toBe(false);
    }
  });

  it("a box's hash is SHA-256 in lower-case hex", () => {
    const hash = createHash("sha256").update(good, "utf8").digest("hex");
    expect(isOrgTokenBoxHash(hash)).toBe(true);
    for (const other of ["", hash.slice(1), `${hash}0`, hash.toUpperCase().replace(/^\d*$/, "A"), "g".repeat(64), `${hash}\n`, 7]) expect(isOrgTokenBoxHash(other), String(other)).toBe(false);
  });
});
