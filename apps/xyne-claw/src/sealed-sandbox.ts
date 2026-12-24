/**
 * A sandbox tool call the runtime carries but can't read: how a run's command, job, file, git-read
 * and browser tools (SEALED_ARGS) work. Repo setup and the runtime's own commands still go plain.
 *
 * What the model writes in these tools reaches the runtime as reference markers. The data plane
 * checks the call and seals it to the sandbox router; the runtime posts it to the router and gives
 * the sealed answer back to the data plane, which returns the result as references. The tool itself
 * runs in the sandbox (claw-deployments/kata-infra/agent-workspace/src/tools.ts); for git-read
 * and the browser, that is its `run` with a command the data plane wrote.
 *
 * The data plane needs the router's public key, and the router its private key and the data
 * plane's public one.
 */

import { SANDBOX_PW_TOOLS, type SealedSandboxCall } from "xyne-claw-shared";
import { errorText, finishSandboxCall, prepareSandboxCall, receiveSandboxFile, sealArgsFor, ToolCallRefused, type DataPlaneRun } from "./data-plane.js";
import { createLogger } from "./logger.js";
import { dataPlaneResultText, TOOL_RESULT_INLINE_CAP_BYTES, TOOL_RESULT_PREVIEW_BYTES } from "./tool-output.js";

const log = createLogger("sealed-sandbox");
/** For a file sent as records: as long as the router gives a call (sealed_calls.py). */
const FILE_TIMEOUT_MS = 300_000;

const text = { type: "string" };
/** The arguments the model writes text in, by tool; the data plane's sandbox_tools.rs names the same ones. */
const SEALED_ARGS: Record<string, Record<string, unknown>> = {
  "sandbox-run": { cmd: text },
  "sandbox-run-detached": { cmd: text },
  "sandbox-poll-job": {},
  "sandbox-read-file": { path: text },
  "sandbox-write-file": { path: text, content: text },
  "sandbox-edit-file": { path: text, oldString: text, newString: text },
  "sandbox-deliver-files": { paths: { type: "array", items: text } },
  "git-read": { args: text },
  ...Object.fromEntries(SANDBOX_PW_TOOLS.map((tool) => [tool.slug, tool.inputSchema["properties"] as Record<string, unknown>])),
};

/** Calls that change nothing, so may be made again. */
const ONLY_READS = new Set(["read", "deliver", "job", "git", "browser-snapshot", "browser-screenshot", "browser-console-messages", "browser-network-requests"]);

const REFUSED: Record<string, string> = {
  ...Object.fromEntries(["file-incomplete", "file-stalled", "file-malformed", "file-does-not-open"].map((e) => [e, "the file could not be sent whole. Try again."])),
  "sandbox-held": "this sandbox belongs to another conversation.",
  "call-too-large": "that is too long for one call. Write it in parts.",
  "not-the-models-text": "the call could not be verified. Call the tool again with its arguments written out.",
};
const MAY_HAVE_RUN = "The call may have run: check what it did before you repeat it.";
/** As fetch says a connection broke after it was made. */
const CONNECTION_LOST = /fetch failed|terminated|socket hang up|ECONNRESET/i;
const FAILED: Record<string, string> = {
  "output-too-large": "the result is too large. Write it to a file and read the part you need.",
  "sandbox-outdated": "this sandbox is from an older image. Call sandbox-destroy, then set it up again.",
  "sandbox-error": `the sandbox gave no result. ${MAY_HAVE_RUN}`,
};

/** For a sandbox the agent can't replace. */
const SHARED_OUTDATED = "this shared sandbox is from an older image, and only an operator can replace it. Tell the user.";

/** Seal what the model writes in the sandbox tools among `slugs`, and return how they are called; undefined with none. */
export function sealedSandboxCalls(run: DataPlaneRun, slugs: string[]): SealedSandboxCall | undefined {
  const used = slugs.filter((slug) => Object.hasOwn(SEALED_ARGS, slug));
  if (used.length === 0) return undefined;
  for (const slug of used) sealArgsFor(slug, { type: "object", properties: SEALED_ARGS[slug] });
  return async ({ target, tool, args, timeoutMs, send, sendFile }) => {
    const sandbox = { sandbox: target.sandboxId, namespace: target.namespace };
    const shown = { cap: TOOL_RESULT_INLINE_CAP_BYTES, previewBytes: TOOL_RESULT_PREVIEW_BYTES };
    const prepare = (name: string, ms: number) => prepareSandboxCall(run, {
      ...sandbox,
      tool: name,
      args,
      timeoutSeconds: Math.max(1, Math.ceil(ms / 1000)),
      readOnly: target.readOnly,
      shared: target.shared,
    });
    /** The file `args` names, from the router to the data plane; once more when it breaks off. */
    const passFile = async (again = true): Promise<Awaited<ReturnType<typeof receiveSandboxFile>> | { refused: string }> => {
      const call = await prepare("stream", FILE_TIMEOUT_MS);
      if ("refused" in call) return call;
      // Read here, not by the upload: a stream an upload holds can't be cancelled.
      const records = (await sendFile(call.call, FILE_TIMEOUT_MS)).getReader();
      const upload = new ReadableStream<Uint8Array>({
        pull: async (to) => {
          const { done, value } = await records.read();
          if (done) to.close();
          else to.enqueue(value);
        },
        cancel: (why) => records.cancel(why),
      });
      try {
        return await receiveSandboxFile(run, { ...sandbox, id: call.id, ...shown }, upload, FILE_TIMEOUT_MS + 15_000);
      } catch (err) {
        void records.cancel().catch(() => undefined);
        if (!again) throw err;
        log.warn(`file broke off, sent again: ${errorText(err)}`);
        return passFile(false);
      }
    };
    /** The sandbox may have done something that can't be repeated. */
    let sent = false;
    try {
      const call = await prepare(tool, timeoutMs).catch((err: unknown) => {
        if (err instanceof ToolCallRefused) throw err;
        log.warn(`${tool} not prepared: ${errorText(err)}`);
        return { refused: "Error: the call could not be prepared, so nothing ran. Try again." };
      });
      if ("refused" in call) return { refused: call.refused };
      sent = !ONLY_READS.has(tool);
      const answer = await send(call.call);
      // The tool has run: asking for its result again doesn't run it again.
      const finish = () => finishSandboxCall(run, {
        ...sandbox,
        id: call.id,
        answer,
        ...shown,
      });
      const finished = await finish().catch((err: unknown) => {
        if (err instanceof ToolCallRefused && err.status < 500) throw err;
        return finish();
      }).catch((err: unknown) => {
        log.warn(`${tool} ran, result not opened: ${errorText(err)}`);
        return undefined;
      });
      const done = finished?.stream ? await passFile() : finished;
      if (done && "refused" in done) return { refused: done.refused };
      if (!done) return { refused: "Error: the call ran, but its result could not be fetched. Check what it did before you repeat it." };
      if (done.error === "timeout") return { timedOut: true };
      if (done.error) return { refused: `Error: ${done.error === "sandbox-outdated" && target.shared ? SHARED_OUTDATED : FAILED[done.error]}` };
      if (tool === "deliver" && !done.failed && !done.attachment) return { refused: "Error: the file did not arrive. Try again." };
      const shownText = await dataPlaneResultText("", "sandbox", `sandbox-${tool}`, done).catch((err: unknown) => {
        log.warn(`${tool} ran, result not saved: ${errorText(err)}`);
        return `${done.spilled?.preview.marker ?? ""}\n\n[The call ran. This is the start of its result: the whole could not be saved.]`;
      });
      return {
        text: shownText,
        failed: done.failed === true,
        ...(done.image ? { image: { data: done.image.ref.marker, mimeType: done.image.mimeType } } : {}),
        ...(done.attachment ? { attachment: done.attachment } : {}),
      };
    } catch (err) {
      if (err instanceof ToolCallRefused) return { refused: `Error: ${REFUSED[err.message] ?? err.message}${sent ? ` ${MAY_HAVE_RUN}` : ""}` };
      if (sent && err instanceof Error && CONNECTION_LOST.test(err.message)) return { refused: `Error: the connection to the sandbox was lost. ${MAY_HAVE_RUN}` };
      throw err;
    }
  };
}
