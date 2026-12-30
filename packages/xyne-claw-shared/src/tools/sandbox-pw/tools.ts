/**
 * sandbox-pw__* tools — Playwright MCP wrapped to drive a chromium running
 * INSIDE the user's sandbox pod, where the Playwright MCP server runs too.
 *
 * Each tool is shaped as a custom:sandbox tool so it bundles into the
 * existing sandbox subagent's palette (see SUBAGENT_DEFINITIONS in
 * subagents/definitions.ts and the buildSubagentTools logic in
 * xyne-claw/src/subagent-tools.ts). At execute() time the tool resolves
 * the per-conversation MCP client (xyne-claw-shared/src/tools/sandbox-pw/client.ts)
 * and forwards the call.
 *
 * The tool catalog is hardcoded against @playwright/mcp's public surface.
 * Input schemas are intentionally permissive (`additionalProperties: true`)
 * — descriptions tell the LLM what to pass; mcp-server-playwright validates
 * the schema upstream and surfaces errors back through the MCP RPC. This
 * avoids a startup-time discovery spawn (which would be flaky under
 * cold-boot conditions) and keeps the catalog stable across @playwright/mcp
 * version upgrades.
 */

import type { ToolDefinition, ToolExecutionContext } from "../types.js";
import { redactSecrets } from "../sandbox/redact.js";
import { refusedAddress } from "../browser-address.js";
import { getSandboxPwClient, evictSandboxPwClient } from "./client.js";
import { buildSandboxStoreKey, SANDBOX_CONFIG_SCHEMA, sandboxConversationIdFromMeta } from "../sandbox/tools.js";

/** The arguments as @playwright/mcp names them: an element is its `target`. Only a screenshot
 *  without a file name comes back as an image. */
function upstreamArguments({ ref, filename: _filename, ...rest }: Record<string, unknown>): Record<string, unknown> {
  return ref === undefined ? rest : { ...rest, target: ref };
}

interface ContentBlock { type: string; text?: string; data?: string; mimeType?: string }

/**
 * The call's own image first, in the marker xyne-claw reads (custom-tools.ts ATTACHMENT_RE),
 * then its text. A page's text can't carry a marker of its own.
 */
function toolResult(content: ContentBlock[], upstreamName: string): string {
  const text = redactSecrets(content
    .flatMap((c) => (c.type === "text" && typeof c.text === "string" ? [c.text] : []))
    .join("\n"))
    .replace(/\[(ATTACHMENT|INSPECT):/g, "[$1 ");
  const image = content.find((c) => c.type === "image" && typeof c.data === "string");
  if (!image) return text || "(no result)";
  const mime = image.mimeType ?? "image/png";
  return `[ATTACHMENT:${upstreamName}-${Date.now()}.${mime.split("/").pop()}:${mime}]\n${image.data}\n${text}`;
}

interface PwToolSpec {
  slug: string;
  name: string;
  description: string;
  upstreamName: string; // tool name in @playwright/mcp's catalog
  parameters: Record<string, { type: string; description: string }>;
  required?: string[];
}

const PW_TOOLS: PwToolSpec[] = [
  {
    slug: "sandbox-pw-navigate",
    name: "Sandbox Browser Navigate",
    upstreamName: "browser_navigate",
    description:
      "Navigate the sandbox-internal browser to a URL. Use http://localhost:5173 " +
      "to drive the dashboard or http://localhost:3001 for the backend. " +
      "Returns the page's URL and title; call sandbox-pw-snapshot to see what is on it.",
    parameters: {
      url: { type: "string", description: "Target URL — typically http://localhost:5173 or http://localhost:3001 inside the sandbox." },
    },
    required: ["url"],
  },
  {
    slug: "sandbox-pw-snapshot",
    name: "Sandbox Browser Snapshot",
    upstreamName: "browser_snapshot",
    description:
      "Return the current page's accessibility tree (ARIA snapshot). Use this to " +
      "find element refs/selectors before clicking or typing. Cheaper than a " +
      "screenshot; preferred for navigation.",
    parameters: {},
  },
  {
    slug: "sandbox-pw-click",
    name: "Sandbox Browser Click",
    upstreamName: "browser_click",
    description:
      "Click an element on the current page. The 'ref' is from the latest " +
      "browser_snapshot output. 'element' is a human-readable description.",
    parameters: {
      element: { type: "string", description: "Human-readable description of the element being clicked (e.g. 'Login button')." },
      ref: { type: "string", description: "Element ref from the latest browser_snapshot output." },
    },
    required: ["element", "ref"],
  },
  {
    slug: "sandbox-pw-type",
    name: "Sandbox Browser Type",
    upstreamName: "browser_type",
    description:
      "Type text into an input element. ref is from browser_snapshot. " +
      "Set submit=true to press Enter after typing.",
    parameters: {
      element: { type: "string", description: "Human-readable description of the input." },
      ref: { type: "string", description: "Element ref from browser_snapshot." },
      text: { type: "string", description: "Text to type." },
      submit: { type: "boolean", description: "Press Enter after typing. Default false." },
    },
    required: ["element", "ref", "text"],
  },
  {
    slug: "sandbox-pw-press-key",
    name: "Sandbox Browser Press Key",
    upstreamName: "browser_press_key",
    description:
      "Press a single key (e.g. 'Enter', 'Escape', 'ArrowDown'). Useful for " +
      "form navigation and modal dismissal.",
    parameters: {
      key: { type: "string", description: "Key name to press, e.g. 'Enter' or 'Tab'." },
    },
    required: ["key"],
  },
  {
    slug: "sandbox-pw-screenshot",
    name: "Sandbox Browser Screenshot",
    upstreamName: "browser_take_screenshot",
    description:
      "Capture a PNG screenshot of the current page. Use this only when the " +
      "ARIA snapshot doesn't carry enough info (e.g. visual layout / CSS bugs / " +
      "rendering glitches).",
    parameters: {
      fullPage: { type: "boolean", description: "Whole-page screenshot (default false = viewport only)." },
    },
  },
  {
    slug: "sandbox-pw-evaluate",
    name: "Sandbox Browser Evaluate",
    upstreamName: "browser_evaluate",
    description:
      "Run a JS expression in the page context. Returns the JSON-serialized " +
      "result. Useful for reading window state / triggering UI flows that " +
      "the ARIA tree doesn't expose.",
    parameters: {
      function: { type: "string", description: "JavaScript function as a string, e.g. '() => window.location.href'." },
    },
    required: ["function"],
  },
  {
    slug: "sandbox-pw-wait-for",
    name: "Sandbox Browser Wait For",
    upstreamName: "browser_wait_for",
    description:
      "Wait for text to appear / disappear or for a fixed time. Use BEFORE " +
      "snapshot/screenshot if the page is still loading.",
    parameters: {
      text: { type: "string", description: "Text to wait for (use textGone for disappearance)." },
      textGone: { type: "string", description: "Text whose disappearance to wait for." },
      time: { type: "number", description: "Seconds to wait unconditionally." },
    },
  },
  {
    slug: "sandbox-pw-console-messages",
    name: "Sandbox Browser Console Messages",
    upstreamName: "browser_console_messages",
    description:
      "Return all console messages logged in the page since navigation. " +
      "Useful for debugging frontend errors.",
    parameters: {},
  },
  {
    slug: "sandbox-pw-network-requests",
    name: "Sandbox Browser Network Requests",
    upstreamName: "browser_network_requests",
    description:
      "Return all network requests made by the page since navigation, with " +
      "URLs, status codes, and resource types.",
    parameters: {},
  },
  {
    slug: "sandbox-pw-close",
    name: "Sandbox Browser Close",
    upstreamName: "browser_close",
    description:
      "Close the current page. Subsequent navigations open a fresh page.",
    parameters: {},
  },
];

const STALE_PATTERNS = [
  /could not connect to the backend sandbox/i,
  /sandbox(?:claim)?.*not found/i,
  /ECONNREFUSED/i,
  /ECONNRESET/i,
  /HTTP request failed/i,
  /Streamable HTTP error/i, // the server restarted, or ended our session
  /fetch failed/i,
  /Target page, context or browser has been closed/i,
];

function makeSandboxPwTool(spec: PwToolSpec): ToolDefinition {
  return {
    slug: spec.slug,
    name: spec.name,
    description: spec.description,
    source: "custom:sandbox",
    configSchema: SANDBOX_CONFIG_SCHEMA,
    inputSchema: {
      type: "object",
      properties: spec.parameters,
      required: spec.required ?? [],
    },

    execute: (params, context) => callPw(spec, params, context),
  };
}

/** `addressChecked`: the caller had `refusedAddress` check this address. */
async function callPw(spec: PwToolSpec, params: Record<string, unknown>, context: ToolExecutionContext | undefined, addressChecked = false): Promise<string> {
  if (!context) return "Error: No execution context available.";
  const conversationId = context.meta?.["conversationId"];
  if (!conversationId) return "Error: No conversationId in context.";
  const storeKey = buildSandboxStoreKey(
    context.meta?.["userId"],
    sandboxConversationIdFromMeta(context.meta) ?? conversationId,
    context.meta?.["agentSlug"],
  );
  if (!storeKey) return "Error: No userId/conversationId in context.";

  // URL validation for navigate. Common upstream bug: chat UI renders a
  // markdown link as visible text "Open link" / similar, parent agent
  // extracts the visible text and passes it as the URL. Catch malformed
  // URLs here so the LLM gets a clear hint instead of an
  // "ERR_NAME_NOT_RESOLVED" / DNS error 30s later from chromium.
  if (spec.upstreamName === "browser_navigate") {
    const raw = (params as Record<string, unknown>)?.["url"];
    if (typeof raw !== "string" || raw.trim() === "") {
      return "Error: missing or empty `url` parameter for sandbox-pw-navigate.";
    }
    const url = raw.trim();
    // Reject URLs that look like UI placeholders ("Open link", "click here", etc.)
    // or are missing a scheme, or have whitespace inside the URL itself.
    try {
      const parsed = new URL(url);
      if (!["http:", "https:"].includes(parsed.protocol)) {
        return `Error: unsupported URL scheme '${parsed.protocol}'. Use http:// or https://. Got: ${url}`;
      }
      // /\s/ catches the "Open link" / "Open%20link"-after-scheme cases.
      if (/\s/.test(parsed.hostname) || parsed.hostname.includes("%20")) {
        return `Error: malformed hostname '${parsed.hostname}' in URL '${url}'. Looks like a UI placeholder ("Open link" etc.) was passed instead of an actual URL. Ask the user for the literal URL (e.g. http://localhost:5173).`;
      }
      // Catch the specific "https://https//..." double-scheme cookie.
      if (/^https?:\/\/https?[:/]/i.test(url)) {
        return `Error: URL has duplicated scheme: '${url}'. Pass a single http://... or https://... URL.`;
      }
    } catch {
      return `Error: '${url}' is not a valid URL. Pass a literal URL like http://localhost:5173, not visible link text.`;
    }
    const refusal = addressChecked ? null : await refusedAddress(url, context);
    if (refusal) return refusal;
  }

  const got = await getSandboxPwClient(storeKey, context, spec.upstreamName);
  if (!got.ok) return got.error.startsWith("Error:") ? got.error : `Error: ${got.error}`;

  const ended = got.session.callStarted();
  try {
    const result = await got.client.callTool({
      name: spec.upstreamName,
      arguments: upstreamArguments((params ?? {}) as Record<string, unknown>),
    });
    return toolResult((result.content ?? []) as ContentBlock[], spec.upstreamName);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (STALE_PATTERNS.some((re) => re.test(msg))) {
      evictSandboxPwClient(storeKey, got.session.id);
      return `Error: lost the browser connection (${msg}). Re-run sandbox-repo-setup if the sandbox was replaced; otherwise retry this tool.`;
    }
    return `Error: ${msg}`;
  } finally {
    ended();
  }
}

/** Open `url`, which `refusedAddress` let through, in the sandbox's browser. */
export const openCheckedAddress = (url: string, context: ToolExecutionContext | undefined): Promise<string> =>
  callPw(PW_TOOLS.find((t) => t.slug === "sandbox-pw-navigate")!, { url }, context, true);

export const SANDBOX_PW_TOOLS: ToolDefinition[] = PW_TOOLS.map(makeSandboxPwTool);
