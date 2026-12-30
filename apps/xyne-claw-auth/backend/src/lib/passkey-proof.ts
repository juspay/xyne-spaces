import { z } from "zod";

const b64 = z.base64url();
/** A passkey's approval as the browser sends it: the data plane checks it and uses it once. */
export const PasskeyProof = z.object({ challenge: b64, assertion: z.object({ id: b64, clientDataJSON: b64, authenticatorData: b64, signature: b64 }) });
export type PasskeyProof = z.infer<typeof PasskeyProof>;
