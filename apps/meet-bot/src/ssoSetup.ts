/**
 * Makes the certificate of the SSO signing key, and prints what to enter in the Google Admin console:
 *
 *   SSO_KMS_KEY_VERSION=projects/…/cryptoKeyVersions/1 pnpm --filter meet-bot sso:setup
 *   pnpm --filter meet-bot sso:setup      (on a laptop: makes a local key too)
 *
 * Only the certificate goes to Google. It is good for a year: run this again before it ends, and
 * upload the new one beside the old (a profile holds two). Never overwrites a certificate.
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { selfSigned } from "./certificate.js";
import { DEFAULT_SSO_DIR, DEFAULT_SSO_SIGN_IN_URL } from "./config.js";
import { kmsSigner, localSigner } from "./signer.js";

const VALID_DAYS = 365;
const version = process.env.SSO_KMS_KEY_VERSION?.trim();
const keyFile = path.join(DEFAULT_SSO_DIR, "idp-key.pem");
const certFile = path.join(DEFAULT_SSO_DIR, "idp-cert.pem");

if (existsSync(certFile)) {
  console.log(`Keeping the existing SSO certificate, ${certFile}. Move it away to make a new one.`);
} else {
  mkdirSync(DEFAULT_SSO_DIR, { recursive: true });
  if (!version && !existsSync(keyFile)) {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    writeFileSync(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
  }
  const kms = version ? await kmsSigner(version) : null;
  const local = kms ? null : readFileSync(keyFile, "utf8");
  const publicKey = kms ? await kms.publicKey() : createPublicKey(createPrivateKey(local!));
  writeFileSync(certFile, await selfSigned("Xyne Automatic SSO", publicKey, kms ?? localSigner(local!), VALID_DAYS), { flag: "wx" });
  console.log(`Made a new SSO certificate, ${certFile}, for ${version ?? keyFile}.`);
}

const cert = new X509Certificate(readFileSync(certFile, "utf8"));
const signInUrl = process.env.SSO_SIGN_IN_URL?.trim() || DEFAULT_SSO_SIGN_IN_URL;
const entityId = process.env.SSO_ENTITY_ID?.trim() || signInUrl;
const email = process.env.SSO_EMAIL?.trim() || "<the bot account, e.g. notetaker@your-domain>";

console.log(`
Google Admin console (admin.google.com), as a super admin:

1. Directory > Users: add the bot account ${email}, named "Xyne Automatic".
   Put it in an organizational unit (or group) of its own, e.g. "Meet bots".

2. Security > Authentication > SSO with third-party IdP > Add SAML profile:
     Name                         Xyne Automatic
     IDP entity ID                ${entityId}
     Sign-in page URL             ${signInUrl}
     Verification certificate     upload ${certFile}
   Leave "Use a domain specific issuer" off. Save.

3. Same page > Manage SSO profile assignments: choose ONLY the bot's
   organizational unit or group, and assign it the "Xyne Automatic" profile.
   (Assigning it to everyone would send all of your users to the bot's sign-in.)

4. Security > Authentication > Login challenges > Post-SSO verification, for the
   bot's organizational unit: "Logins using SSO profiles are not subject to
   additional verification checks". Otherwise Google may ask the bot to verify.

Then in apps/meet-bot/.env:
     SSO_EMAIL=${email}
     SSO_GOOGLE_ENTITY_ID=<the profile's "Entity ID", https://accounts.google.com/samlrp/...>
     SSO_GOOGLE_ACS_URL=<the profile's "ACS URL", https://accounts.google.com/samlrp/.../acs>
and check it:  pnpm --filter meet-bot sso:check

Certificate: ${cert.subject.replace(/\n/g, ", ")}, valid until ${cert.validTo}
SHA-256 fingerprint: ${cert.fingerprint256}
${version ? "The key stays in Cloud KMS: whoever may sign with it can sign in as the bot." : `Keep ${keyFile} secret: whoever has it can sign in as the bot.`}
`);
