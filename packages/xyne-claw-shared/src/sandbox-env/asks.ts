/**
 *
 * Human explanation of this file :
 *
 * what the person who asks for a new environment, or for a change of a profile, signs with their device. The data plane
 * keeps it with the request, and takes an approval only when the person it names as the one who asked has signed exactly
 * this. So claw-auth can't name somebody else as the one who asked (and let one admin approve their own request), and
 * can't change what was asked for.
 *
 *   SANDBOX_ASK_OP      -> what that device signature is for (its op): this, and nothing else
 *   sandboxAskPath      -> the path it names: this environment (or the profile's key) and this request, nothing else
 *   environmentAskHash  -> the hash of all of a new environment's request: its settings and the profile its runs read,
 *                          made from the form alone. Without the generated files: claw-auth makes them from the request
 *                          and the platform's values, so this browser hasn't got them. The approver's has, and shows them
 *   profileEditAskHash  -> the hash of a change of a profile: the profile it starts from and the whole profile after it
 *
 * The data plane works both out again from the approval (sandbox_settings.rs approval_ask_hash, profile_edit.rs
 * edit_ask_hash). A request that only replaces a git org's token needs none of this: the token's own box is signed.
 *
 * Browser-safe: no Node imports.
 *
 * Rule used : canonical JSON (mcp/canonical-json), SHA-256 as lower-case hex.
 */
import { canonicalJson, sha256Hex } from "../mcp/canonical-json.js";
import { environmentRequest } from "./environment-approval.js";
import { profileEditMembers, type SandboxProfileEdit } from "./passkey-actions.js";

export const SANDBOX_ASK_OP = "sandbox-ask";

export function sandboxAskPath(environment: string, requestId: string): string {
  return `${SANDBOX_ASK_OP}/${environment}/${requestId}`;
}

/** `fields`: exactly as they will be saved, with the orgs whose token comes with the request. Throws for fields that are not a request's. */
export async function environmentAskHash(request: { requestId: string; fields: unknown }): Promise<string> {
  return sha256Hex(canonicalJson(environmentRequest(request)));
}

export async function profileEditAskHash(edit: Omit<SandboxProfileEdit, "requestedBy">): Promise<string> {
  return sha256Hex(canonicalJson(profileEditMembers(edit)));
}
