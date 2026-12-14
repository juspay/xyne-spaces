/**
 * Eval-side provider helpers: the Copilot sentinel the eval model dropdowns use. claw-auth
 * never opens a stored key, so judging on a person's Copilot connection is unavailable.
 */

/** Sentinel the eval UI uses for "the user's Copilot connection with their
 *  configured model" in model dropdowns (extraction / judging). */
export const COPILOT_MODEL_SENTINEL = "prov:copilot";

/** Judging on the user's Copilot connection would need claw-auth to hold their Copilot token,
 *  and claw-auth never opens a stored key (the data plane does). Unavailable: always null, so a
 *  Copilot judge fails with a clear message; pick another judge model. */
export async function getUserCopilotConfig(_userId: string): Promise<{ token: string; model: string } | null> {
  return null;
}
