/**
 * What the runtime gets in place of a provider key: a handle to the stored credential
 * (provider-credential-vault.ts credentialHandle), shaped so its model client behaves as it
 * would with the real key. The data plane sends the real key, to the URL sealed with it.
 */
import { decodeJwt } from "jose";
import { z } from "zod";

/** Claim under which a Codex stand-in token carries the credential handle. */
const CREDENTIAL_REF_CLAIM = "xyne_cref";

/** What a Claude subscription stand-in starts with (pi-ai's anthropic.ts isOAuthToken looks for "sk-ant-oat"). */
const CLAUDE_STAND_IN_PREFIX = "sk-ant-oat01-xyne-";

/**
 * The runtime's Claude client (pi) treats a key as a subscription (OAuth) token only when it
 * looks like one, and only then sends the Claude Code headers and identity the subscription
 * needs. It gets a stand-in shaped like one that carries the credential handle, never the
 * token; the shim takes the handle back out and the data plane sends the real token.
 */
export function claudeStandIn(handle: string): string {
  return `${CLAUDE_STAND_IN_PREFIX}${handle}`;
}

/**
 * The runtime's Codex client reads the ChatGPT account id out of the OAuth token (a JWT
 * claim). It gets an unsigned stand-in with that claim and the credential handle, never
 * the token.
 */
export function codexStandIn(token: string, handle: string): string {
  const accountId = codexAccountId(token);
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  return [part({ alg: "none" }), part({ "https://api.openai.com/auth": { chatgpt_account_id: accountId ?? "" }, [CREDENTIAL_REF_CLAIM]: handle }), "x"].join(".");
}

const CodexClaims = z.object({ "https://api.openai.com/auth": z.object({ chatgpt_account_id: z.string() }) });

/** The ChatGPT account id in a Codex OAuth access token (a JWT claim). */
function codexAccountId(token: string): string | undefined {
  try {
    return CodexClaims.safeParse(decodeJwt(token)).data?.["https://api.openai.com/auth"].chatgpt_account_id;
  } catch {
    return undefined;
  }
}
