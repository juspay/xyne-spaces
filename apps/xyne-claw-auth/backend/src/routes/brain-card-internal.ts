/**
 * Spaces → claw: post or update a person's brain card (lib/brain-card.ts).
 *
 * POST /internal/brain-card { spacesUserId, workspaceId, calls, files, building?, lastRun?,
 * gaveUp?, gaveUpCount?, countedAt? }, sent by the Spaces backend (services/brain/brainCard.ts) whenever
 * the person's brain items change (services/brain/brainCardStatus.ts says what each field means).
 * Mounted under requireSpacesService: the caller is the Spaces backend, proven by its signed
 * service assertion, which must sign the body too: it names whose card this is. Off (404) unless ENABLE_BRAIN_INGEST is on here too.
 */
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { guard } from "../acl/guard.js";
import { createLogger } from "../logger.js";
import { errMsg } from "../lib/errors.js";
import { signedBody } from "../lib/service-assertion.js";
import { BrainCardBusyError, brainCardEnabled, upsertBrainCard } from "../lib/brain-card.js";
import { ensureBrainAgentForWorkspace } from "../lib/provision-org-agents.js";

const log = createLogger("brain-card-internal");

const CardItem = z.object({
  name: z.string().max(300),
  state: z.enum(["waiting", "building", "done", "failed"]),
  error: z.string().max(500).optional(),
});

const BrainCardBody = z.object({
  spacesUserId: z.string().trim().min(1).max(128),
  workspaceId: z.string().trim().min(1).max(128),
  calls: z.number().int().min(0).max(1_000_000),
  files: z.number().int().min(0).max(1_000_000),
  building: z.array(CardItem).max(50).optional(),
  activity: z.string().max(80).optional(),
  progress: z.object({ done: z.number().int().min(0), total: z.number().int().min(0) }).optional(),
  etaSeconds: z.number().min(0).optional(),
  lastRun: z
    .object({
      built: z.number().int().min(0),
      failed: z.array(CardItem).max(50),
      stopped: z.boolean(),
      pagesCreated: z.number().int().min(0),
      pagesUpdated: z.number().int().min(0),
    })
    .optional(),
  gaveUp: z.array(z.object({ name: z.string().max(300), error: z.string().max(500) })).max(50).optional(),
  gaveUpCount: z.number().int().min(0).max(1_000_000).optional(),
  countedAt: z.number().int().positive().optional(),
});

export const brainCardInternalRouter = Router();

brainCardInternalRouter.post("/", guard({ who: ["service:xyne-spaces"] }), async (req: Request, res: Response) => {
  if (!brainCardEnabled()) {
    res.status(404).json({ success: false, error: "Not found" });
    return;
  }
  if (!signedBody(req)) {
    log.warn("[brain-card-internal] refused: the caller did not sign this body");
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }
  const body = BrainCardBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ success: false, error: "Invalid brain card request" });
    return;
  }
  try {
    // Nothing else creates the agent: Spaces no longer calls spaces-sync. An admin still adds it to the workspace.
    await ensureBrainAgentForWorkspace(body.data.workspaceId).catch((err) =>
      log.error(`[brain-card-internal] could not create the Brain agent workspace=${body.data.workspaceId}: ${errMsg(err)}`),
    );
    const result = await upsertBrainCard(body.data);
    if (result.status === "no-agent") {
      // The Brain agent isn't added to this workspace: nothing to post with.
      res.status(409).json({ success: false, error: "The Brain agent is not added to this workspace" });
      return;
    }
    res.json({ success: true, data: result });
  } catch (err) {
    if (err instanceof BrainCardBusyError) {
      res.status(409).json({ success: false, error: err.message });
      return;
    }
    log.error(`[brain-card-internal] could not post the brain card workspace=${body.data.workspaceId}: ${errMsg(err)}`);
    res.status(502).json({ success: false, error: "Could not post the brain card" });
  }
});
