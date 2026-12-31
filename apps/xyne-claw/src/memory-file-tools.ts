/**
 * Deterministic file-memory tools (Memory v2, Phase 5).
 *
 * Complements the semantic `memory-search` tool with DETERMINISTIC, named
 * file access:
 *   - read-memory-file  — read a named memory file by key (or list them). No
 *     semantic search — exact fetch. Lets the agent read files that aren't in
 *     the always-loaded set (e.g. expertise.md).
 *   - write-memory-file — create / append / replace a named memory file mid-
 *     chat, so the agent can jot a new memory during a conversation, where
 *     claw-auth lets this run change files. Written with provenance "agent";
 *     the user sees it in the memory-files editor.
 *
 * Both are twin-scoped: they operate on (agentSlug, userId)'s files in claw-auth.
 * Registered per-session alongside memory-search when the agent is the twin.
 */

import { Type } from "@sinclair/typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { SERVER } from "./config.js";
import { currentDataPlaneRun, sealArgsFor, writeMemoryText } from "./data-plane.js";

import { createLogger } from "./logger.js";
import { errorForLog } from "xyne-claw-shared";
import { clawAuthHeaders } from "./run-credentials.js";
import { internalFetch } from "./safe-fetch.js";
const log = createLogger("memory-file-tools");

const MAX_WRITE_CHARS = 20_000;

/** The run's session token names the user to claw-auth (userId is kept for callers' query strings). */
function clawHeaders(_userId: string, method: string, url: string): Record<string, string> {
  return { "Content-Type": "application/json", ...clawAuthHeaders(method, url) };
}

function baseUrl(): string {
  return SERVER.authServiceUrl.replace(/\/+$/, "");
}

/** Whether claw-auth answered that this run doesn't change the user's memory files. */
async function notAllowedHere(res: Response): Promise<boolean> {
  const { code } = (await res.clone().json().catch(() => null) ?? {}) as { code?: unknown };
  return code === "memory-file-not-allowed";
}

const NOT_ALLOWED_HERE = {
  content: [{
    type: "text" as const,
    text: "The file was not changed: in this run, only the user changes their memory files, in their Digital Twin settings. If the fact is worth keeping, record it with memory-write: it then waits for the user in their Digital Twin proposals.",
  }],
  details: { notAllowed: true },
};

export function buildMemoryFileTools(
  agentSlug: string,
  userId: string,
  _sessionId: string,
): ToolDefinition[] {
  const readTool: ToolDefinition = {
    name: "read-memory-file",
    label: "Read Memory File",
    description: [
      "Read one of the user's named memory files by exact name (deterministic — not a search).",
      "Files are the user's persona docs: soul.md, people.md, projects.md, playbook.md, expertise.md, plus any custom ones.",
      "Call with no `name` to list the available files first, then call again with a specific `name`.",
      "Use this for durable, structured facts; use memory-search for fuzzy recall of individual facts.",
    ].join("\n"),
    parameters: Type.Unsafe({
      type: "object",
      additionalProperties: false,
      properties: {
        name: {
          type: "string",
          description: "Exact file name to read (e.g. 'projects.md'). Omit to list all files.",
        },
      },
      required: [],
    }),
    async execute(_toolCallId: string, params: unknown) {
      const p = (params as Record<string, unknown> | undefined) ?? {};
      const name = typeof p["name"] === "string" ? p["name"].trim() : "";
      try {
        const qs = new URLSearchParams({ agentSlug, userId, ...(name ? { name } : {}) });
        const url = `${baseUrl()}/claw/api/v1/internal/memory/agent-file?${qs.toString()}`;
        const res = await internalFetch(url, {
          headers: clawHeaders(userId, "GET", url),
          signal: AbortSignal.timeout(8_000),
        });
        if (!res.ok) {
          return { content: [{ type: "text" as const, text: `Could not read memory file (${res.status}).` }], details: {} };
        }
        const data = (await res.json()) as {
          data?: {
            file?: { name: string; content: string } | null;
            files?: Array<{ name: string; chars: number | null; loadInPrompt: boolean }>;
          };
        };
        if (name) {
          const file = data?.data?.file;
          if (!file) {
            return { content: [{ type: "text" as const, text: `No memory file named '${name}'.` }], details: {} };
          }
          return {
            content: [{ type: "text" as const, text: `${file.name}:\n\n${file.content}` }],
            details: { name: file.name },
          };
        }
        const files = data?.data?.files ?? [];
        if (files.length === 0) {
          return { content: [{ type: "text" as const, text: "No memory files yet." }], details: {} };
        }
        const list = files
          .map((f) => `- ${f.name} (${typeof f.chars === "number" ? `${f.chars} chars` : "sealed"}${f.loadInPrompt ? ", loaded in prompt" : ""})`)
          .join("\n");
        return {
          content: [{ type: "text" as const, text: `Available memory files:\n${list}\n\nCall read-memory-file with a name to read one.` }],
          details: { count: files.length },
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.warn(`[read-memory-file] failed agent=${agentSlug}: ${errorForLog(err)}`);
        return { content: [{ type: "text" as const, text: `Memory file read failed: ${msg}` }], details: { error: true } };
      }
    },
  };

  const writeTool: ToolDefinition = {
    name: "write-memory-file",
    label: "Write Memory File",
    description: [
      "Write a new memory to one of the user's named memory files during the chat.",
      "It may not be allowed in this run: the file then stays as it is, and the answer says so.",
      "Use this when you learn a durable fact worth remembering (a project update, a new preference, a person).",
      "mode='append' (default) adds to the file; mode='replace' overwrites it. Keep entries concrete and short.",
      "Write to the most fitting file: projects.md, people.md, playbook.md, expertise.md, or soul.md for voice/identity.",
      `Each file is capped at ${MAX_WRITE_CHARS} chars.`,
    ].join("\n"),
    parameters: Type.Unsafe({
      type: "object",
      additionalProperties: false,
      properties: {
        name: { type: "string", description: "Target file name (e.g. 'projects.md')." },
        content: { type: "string", description: "The memory text to save (markdown). One concrete fact/update." },
        mode: { type: "string", enum: ["append", "replace"], description: "append (default) or replace." },
      },
      required: ["name", "content"],
    }),
    async execute(_toolCallId: string, params: unknown) {
      const p = (params as Record<string, unknown> | undefined) ?? {};
      const name = typeof p["name"] === "string" ? p["name"].trim() : "";
      const content = typeof p["content"] === "string" ? p["content"] : "";
      const mode = p["mode"] === "replace" ? "replace" : "append";
      if (!name || !content.trim()) {
        return { content: [{ type: "text" as const, text: "Error: name and content are required." }], details: {} };
      }
      try {
        const run = currentDataPlaneRun();
        if (!run) throw new Error("not in a data plane run");
        const url = `${baseUrl()}/claw/api/v1/internal/memory/agent-file`;
        const post = (body: Record<string, unknown>) =>
          internalFetch(url, { method: "POST", headers: clawHeaders(userId, "POST", url), body: JSON.stringify(body), signal: AbortSignal.timeout(8_000) });
        // A file that still holds legacy plaintext is moved to the data plane first, so an append keeps it.
        const prepared = await post({ agentSlug, userId, name, prepare: true });
        if (!prepared.ok) {
          if (await notAllowedHere(prepared)) return NOT_ALLOWED_HERE;
          return { content: [{ type: "text" as const, text: `Could not save memory (${prepared.status}).` }], details: {} };
        }
        // `content` is the model's reference (sealArgs): the data plane writes the text, claw-auth keeps its marker.
        const text = await writeMemoryText(run, { agentSlug, name, mode, content });
        const res = await post({ agentSlug, userId, name, ref: text.marker, chars: text.facts.chars });
        if (!res.ok) {
          if (await notAllowedHere(res)) return NOT_ALLOWED_HERE;
          const txt = await res.text().catch(() => "");
          return { content: [{ type: "text" as const, text: `Could not save memory (${res.status}): ${txt.slice(0, 160)}` }], details: {} };
        }
        const data = (await res.json()) as { data?: { file?: { name: string; chars: number } } };
        const f = data?.data?.file;
        return {
          content: [{ type: "text" as const, text: `Saved to ${f?.name ?? name} (${mode}). It now has ${f?.chars ?? "?"} chars.` }],
          details: { name: f?.name ?? name },
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.warn(`[write-memory-file] failed agent=${agentSlug}: ${errorForLog(err)}`);
        return { content: [{ type: "text" as const, text: `Memory save failed: ${msg}` }], details: { error: true } };
      }
    },
  };

  // The data plane seals what the model writes as the file's content.
  if (currentDataPlaneRun()) sealArgsFor(writeTool.name, { type: "object", properties: { content: { type: "string" } } });
  return [readTool, writeTool];
}
