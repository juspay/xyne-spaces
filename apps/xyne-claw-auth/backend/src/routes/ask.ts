/**
 * Small model tasks for a signed-in person: write an agent's prompt or output format, suggest its
 * tools, try a subagent's checks. The browser seals the words to the data plane's intake key and
 * signs them (xyne-claw-shared/browser transit.ts askClaw); the data plane asks the model and
 * seals the answer to that browser. claw-auth relays both unread, and adds the org's tool catalog
 * to suggest-tools.
 *
 *   GET  /ask/intake → { keyId, publicKey, org, user }: what the browser seals to
 *   POST /ask { task, input: { keyId, epk, sealed }, key: { id, publicKey }, deviceSignature }
 */
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { asyncHandler, badRequest, HttpError } from "../lib/http.js";
import { DeviceSignature, INTAKE_KEY_CHANGED, TransitKey } from "../lib/transit.js";
import { ASK_TASKS, askForBrowser, AskBox, DataPlaneError } from "../lib/data-plane.js";
import { errMsg } from "../lib/errors.js";
import { guard } from "../acl/guard.js";
import { member } from "../acl/policies/org.js";
import { cachedIntakeKey, forgetIntakeKey, textActor } from "./texts.js";
import { buildAvailableToolsCatalog } from "./tools.js";
import { createLogger } from "../logger.js";

const log = createLogger("ask");
const router = Router();

const AskBody = z.object({ task: z.enum(ASK_TASKS), input: AskBox, key: TransitKey, deviceSignature: DeviceSignature }).strict();

/** What the person reads for the data plane's reasons (plane/asks.rs); any other is REFUSED or NO_ANSWER. */
const SAID: Record<string, string> = {
  [INTAKE_KEY_CHANGED]: "The encryption key changed. Please try again.",
  "ask-input-invalid": "Something in this request is missing or not as expected. Check what you entered and try again.",
  "ask-questions-invalid": "One of the checks isn't complete. Look through them and try again.",
  "ask-image-invalid": "image must be a base64 png/jpeg/webp data URL under 8 MB",
  "ask-nothing-to-check": "paste some text or add a screenshot to try",
  "ask-too-large": "That is too long to send. Shorten it and try again.",
  "schema-invalid": "The generated schema is not a valid object schema. Try rephrasing the description.",
  "ask-rate-limited": "Too many requests in a minute. Wait a moment, then try again.",
  "ask-busy": "Your earlier request is still running. Try again when it is done.",
  "classifier-not-configured": "xor is not configured on this deployment",
  "model-not-configured": "The model is not configured on this deployment",
  "provider-timeout": "The model took too long to answer. Try again.",
  "device-unknown": "This browser's approval for Claw has ended. Try again to approve it with your passkey.",
};
const REFUSED = "This request could not be verified. Refresh this page and try again.";
const NO_ANSWER = "The model did not answer. Try again in a moment.";

function relayError(op: string, err: unknown): never {
  if (!(err instanceof DataPlaneError)) throw err;
  log.warn(`[ask/${op}] ${errMsg(err)}`);
  if (err.reason === INTAKE_KEY_CHANGED) forgetIntakeKey();
  throw new HttpError(err.status, SAID[err.reason ?? ""] ?? (err.status < 500 ? REFUSED : NO_ANSWER), err.reason);
}

/** Over the 120 characters the data plane shows the model (plane/asks.rs tools_message), so a big catalog stays under its limit. */
const MAX_DESCRIPTION_CHARS = 200;
// By code point: half a surrogate pair isn't valid JSON there.
const short = (description: string): string => [...description.trim()].slice(0, MAX_DESCRIPTION_CHARS).join("");

/** The org's tools as the model picks from them, without the fields it doesn't need. */
async function toolCatalog(orgId: string): Promise<Record<string, unknown>> {
  const { subagents, integrations } = await buildAvailableToolsCatalog(orgId);
  const tool = (t: { name: string; description: string; riskLevel: string }) => ({ name: t.name, description: short(t.description), riskLevel: t.riskLevel });
  return {
    subagents: subagents.map((s) => ({ name: s.name, description: short(s.description) })),
    integrations: integrations.map((i) => ({ slug: i.slug, label: i.label, readTools: i.readTools.map(tool), writeTools: i.writeTools.map(tool) })),
  };
}

router.get("/intake", guard({ who: ["user"], check: member }), asyncHandler(async (req: Request, res: Response) => {
  const { orgId, userId } = textActor(req);
  const key = await cachedIntakeKey().catch((err: unknown) => relayError("intake", err));
  res.json({ success: true, data: { ...key, org: orgId, user: userId } });
}));

router.post("/", guard({ who: ["user"], check: member }), asyncHandler(async (req: Request, res: Response) => {
  const actor = textActor(req);
  const body = AskBody.safeParse(req.body ?? {});
  if (!body.success) throw badRequest("task, input ({ keyId, epk, sealed }), key ({ id, publicKey }) and deviceSignature are required, and nothing else");
  const context = body.data.task === "suggest-tools" ? await toolCatalog(actor.orgId) : undefined;
  const answer = await askForBrowser(actor, { ...body.data, ...(context ? { context } : {}) }).catch((err: unknown) => relayError(body.data.task, err));
  res.json({ success: true, data: answer });
}));

export const askRouter = router;
