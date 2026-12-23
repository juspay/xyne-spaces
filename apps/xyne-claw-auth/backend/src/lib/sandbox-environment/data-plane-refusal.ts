/**
 *
 * Human explanation of this file :
 *
 * a refusal of the data plane's sandbox calls as a person sees it, in one place for every caller: what its code means,
 * the code, and that nothing changed. Never more of its answer.
 *
 *   refusalCode      -> the code in a refusal's reply ("profile-exists"), or "refused"
 *   dataPlaneRefusal -> the HttpError of a refusal, or null when it wasn't one: then the call failed, and who called
 *                       says so (502)
 *   onDataPlane      -> a call with both
 *
 * Rule used : a refusal is any 4xx.
 */
import { DataPlaneError } from "../data-plane.js";
import { HttpError } from "../http.js";

/** What a code means for the admin; any other code is shown as it is. */
const REFUSAL_TEXT: Readonly<Record<string, string>> = {
  "not-an-org-admin": "only an admin of your organization may do this",
  "self-approval": "the person who asked for this can't approve it; another admin of your organization must",
  "challenge-wrong-action": "the passkey was confirmed for something other than this; look at it again, then confirm with your passkey again",
  "profile-exists": "this name is already taken; ask again under another one",
  "template-exists": "another environment already uses the template this name gives; ask again under another name",
  "request-approved-otherwise": "this request was already approved with other settings or files",
  "org-token-exists": "another request already added the git token of an org in this one; reject this request and ask again, without a token for that org",
  "org-token-missing": "a git token this request needs is no longer kept; reject the request and ask again with the token",
  "org-token-typed-by-another": "a git token in this request was not typed by the person who asked; reject the request",
  "pending-token-changed": "a git token in this request can no longer be read; reject the request and ask again with the token",
  "org-token-changed": "a git token this request names is not the one that was typed for it; reject the request and ask again with the token",
  "admin-of-two-orgs": "you are an admin of more than one organization, so you can't enter a git token; an admin of only this one must",
  "person-not-vouched": "Spaces has not confirmed who you are to Claw yet; approve this browser again with your passkey, then try again",
  "ask-missing": "the person who asked did not sign this request, or it is no longer kept; reject the request and ask again",
  "asked-by-another": "this request was not asked for by the person it names; reject the request",
  "ask-changed": "this is not what the person who asked for it signed; reject the request and ask again",
  "needs-new-environment": "this change needs a new environment; reject the request and ask for one",
  "no-change": "this changes nothing; reject the request",
  "built-in-profile": "a built-in profile changes only in code (repo-configs.ts), by a reviewed change",
  "profile-changed": "the profile was changed after this was asked; reject the request and ask again from the profile as it is now",
  "stored-record-invalid": "the vault says this profile's record no longer checks, so it can't be changed",
  "not-found": "the vault has no such profile",
};

/**
 * The code of a data plane refusal: its reply's `error` is a code ("not-found"), or a code and what it means
 * ("profile-exists: an existing profile is never replaced"). Anything else is "refused".
 */
export function refusalCode(err: DataPlaneError): string {
  const code = /^([a-z0-9]+(?:-[a-z0-9]+)*)(?::|$)/.exec(err.reason ?? "")?.[1];
  return code && code.length <= 64 ? code : "refused";
}

export function dataPlaneRefusal(what: string, err: unknown): HttpError | null {
  if (!(err instanceof DataPlaneError)) return null;
  if (!(err.status >= 400 && err.status < 500)) return null;
  const code = refusalCode(err);
  const text = Object.hasOwn(REFUSAL_TEXT, code) ? REFUSAL_TEXT[code] : undefined;
  return new HttpError(err.status, `${what}: ${text ? `${text} (${code})` : `the data plane refused (${code})`}; nothing changed`, code);
}

/** Runs a data plane call; a refusal says what it means, and anything else only that it failed. Either way claw-auth changes nothing. */
export async function onDataPlane<T>(what: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    throw dataPlaneRefusal(what, err) ?? new HttpError(502, `${what}: the data plane could not be reached or failed; nothing changed`);
  }
}
