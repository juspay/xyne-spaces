import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG } from "./config.js";

export type AgentEvent =
  | { kind: "text"; text: string }
  | { kind: "tool"; name: string; summary: string; filePath?: string }
  | { kind: "result"; text: string; costUsd?: number; isError: boolean }
  | { kind: "stderr"; text: string };

export interface AgentRun {
  ok: boolean;
  finalText: string;
  costUsd?: number;
  error?: string;
}

const BUILTIN_TOOLS = ["Read", "Write", "Edit", "Glob", "Grep"];
const MCP_TOOLS = ["mcp__brain__find_page", "mcp__brain__search_pages", "mcp__brain__search_sources", "mcp__brain__set_source_summary", "mcp__brain__note_person", "mcp__brain__check_pages"];

/** The brain search MCP server the agent gets (find_page, search_pages, …), scoped to one user. */
function mcpServer(userId: string): { command: string; args: string[]; env: Record<string, string> } {
  const server = fileURLToPath(new URL("./mcp-server.ts", import.meta.url));
  return {
    command: process.execPath,
    args: ["--import", import.meta.resolve("tsx/esm"), server],
    env: { BRAIN_USER_ID: userId, ...pickEnv("BRAIN_ROOT", "VESPA_FEED_URL", "VESPA_QUERY_URL", "VESPA_NAMESPACE", "XYNE_SPACES_BASE_URL") },
  };
}

function mcpConfig(userId: string): string {
  return JSON.stringify({ mcpServers: { brain: mcpServer(userId) } });
}

function pickEnv(...keys: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of keys) if (process.env[k]) out[k] = process.env[k]!;
  return out;
}

function summarizeToolInput(name: string, input: Record<string, unknown>): string {
  const v = input.file_path ?? input.path ?? input.pattern ?? input.query ?? input.name ?? "";
  return `${name} ${String(v)}`.trim();
}

interface AgentOpts {
  cwd: string;
  userId: string;
  prompt: string;
  systemPrompt: string;
  onEvent: (e: AgentEvent) => void;
}

/** Run the configured coding agent (Claude Code or Codex) inside a user's brain folder. */
export function runAgent(opts: AgentOpts): Promise<AgentRun> {
  return CONFIG.agent.backend === "codex" ? runCodex(opts) : runClaude(opts);
}

/**
 * Run Claude Code headless inside a user's brain folder. Only file tools scoped to that
 * folder plus the brain search MCP tools are available; no shell, no web.
 */
function runClaude(opts: {
  cwd: string;
  userId: string;
  prompt: string;
  systemPrompt: string;
  onEvent: (e: AgentEvent) => void;
}): Promise<AgentRun> {
  const args = [
    "-p",
    opts.prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--permission-mode",
    "acceptEdits",
    "--tools",
    BUILTIN_TOOLS.join(","),
    "--allowedTools",
    [...BUILTIN_TOOLS, ...MCP_TOOLS].join(","),
    "--strict-mcp-config",
    "--mcp-config",
    mcpConfig(opts.userId),
    "--setting-sources",
    "project",
    "--no-session-persistence",
    "--append-system-prompt",
    opts.systemPrompt,
  ];
  if (CONFIG.agent.model) args.push("--model", CONFIG.agent.model);
  if (CONFIG.agent.maxBudgetUsd) args.push("--max-budget-usd", CONFIG.agent.maxBudgetUsd);

  // Start from a clean environment: when the app runs under another Claude session (e.g. the
  // desktop app), its ANTHROPIC_* / CLAUDE_CODE_* variables would override the user's own login.
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || /^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|CLAUDE_AGENT_SDK|CLAUDE_PID$|CLAUDE_EFFORT$)/.test(k)) continue;
    env[k] = v;
  }

  return new Promise((resolve) => {
    const child = spawn(CONFIG.agent.bin, args, { cwd: opts.cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let finalText = "";
    let costUsd: number | undefined;
    let isError = false;
    let sawResult = false;
    let pending = "";
    let stderrTail = "";

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      opts.onEvent({ kind: "stderr", text: `Agent timed out after ${CONFIG.agent.timeoutMs} ms` });
    }, CONFIG.agent.timeoutMs);

    const handleLine = (line: string) => {
      if (!line.trim()) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      if (msg.type === "assistant") {
        const content = ((msg.message as { content?: unknown[] } | undefined)?.content ?? []) as Record<string, unknown>[];
        for (const block of content) {
          if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
            opts.onEvent({ kind: "text", text: block.text });
          } else if (block.type === "tool_use") {
            const name = String(block.name ?? "tool");
            const input = (block.input ?? {}) as Record<string, unknown>;
            const filePath = typeof input.file_path === "string" ? input.file_path : undefined;
            opts.onEvent({ kind: "tool", name, summary: summarizeToolInput(name, input), filePath });
          }
        }
      } else if (msg.type === "result") {
        sawResult = true;
        finalText = typeof msg.result === "string" ? msg.result : "";
        costUsd = typeof msg.total_cost_usd === "number" ? msg.total_cost_usd : undefined;
        isError = msg.is_error === true || (typeof msg.subtype === "string" && msg.subtype !== "success");
        opts.onEvent({ kind: "result", text: finalText, costUsd, isError });
      }
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      lines.forEach(handleLine);
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-4000);
      opts.onEvent({ kind: "stderr", text: chunk });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ ok: false, finalText: "", error: `Could not start ${CONFIG.agent.bin}: ${err.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      handleLine(pending);
      if (!sawResult || isError || code !== 0) {
        let error = finalText || stderrTail.trim() || `agent exited with code ${code}`;
        if (/authenticat|log ?in|oauth/i.test(error)) {
          error += ` — run \`${CONFIG.agent.bin}\` in a terminal and use /login, then build again.`;
        }
        resolve({ ok: false, finalText, costUsd, error });
      } else {
        resolve({ ok: true, finalText, costUsd });
      }
    });
  });
}

/** No output from the agent for this long means it is stuck (usually a dropped connection). */
const STALL_MS = 4 * 60_000;

/** TOML value for a `-c key=value` override (JSON strings and arrays are valid TOML). */
const toml = (v: string | string[]) => JSON.stringify(v);

function codexDefaultModel(): string {
  const file = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "config.toml");
  if (!existsSync(file)) return "";
  return /^model\s*=\s*"([^"]+)"/m.exec(readFileSync(file, "utf8"))?.[1] ?? "";
}

/**
 * Run OpenAI Codex CLI headless (`codex exec`) inside a user's brain folder, signed in with the
 * owner's ChatGPT account. Its shell is sandboxed to the brain folder (workspace-write, no
 * network); the user's own Codex config and MCP servers are not loaded; the brain search tools
 * are added as an MCP server. The wiki rules go in the prompt.
 */
function runCodex(opts: AgentOpts): Promise<AgentRun> {
  const mcp = mcpServer(opts.userId);
  const env = Object.entries(mcp.env)
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join(", ");
  const model = CONFIG.agent.codexModel || codexDefaultModel();
  const args = [
    "exec",
    "--json",
    "--skip-git-repo-check",
    "--ephemeral",
    "--ignore-user-config",
    "-C",
    opts.cwd,
    "-s",
    "workspace-write",
    "-c",
    'approval_policy="never"',
    "-c",
    `model_reasoning_effort=${toml(CONFIG.agent.codexEffort)}`,
    "-c",
    `mcp_servers.brain.command=${toml(mcp.command)}`,
    "-c",
    `mcp_servers.brain.args=${toml(mcp.args)}`,
    "-c",
    `mcp_servers.brain.env={ ${env} }`,
    // Headless runs can't answer approval prompts; without this every brain tool call
    // comes back "user cancelled" and the agent falls back to slow shell work.
    "-c",
    'mcp_servers.brain.default_tools_approval_mode="approve"',
    ...(model ? ["-m", model] : []),
    `${opts.systemPrompt}\n\n---\n\n${opts.prompt}`,
  ];

  return new Promise((resolve) => {
    const child = spawn(CONFIG.agent.codexBin, args, { cwd: opts.cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    let finalText = "";
    let failed = "";
    let completed = false;
    let pending = "";
    let stderrTail = "";
    let lastOutput = Date.now();
    let stalled = false;

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      opts.onEvent({ kind: "stderr", text: `Agent timed out after ${CONFIG.agent.timeoutMs} ms` });
    }, CONFIG.agent.timeoutMs);
    // A dropped connection can leave Codex waiting silently; give up after STALL_MS with no output.
    const watchdog = setInterval(() => {
      if (Date.now() - lastOutput > STALL_MS) {
        stalled = true;
        child.kill("SIGTERM");
      }
    }, 15_000);

    const handleLine = (line: string) => {
      lastOutput = Date.now();
      if (!line.trim().startsWith("{")) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      const item = (msg.item ?? {}) as Record<string, unknown>;
      if (msg.type === "item.completed" || msg.type === "item.started") {
        const done = msg.type === "item.completed";
        if (item.type === "agent_message" && done && typeof item.text === "string") {
          finalText = item.text;
          opts.onEvent({ kind: "text", text: item.text });
        } else if (item.type === "command_execution" && !done) {
          opts.onEvent({ kind: "tool", name: "shell", summary: `shell ${String(item.command ?? "").slice(0, 160)}` });
        } else if (item.type === "file_change" && done) {
          for (const c of (item.changes as { path?: string; kind?: string }[] | undefined) ?? []) {
            opts.onEvent({ kind: "tool", name: "edit", summary: `${c.kind ?? "edit"} ${c.path ?? ""}`, filePath: c.path });
          }
        } else if (item.type === "mcp_tool_call" && !done) {
          opts.onEvent({ kind: "tool", name: String(item.tool ?? "mcp"), summary: `${String(item.tool ?? "mcp")} ${JSON.stringify(item.arguments ?? "").slice(0, 120)}` });
        }
      } else if (msg.type === "turn.completed") {
        completed = true;
      } else if (msg.type === "turn.failed") {
        failed = String((msg.error as { message?: string } | undefined)?.message ?? "turn failed");
      } else if (msg.type === "error" && typeof msg.message === "string" && !/^Reconnecting/.test(msg.message)) {
        failed = msg.message;
      }
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      lines.forEach(handleLine);
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-4000);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      clearInterval(watchdog);
      resolve({ ok: false, finalText: "", error: `Could not start ${CONFIG.agent.codexBin}: ${err.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      clearInterval(watchdog);
      handleLine(pending);
      opts.onEvent({ kind: "result", text: finalText, isError: !completed || Boolean(failed) });
      if (stalled) {
        resolve({ ok: false, finalText, error: `agent stalled: no output for ${STALL_MS / 60000} min (connection lost?)` });
      } else if (!completed || failed || code !== 0) {
        let error = failed || stderrTail.trim().split("\n").slice(-3).join(" ") || `codex exited with code ${code}`;
        if (/401|unauthori[sz]ed|api key|log ?in/i.test(error)) {
          error += ` — run \`${CONFIG.agent.codexBin} login\` (Sign in with ChatGPT), then build again.`;
        }
        resolve({ ok: false, finalText, error });
      } else {
        resolve({ ok: true, finalText });
      }
    });
  });
}
