/**
 * A sandbox tool call the runtime carries but can't read: how every run's sandbox tools work.
 *
 * What the model writes in these tools reaches the runtime as reference markers. The data plane
 * checks the call and seals it to the sandbox router; the runtime posts it to the router and gives
 * the sealed answer back to the data plane, which returns the result as references. The tool itself
 * runs in the sandbox (claw-deployments/kata-infra/agent-workspace/src/tools.ts).
 *
 * The data plane needs the router's public key, and the router its private key and the data
 * plane's public one: what the model writes has no plain way into a sandbox.
 */

import type { SealedSandboxCall } from "xyne-claw-shared";
import { finishSandboxCall, prepareSandboxCall, sealArgsFor, ToolCallRefused, type DataPlaneRun } from "./data-plane.js";
import { dataPlaneResultText, TOOL_RESULT_INLINE_CAP_BYTES, TOOL_RESULT_PREVIEW_BYTES } from "./tool-output.js";

const text = { type: "string" };
/** The arguments the model writes text in, by tool; the data plane's TOOLS names the same ones. */
const SEALED_ARGS: Record<string, Record<string, unknown>> = {
  "sandbox-run": { cmd: text },
  "sandbox-run-detached": { cmd: text },
  "sandbox-poll-job": {},
  "sandbox-read-file": { path: text },
  "sandbox-write-file": { path: text, content: text },
  "sandbox-edit-file": { path: text, oldString: text, newString: text },
  "sandbox-deliver-files": { paths: { type: "array", items: text } },
};

const REFUSED: Record<string, string> = {
  "sandbox-held": "this sandbox belongs to another conversation.",
  "call-too-large": "that is too long for one call. Write it in parts.",
  "not-the-models-text": "the call could not be verified. Call the tool again with its arguments written out.",
};
const FAILED: Record<string, string> = {
  "output-too-large": "the result is too large. Write it to a file and read the part you need.",
  "sandbox-outdated": "this sandbox is from an older image. Call sandbox-destroy, then set it up again.",
  "sandbox-error": "the sandbox could not run the call.",
};

/** Seal what the model writes in the sandbox tools among `slugs`, and return how they are called; undefined with none. */
export function sealedSandboxCalls(run: DataPlaneRun, slugs: string[]): SealedSandboxCall | undefined {
  const used = slugs.filter((slug) => Object.hasOwn(SEALED_ARGS, slug));
  if (used.length === 0) return undefined;
  for (const slug of used) sealArgsFor(slug, { type: "object", properties: SEALED_ARGS[slug] });
  return async ({ target, tool, args, timeoutMs, offset, limit, send }) => {
    const sandbox = { sandbox: target.sandboxId, namespace: target.namespace };
    try {
      const call = await prepareSandboxCall(run, {
        ...sandbox,
        tool,
        args,
        timeoutSeconds: Math.max(1, Math.ceil(timeoutMs / 1000)),
        readOnly: target.readOnly,
        shared: target.shared,
      });
      if ("refused" in call) return { refused: call.refused };
      const answer = await send(call.call);
      const done = await finishSandboxCall(run, {
        ...sandbox,
        id: call.id,
        answer,
        cap: TOOL_RESULT_INLINE_CAP_BYTES,
        previewBytes: TOOL_RESULT_PREVIEW_BYTES,
        ...(offset ? { offset } : {}),
        ...(limit ? { limit } : {}),
      });
      if (done.error === "timeout") return { timedOut: true };
      if (done.error) return { refused: `Error: ${FAILED[done.error]}` };
      return {
        text: await dataPlaneResultText("", "sandbox", `sandbox-${tool}`, done),
        failed: done.failed === true,
        ...(done.image ? { image: { data: done.image.ref.marker, mimeType: done.image.mimeType } } : {}),
        ...(done.attachment ? { attachment: done.attachment } : {}),
      };
    } catch (err) {
      if (err instanceof ToolCallRefused) return { refused: `Error: ${REFUSED[err.message] ?? err.message}` };
      throw err;
    }
  };
}
