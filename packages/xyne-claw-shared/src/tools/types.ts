/**
 * Shared tool definition types used by both xyne-claw-auth (for DB seeding)
 * and xyne-claw (for execution).
 */

import type { SandboxCallSigner } from "@xyne/kata-sdk";
import type { Citation } from "../types/citation.js";
import type { UiWidget, UserQuestion } from "../types/ui-widget.js";
import type { SealedJson } from "../text-refs.js";
import type { RunPush, RunRead, SealForClaim } from "./sandbox/git-scope-signer.js";
import type { WebEgressJudge } from "./web-egress-guard.js";

export type { UiWidget, UserQuestion, UserQuestionType } from "../types/ui-widget.js";

export type { SandboxCallSigner } from "@xyne/kata-sdk";

export interface ToolInputSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  oneOf?: Array<Record<string, unknown>>;
}

export interface ConfigField {
  label: string;
  default: string;
  required: boolean;
  placeholder?: string;
}

export interface PendingQuestion {
  questionId: string;
  questions?: UserQuestion[];
  /** Legacy follow-up suggestion chips still use this compact shape. */
  question?: string;
  options?: string[];
  purpose?: "clarification" | "follow_up_suggestions";
}

export interface PendingResponse {
  responseId: string;
  message: string;
}

/**
 * Makes a sandbox tool call whose texts are reference markers. `send` posts the sealed call to the
 * sandbox router and returns its sealed answer. `text` and an image's `data` are markers too.
 */
export type SealedSandboxCall = (call: {
  target: { sandboxId: string; namespace: string; readOnly: boolean; shared: boolean };
  tool: string;
  args: Record<string, unknown>;
  timeoutMs: number;
  send: (call: string) => Promise<string>;
  /** Posts the call for a file too large for an answer; returns its sealed records as they come. */
  sendFile: (call: string, timeoutMs: number) => Promise<ReadableStream<Uint8Array>>;
}) => Promise<
  | { text: string; failed: boolean; image?: { data: string; mimeType: string }; attachment?: SealedJson }
  | { refused: string }
  | { timedOut: true }
>;

export interface ToolExecutionContext {
  config: Record<string, string>;
  meta?: Record<string, string>;
  /**
   * The run's resolved LLM provider. Tools that make their OWN LLM call
   * (e.g. create-ppt's slide-JSON generation) read this so they inherit the
   * agent's configured model/key instead of a hardcoded fallback. Populated by
   * xyne-claw's run dispatcher with the copilot proxy + base-URL defaulting
   * already applied. Absent when the run has no bring-your-own provider — tools
   * then fall back to the shared LiteLLM config.
   */
  providerConfig?: {
    provider: string;
    baseUrl?: string;
    apiKey: string;
    model: string;
    authType?: string;
  };
  pendingQuestions?: PendingQuestion[];
  pendingResponses?: PendingResponse[];
  /** Progress URL for streaming tool invocations to the frontend (claw agent only) */
  progressUrl?: string;
  /**
   * Publish typed widget data through whichever transport this run uses.
   * The runtime owns HTTP-vs-SSE selection; tools must not depend on it.
   */
  emitUiWidget?: (widget: UiWidget) => Promise<void>;
  /** Session ID for this agent run (claw agent only) */
  sessionId?: string;
  /**
   * Signs a call to claw-auth from the runtime: returns the headers (a one-shot
   * service assertion, plus the run's session token). Tools never see a key.
   */
  serviceAuth?: (method: string, url: string) => Record<string, string>;
  /** Says that what this call returns is our own words, with nothing from outside in them. */
  ownReply?: () => void;
  /** Whether this run may push from a sandbox, asked once per run; absent = it may not. */
  push?: RunPush;
  /** Whether this run may read its org's repositories from a sandbox, asked before every use of one; absent = it may not. */
  read?: RunRead;
  /** Asks the data plane, for this run, for a sandbox claim's signed git list; absent = no sandbox for a profile. */
  sealForClaim?: SealForClaim;
  /** Signs a call to one sandbox through the sandbox router. Tools never see a key. */
  signSandboxCall?: SandboxCallSigner;
  /** How the model's calls reach a sandbox. Set by the runtime inside a data-plane run. */
  sealedSandboxCall?: SealedSandboxCall;
  /** Files of sealed calls, for the runtime: the model sees the images, claw-auth opens the attachments. */
  sealedFiles?: { images: Array<{ data: string; mimeType: string }>; attachments: SealedJson[] };
  /**
   * Per-run HMAC bearer token for authenticating with claw-auth's
   * /sessions/:sessionId/mcp/* endpoints. Minted by claw-auth at /run
   * dispatch time and forwarded into the run context. Required by any tool
   * that calls claw-auth's MCP route directly. Other tools
   * call MCP via xyne-claw's mcp.ts wrapper which threads this through
   * internally — they don't need to read it from the context.
   */
  sessionToken?: string;
  /** The tool call ID assigned by the claw framework for this tool execution */
  toolCallId?: string;
  /**
   * Terminate the in-flight agent run immediately. Used by terminal tools
   * (e.g. respond-to-user) that must guarantee the loop stops, regardless of
   * whether the underlying LLM honors a "STOP" tool result. Wired in claw's
   * run dispatcher to AbortController.abort().
   */
  abortRun?: () => void;
  /** The runtime's Jev for web egress checks (xor-decide.ts judgeWebEgress); absent means patterns only. */
  judgeWebEgress?: WebEgressJudge;
  /** The same for an address a browser tool opens, only through the run's data plane (xor-decide.ts judgeWebEgressInRun). */
  judgeWebEgressInRun?: WebEgressJudge;
  /**
   * A proposed version of stored skill text `skill` (`t_…`), made at the data plane from the
   * model's change; set by the runtime inside a data-plane run (update-skill).
   */
  proposeSkillText?: (
    skill: string,
    change: { edits: Array<{ oldText: string; newText: string }> } | { content: string },
    summary?: string,
  ) => Promise<{ versionMarker: string; base: number; diff: { added: number; removed: number } }>;
  /**
   * The questions with their free text sealed as the run's reply text (markers in its place); set
   * by the runtime inside a data-plane run, so ask-user-question hands claw-auth no plain question.
   */
  sealQuestions?: (questions: UserQuestion[]) => Promise<UserQuestion[]>;
}

export interface ToolDefinition {
  /** Unique slug, e.g. "sandbox-run-command" */
  slug: string;
  /** Display name */
  name: string;
  /** What the tool does */
  description: string;
  /** Where it runs: "custom:sandbox", "mcp:xyne-spaces", "builtin" */
  source: string;
  /** JSON Schema for parameters */
  inputSchema: ToolInputSchema;
  /** Config keys this tool needs, with defaults */
  configSchema?: Record<string, ConfigField>;
  /** Mark as write tool — always requires user approval before execution */
  isWriteTool?: boolean;
  queuedForApprovalText?: string;
  harness?: "local";
  /** The actual implementation — runs inside xyne-claw */
  execute: (params: Record<string, unknown>, context?: ToolExecutionContext) => Promise<string>;
  /**
   * Optional citation-aware variant. When present, MCP server wrappers (e.g.
   * google-server) call THIS instead of `execute` to obtain `{ text, citations }`
   * and attach the citations as MCP `_meta.citations`. `execute` stays the
   * string-only contract used by in-process custom-tools and other wrappers, so
   * tools that implement both keep `execute` returning just the text.
   */
  executeCited?: (
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ) => Promise<{ text: string; citations?: Citation[] }>;
}
