/**
 * Our own tools that change something after the person approves a card, with their arguments that
 * are free text. The data plane seals those as the model writes them, by the same list fixed in
 * its code (private repo, apps/claw-encryption/src/plane/own_tools.rs): change both, that service
 * first. Names, slugs, tool ids and fixed choices aren't here: they are checked before the card
 * is shown.
 *
 * An approval card carries a sealed text as `sealed:r_…` (text-refs.ts): claw-auth turns the
 * markers into that when it signs the action (sealedCardParams), the person's browser opens them to
 * show the card, and claw-auth opens them to run the approved tool.
 */
import { isSealedText, refIdOf, sealedText } from "../text-refs.js";

const NEW_AGENT = ["/description", "/systemPrompt", "/summary"];
const EDITS = ["/promptEdits/*/oldText", "/promptEdits/*/newText"];

/** JSON pointers into each tool's arguments; `*` is every item. */
export const OWN_WRITE_TOOL_TEXT: Readonly<Record<string, readonly string[]>> = {
  "create-agent": NEW_AGENT,
  "propose-agent": NEW_AGENT,
  "update-agent": ["/description", "/systemPrompt", ...EDITS, "/summary"],
  "create-subagent": ["/description", "/systemPrompt", "/paramDescription", "/progressLabels/*"],
  "update-subagent": ["/description", "/systemPrompt", ...EDITS, "/paramDescription", "/summary"],
  "create-mcp": ["/description"],
  "create-skill": ["/description", "/content"],
  // Changes nothing itself: it proposes a version to the skill's owner, who reads its summary.
  "update-skill": ["/content", "/edits/*/oldText", "/edits/*/newText"],
  "fork-to-conversation": ["/summary"],
};

/** Our write tools whose arguments are names and ids only. */
export const OWN_WRITE_TOOLS_WITHOUT_TEXT: ReadonlySet<string> = new Set(["clone-agent", "publish-app"]);

/** Why the sign route refuses a call whose free text isn't sealed. */
export const OWN_WRITE_TOOL_UNAVAILABLE = "This tool isn't available yet. Try again after the next update.";

/** `value` with `fn` applied where `path` leads; `*` is every item of a list. */
function at(value: unknown, path: readonly string[], fn: (v: unknown) => unknown): unknown {
  const [key, ...rest] = path;
  if (key === undefined) return fn(value);
  if (Array.isArray(value)) return key === "*" ? value.map((v) => at(v, rest, fn)) : value;
  if (!value || typeof value !== "object") return value === undefined || value === null ? value : fn(value);
  return key in value ? { ...value, [key]: at((value as Record<string, unknown>)[key], rest, fn) } : value;
}

/** `params` of our tool `tool` as its card carries them; undefined when a free text in them isn't sealed. */
export function sealedCardParams(tool: string, params: Record<string, unknown>): Record<string, unknown> | undefined {
  let sealed = true;
  const card = (Object.hasOwn(OWN_WRITE_TOOL_TEXT, tool) ? OWN_WRITE_TOOL_TEXT[tool]! : []).reduce<unknown>(
    (out, pointer) =>
      at(out, pointer.slice(1).split("/"), (v) => {
        if (v === undefined || v === null || v === "" || isSealedText(v)) return v;
        const id = refIdOf(v);
        sealed &&= id !== undefined;
        return id ? sealedText(id) : v;
      }),
    params,
  );
  return sealed ? (card as Record<string, unknown>) : undefined;
}
