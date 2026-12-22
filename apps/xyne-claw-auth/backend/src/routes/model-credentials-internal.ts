/**
 * POST /internal/model-credentials/store — the data plane hands back a model credential it
 * re-sealed after refreshing its OAuth token (it opens and refreshes them; claw-auth never
 * does). Body: { scope: { org, sub, agt?, path }, ciphertext, facts }, the vault's ciphertext sealed
 * under exactly that scope, and the non-secret facts the data plane read from it. The data plane
 * only: its service assertion.
 *
 * The scope names the row (lib/provider-credential-scope.ts): creds/user/<provider> (sub the user),
 * creds/agent/<provider> (sub "agent", agt the agent), creds/shared/<id> (sub its owner). The row
 * must exist, hold its own key (not a binding) and resolve to the very same scope, so a store can't
 * move a credential to another row. The ciphertext replaces `encryptedKey` (iv/authTag null).
 */
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { createLogger } from "../logger.js";
import { errMsg } from "../lib/errors.js";
import { requireService } from "../lib/service-assertion.js";
import { CredentialFacts } from "../lib/data-plane.js";
import { rowWriter } from "../lib/model-credential-rows.js";
import { guard } from "../acl/guard.js";

const log = createLogger("model-credentials-internal");

const ID = z.string().min(1).max(200);
const Body = z
  .object({
    scope: z.object({ org: ID, sub: ID, agt: ID.optional(), path: z.string().min(1).max(512) }).strict(),
    ciphertext: z.string().min(1).max(1024 * 1024),
    facts: CredentialFacts.catch({}),
  })
  .strict();
const router: Router = Router();

router.post("/store", requireService("xyne-claw-data-plane"), guard({ who: ["service:xyne-claw-data-plane"] }), async (req: Request, res: Response) => {
  const body = Body.safeParse(req.body ?? {});
  if (!body.success) {
    res.status(400).json({ success: false, error: "invalid-body" });
    return;
  }
  const { scope, ciphertext, facts } = body.data;
  try {
    const write = await rowWriter(scope);
    if (!write) {
      log.warn(`[model-credentials] store refused: no row for ${scope.path}`);
      res.status(404).json({ success: false, error: "no-such-credential" });
      return;
    }
    await write({ encryptedKey: ciphertext, iv: null, authTag: null, facts });
    log.info(`[model-credentials] stored refreshed ${scope.path}`);
    res.json({ success: true });
  } catch (err) {
    log.error(`[model-credentials] store ${scope.path}: ${errMsg(err)}`);
    res.status(500).json({ success: false, error: "Internal server error" });
  }
});

export const modelCredentialsInternalRouter = router;
