/**
 *
 * Human explanation of this file :
 *
 * what claw-auth needs back of an approved environment, and the vault has no field of its own for: the form's settings
 * (the approved request's view), and the name, size and checksum of each file (the files themselves come only with an
 * admin's passkey).
 *
 * claw-auth writes them as one member of the approval's `config`, next to the profile. So the admin's passkey covers
 * them with everything else, the vault keeps them with the row, and its summary gives them back.
 *
 * (xyne-claw-shared sandbox-env/environment-approval.ts puts it there.)
 *
 *   splitApprovedConfig(config) -> the profile alone, and the record (null when it isn't there or doesn't check)
 *
 * Every reader of a profile gets it without this member (sandbox-profile-store.ts): no run ever sees it.
 */
import { APPROVED_RECORD_MEMBER } from "xyne-claw-shared/sandbox-env/environment-approval";
import { z } from "zod";

const ApprovedFileSummary = z.strictObject({ path: z.string().min(1).max(512), sha256: z.string().regex(/^[0-9a-f]{64}$/), bytes: z.number().int().nonnegative() });
export type ApprovedFileSummary = z.infer<typeof ApprovedFileSummary>;

const ApprovedRecord = z.strictObject({
  /** The request's settings, as they were saved with the request. */
  fields: z.record(z.string(), z.unknown()),
  files: z.array(ApprovedFileSummary).min(1).max(100),
});
export type ApprovedRecord = z.infer<typeof ApprovedRecord>;

/** `config` without claw-auth's member, whatever is in it, and the record when it checks. */
export function splitApprovedConfig(config: unknown): { config: unknown; record: ApprovedRecord | null } {
  if (!config || typeof config !== "object" || Array.isArray(config)) return { config, record: null };
  const { [APPROVED_RECORD_MEMBER]: kept, ...profile } = config as Record<string, unknown>;
  const parsed = ApprovedRecord.safeParse(kept);
  return { config: profile, record: parsed.success ? parsed.data : null };
}
