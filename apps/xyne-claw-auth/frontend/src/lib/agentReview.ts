/** What an admin's view of an agent shows of its config: the tools it holds by kind, and every other setting. */
export interface AgentReview {
  direct: string[];
  custom: string[];
  callableAgents: string[];
  subagents: string[];
  /** Every key not listed above, as JSON; undefined when there is none. */
  rest?: string;
}

const names = (v: unknown): string[] => (Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : []);

/** `config` split for review: a key this page doesn't know, or a list of another shape, is in `rest`. */
export function reviewOf(config: unknown): AgentReview {
  const { tools, ...others } = (config && typeof config === "object" ? config : {}) as Record<string, unknown>;
  const held = (tools && typeof tools === "object" && !Array.isArray(tools) ? tools : {}) as Record<string, unknown>;
  const shown = { direct: names(held["direct"]), custom: names(held["custom"]), callableAgents: names(held["callableAgents"]), subagents: names(held["subagents"]) };
  const otherTools = Object.entries(held).filter(([k, v]) => !(Object.hasOwn(shown, k) && Array.isArray(v) && shown[k as keyof typeof shown].length === v.length));
  const rest = { ...others, ...(held === tools || tools === undefined ? {} : { tools }), ...(otherTools.length ? { tools: Object.fromEntries(otherTools) } : {}) };
  return { ...shown, ...(Object.keys(rest).length ? { rest: JSON.stringify(rest, null, 2) } : {}) };
}
