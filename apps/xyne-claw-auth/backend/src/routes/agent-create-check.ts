import { Router, type Request, type Response } from "express";
import { createAgentNotGranted, createAgentQueueError } from "../lib/agent-draft-card.js";
import { errMsg } from "../lib/errors.js";
import { createLogger } from "../logger.js";
import { guard } from "../acl/guard.js";
import { personInOrg } from "../acl/principal.js";

const log = createLogger("agent-create-check");

export const agentCreateCheckRouter = Router();

// Checked for the run's user in their org, from its token (requireAgentRun), never the body.
agentCreateCheckRouter.post("/check", guard({ who: ["run"] }), async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { params?: unknown };
  const person = personInOrg(req);
  const params =
    body.params && typeof body.params === "object" && !Array.isArray(body.params)
      ? (body.params as Record<string, unknown>)
      : null;

  if (!person || !params) {
    res.json({ success: true, known: false, error: null, notGranted: [] });
    return;
  }

  try {
    const error = await createAgentQueueError(params, person.orgId);
    const notGranted = error ? [] : await createAgentNotGranted(params, person.orgId, person.userId);
    res.json({ success: true, known: true, error, notGranted });
  } catch (err) {
    log.warn(`[agent-create-check] check failed: ${errMsg(err)}`);
    res.json({ success: true, known: false, error: null, notGranted: [] });
  }
});
