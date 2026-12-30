/**
 * What `Agent.config` may hold. SETTINGS is the one list: a setting that isn't in it, at any depth,
 * is refused by name. Its texts are markers by the time they get here (lib/agent-config-texts.ts);
 * a json output format's schema and template and the proactivity texts stay readable.
 * A new setting is added here first.
 *
 * modelSettings, fastModeProfile and outputFormat also have their values checked, because a bad one
 * breaks every run of the agent at the API-call layer (see xyne-claw/src/agent-model-settings.ts,
 * which mirrors the clamps). An outputFormat's schema becomes the input schema of the runtime's
 * `submit-result` tool.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";

// The first Claw web keeps single values as strings.
const FLAG = z.union([z.boolean(), z.enum(["true", "false"])]);
const NUMBER = z.union([z.number(), z.string().regex(/^\d+(\.\d+)?$/)]);
/** An id, a slug, a tool or model name. */
const NAME = z.string().max(200);
const NAMES = z.array(NAME).max(2000);
/** A stored text's marker, or empty. */
const TEXT = z.string();
const ENTRY_ID = NAME.optional();
/** Checked by its own function below. */
const CHECKED = z.unknown();

/** What happens when a run fails; also a person's own chain settings for an agent. */
const CHAIN = z.strictObject({ onFailure: z.strictObject({ triggerAgent: NAME.nullish(), escalate: FLAG.optional() }).optional() });

const SETTINGS = z.strictObject({
  /** The state of the config (lib/agent-config.ts). */
  revision: NAME,
  // Tools
  tools: z.strictObject({ subagents: NAMES, direct: NAMES, custom: NAMES, callableAgents: NAMES, gateway: NAMES, openPalette: NAME }).partial(),
  toolPermissions: z.record(NAME, z.enum(["allow", "ask", "deny"])),
  subagentSkills: z.record(NAME, NAMES),
  skillTriggers: z.array(z.strictObject({ id: ENTRY_ID, toolName: NAME, skillSlug: NAME, when: z.enum(["before", "after"]), prompt: TEXT.optional() })),
  maxDelegationsPerRun: NUMBER,
  activeToolCap: NUMBER,
  agentAuthoring: FLAG,
  surfaceDefaults: FLAG,
  // Behaviour
  promptInjections: z.array(z.strictObject({ id: ENTRY_ID, label: TEXT.optional(), content: TEXT.optional(), enabled: FLAG.optional() })),
  outputFormat: CHECKED,
  planMode: FLAG,
  planModePrompt: TEXT,
  planTracking: z.union([FLAG, z.literal("always")]),
  postTodos: FLAG,
  verifyResponses: FLAG,
  verifyResponseCriteria: TEXT,
  citationReflection: FLAG,
  autoToolCitations: FLAG,
  suggestGoal: FLAG,
  autoGoal: FLAG,
  answerFromContext: FLAG,
  dailyBriefMode: FLAG,
  replyOptions: z.strictObject({ includeCitations: FLAG.optional() }),
  optimizations: z.record(z.string().regex(/^[a-z0-9_]{1,64}$/), FLAG),
  proactivity: z.strictObject({ enabled: z.boolean(), description: z.string(), generated: z.strictObject({ text: z.string(), sourceHash: NAME, generatedAt: NAME }).partial() }).partial(),
  privacy: z.strictObject({ mode: z.enum(["everyone", "whitelist"]), whitelist: NAMES.optional() }),
  chain: CHAIN,
  designSystem: TEXT,
  designSystemId: NAME,
  // Models
  modelSettings: CHECKED,
  fastMode: FLAG,
  fastModeProfile: CHECKED,
  provider: NAME,
  providerOrder: NAMES,
  providerAlwaysOn: FLAG,
  providerFallbackToSpaces: FLAG,
  automationProvider: NAME,
  subagentProviderMode: NAME,
  localHarnessModels: z.record(NAME, NAME),
  // Memory
  memoryEnabled: FLAG,
  memorySharedAllowed: FLAG,
  memoryApprovalStrategy: z.enum(["HUMAN_ONLY", "EVALS_ONLY", "EVALS_THEN_HUMAN"]),
  memoryAutoApprove: FLAG,
  memoryAutoApproveMinConfidence: NUMBER,
  memoryRetention: z.enum(["on", "off"]),
  // Sandbox and repositories
  sandboxRepo: NAME,
  sbxGitRepos: NAMES,
  forceReadOnlySandbox: FLAG,
  allowWriteInReadOnlyJob: FLAG,
  hideLivePreview: FLAG,
  repoUrl: z.string().max(500),
  product_id: NAME,
  repository_id: NAME,
  RESEARCH_AGENT_PRODUCT_ID: NAME,
  RESEARCH_AGENT_REPOSITORY_ID: NAME,
}).partial();

/** `config` as a changed one: with a new revision. */
export const withRevision = <T extends object>(config: T): T & { revision: string } => ({ ...config, revision: randomBytes(12).toString("hex") });

/** The settings an agent's config can hold. */
export const AGENT_CONFIG_SETTINGS: readonly string[] = Object.keys(SETTINGS.shape);

/** The first problem `schema` has with `value`, by the setting's name. */
function checkSettings(schema: z.ZodType, value: unknown, prefix: string[] = []): ConfigValidationResult {
  const issue = schema.safeParse(value).error?.issues[0];
  if (!issue) return { ok: true };
  const path = [...prefix, ...issue.path];
  if (issue.code === "unrecognized_keys") return fail(`${[...path, issue.keys[0]].join(".").slice(0, 200)} is not a recognized setting`);
  return fail(`${path.join(".").slice(0, 200) || "config"} has a value that can't be saved`);
}

/** A person's own chain settings for an agent; null clears them. */
export const validateChainConfig = (chain: unknown): ConfigValidationResult => checkSettings(CHAIN.nullable(), chain, ["chain"]);

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high"] as const;
// Provider fast mode (Anthropic `speed: "fast"`). Mirrors xyne-claw/src/model-speed.ts.
const MODEL_SPEEDS = ["standard", "fast"] as const;
const MAX_TOKENS_MIN = 1024;
const MAX_TOKENS_MAX = 64000;
const MAX_SCHEMA_BYTES = 32 * 1024;

export interface ConfigValidationResult {
  ok: boolean;
  error?: string;
}

function fail(error: string): ConfigValidationResult {
  return { ok: false, error };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function validateModelSettings(raw: unknown): ConfigValidationResult {
  if (raw === undefined || raw === null) return { ok: true };
  if (!isPlainObject(raw)) return fail("modelSettings must be an object");

  const allowed = new Set(["model", "temperature", "maxTokens", "thinkingLevel", "speed"]);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) return fail(`modelSettings.${key} is not a recognized setting`);
  }

  if (raw["model"] !== undefined) {
    if (typeof raw["model"] !== "string" || !raw["model"].trim()) {
      return fail("modelSettings.model must be a non-empty string");
    }
    if (raw["model"].length > 200) return fail("modelSettings.model is too long");
  }

  if (raw["temperature"] !== undefined) {
    const t = raw["temperature"];
    if (typeof t !== "number" || !Number.isFinite(t) || t < 0 || t > 1) {
      return fail("modelSettings.temperature must be a number between 0 and 1");
    }
  }

  if (raw["maxTokens"] !== undefined) {
    const m = raw["maxTokens"];
    if (typeof m !== "number" || !Number.isInteger(m) || m < MAX_TOKENS_MIN || m > MAX_TOKENS_MAX) {
      return fail(`modelSettings.maxTokens must be an integer between ${MAX_TOKENS_MIN} and ${MAX_TOKENS_MAX}`);
    }
  }

  if (raw["thinkingLevel"] !== undefined) {
    if (!(THINKING_LEVELS as readonly string[]).includes(raw["thinkingLevel"] as string)) {
      return fail(`modelSettings.thinkingLevel must be one of: ${THINKING_LEVELS.join(", ")}`);
    }
  }

  if (raw["speed"] !== undefined) {
    if (!(MODEL_SPEEDS as readonly string[]).includes(raw["speed"] as string)) {
      return fail(`modelSettings.speed must be one of: ${MODEL_SPEEDS.join(", ")}`);
    }
  }

  // Anthropic rejects temperature != 1 when extended thinking is on, so a
  // fixed temperature only makes sense with thinking disabled. Force the
  // choice to be explicit here instead of silently degrading at run time.
  if (raw["temperature"] !== undefined && raw["thinkingLevel"] !== undefined && raw["thinkingLevel"] !== "off") {
    return fail('modelSettings.temperature requires thinkingLevel "off" (thinking models ignore temperature)');
  }

  return { ok: true };
}

const MAX_TEMPLATE_BYTES = 16 * 1024;

function validateOutputFormat(raw: unknown): ConfigValidationResult {
  if (raw === undefined || raw === null) return { ok: true };
  if (!isPlainObject(raw)) return fail("outputFormat must be an object");

  for (const key of Object.keys(raw)) {
    if (!["type", "template", "requireToolsBeforeSubmit"].includes(key) && !(key === "schema" && raw["type"] === "json")) {
      return fail(`outputFormat.${key} is not a recognized setting`);
    }
  }

  const type = raw["type"];
  if (type !== "json" && type !== "markdown") return fail('outputFormat.type must be "json" or "markdown"');

  // template — optional for both types ("json": markdown render template;
  // "markdown": structural outline shown to the agent).
  if (raw["template"] !== undefined) {
    if (typeof raw["template"] !== "string") return fail("outputFormat.template must be a string");
    if (raw["template"].length > MAX_TEMPLATE_BYTES) {
      return fail(`outputFormat.template is too large (max ${MAX_TEMPLATE_BYTES / 1024}KB)`);
    }
  }

  // requireToolsBeforeSubmit — optional process guard (both types): tool-name
  // substrings that must run before submit-result is accepted. Blocks an agent
  // from short-circuiting a multi-step pipeline with an empty/placeholder result.
  if (raw["requireToolsBeforeSubmit"] !== undefined) {
    const req = raw["requireToolsBeforeSubmit"];
    if (!Array.isArray(req) || !req.every((t) => typeof t === "string" && t.trim().length > 0)) {
      return fail("outputFormat.requireToolsBeforeSubmit must be an array of non-empty strings");
    }
    if (req.length > 50) return fail("outputFormat.requireToolsBeforeSubmit has too many entries (max 50)");
  }

  if (type === "markdown") return { ok: true };

  // type "json" — schema required.
  const schema = raw["schema"];
  if (!isPlainObject(schema)) return fail("outputFormat.schema must be a JSON Schema object");

  let serialized: string;
  try {
    serialized = JSON.stringify(schema);
  } catch {
    return fail("outputFormat.schema is not serializable JSON");
  }
  if (serialized.length > MAX_SCHEMA_BYTES) {
    return fail(`outputFormat.schema is too large (max ${MAX_SCHEMA_BYTES / 1024}KB)`);
  }

  const schemaType = schema["type"];
  if (typeof schemaType !== "string" || !["object", "array", "string", "number", "integer", "boolean"].includes(schemaType)) {
    return fail('outputFormat.schema.type must be a JSON Schema type (e.g. "object")');
  }
  if (schemaType === "object" && schema["properties"] !== undefined && !isPlainObject(schema["properties"])) {
    return fail("outputFormat.schema.properties must be an object");
  }
  if (schema["required"] !== undefined && !Array.isArray(schema["required"])) {
    return fail("outputFormat.schema.required must be an array");
  }

  return { ok: true };
}

// Mirrors KNOWN_PROVIDERS in agent-provider-config.ts (kept local so this
// module stays dependency-free).
const PROFILE_PROVIDERS = new Set(["codex", "claude", "copilot", "openrouter", "litellm", "spaces"]);

/** config.fastModeProfile — which providers fast mode runs on (see
 *  agent-provider-config.ts → parseFastModeProfile for the shape). */
function validateFastModeProfile(raw: unknown): ConfigValidationResult {
  if (raw === undefined || raw === null) return { ok: true };
  if (!isPlainObject(raw)) return fail("fastModeProfile must be an object");
  const allowed = new Set(["providers", "providerOrder", "models", "modelSettings"]);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) return fail(`fastModeProfile.${key} is not a recognized setting`);
  }
  if (raw["providers"] !== undefined && raw["providers"] !== "inherit" && raw["providers"] !== "custom") {
    return fail('fastModeProfile.providers must be "inherit" or "custom"');
  }
  if (raw["providerOrder"] !== undefined) {
    const order = raw["providerOrder"];
    if (!Array.isArray(order) || order.some((p) => typeof p !== "string" || !PROFILE_PROVIDERS.has(p))) {
      return fail(`fastModeProfile.providerOrder must list providers from: ${[...PROFILE_PROVIDERS].join(", ")}`);
    }
  }
  if (raw["modelSettings"] !== undefined) {
    // Fast-mode run-setting overrides — same fields/clamps as the top-level
    // modelSettings, minus `speed` (the profile IS the fast side; a nested
    // speed would be circular). Set fields override standard field-by-field.
    if (isPlainObject(raw["modelSettings"]) && (raw["modelSettings"] as Record<string, unknown>)["speed"] !== undefined) {
      return fail("fastModeProfile.modelSettings.speed is not allowed (the profile only applies in fast mode)");
    }
    const ms = validateModelSettings(raw["modelSettings"]);
    if (!ms.ok) return fail(`fastModeProfile.${ms.error ?? "modelSettings invalid"}`);
  }

  if (raw["models"] !== undefined) {
    const models = raw["models"];
    if (!isPlainObject(models)) return fail("fastModeProfile.models must be an object of provider → model id");
    for (const [k, v] of Object.entries(models)) {
      if (!PROFILE_PROVIDERS.has(k)) return fail(`fastModeProfile.models.${k} is not a known provider`);
      if (typeof v !== "string" || !v.trim() || v.length > 200) return fail(`fastModeProfile.models.${k} must be a non-empty model id`);
    }
  }
  return { ok: true };
}

/** Validate an agent's whole `config`. An empty (null) setting counts as absent. */
export function validateAgentConfig(config: Record<string, unknown> | undefined): ConfigValidationResult {
  if (!config) return { ok: true };
  const known = checkSettings(SETTINGS, Object.fromEntries(Object.entries(config).filter(([, value]) => value !== null)));
  if (!known.ok) return known;
  const ms = validateModelSettings(config["modelSettings"]);
  if (!ms.ok) return ms;
  const fp = validateFastModeProfile(config["fastModeProfile"]);
  if (!fp.ok) return fp;
  return validateOutputFormat(config["outputFormat"]);
}
