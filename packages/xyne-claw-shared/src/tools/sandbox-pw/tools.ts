/**
 * sandbox-pw-* tools: a Chromium inside the conversation's sandbox, driven by the Playwright MCP
 * server that runs there. The data plane writes each call's command and reads its result
 * (sandbox_browser.rs in the private repo): the runtime carries both sealed.
 */

import type { ToolDefinition } from "../types.js";
import { callSandboxTool } from "../sandbox/tools.js";

/** More than a call waits for the browser, and for one before it. */
const CALL_TIMEOUT_MS = 90_000;

interface PwToolSpec {
  slug: string;
  name: string;
  description: string;
  parameters: Record<string, { type: string; description: string }>;
  required?: string[];
}

const PW_TOOLS: PwToolSpec[] = [
  {
    slug: "sandbox-pw-navigate",
    name: "Sandbox Browser Navigate",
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
    description:
      "Return the current page's accessibility tree (ARIA snapshot). Use this to " +
      "find element refs/selectors before clicking or typing. Cheaper than a " +
      "screenshot; preferred for navigation.",
    parameters: {},
  },
  {
    slug: "sandbox-pw-click",
    name: "Sandbox Browser Click",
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
    description:
      "Wait for text to appear / disappear or for a fixed time. Use BEFORE " +
      "snapshot/screenshot if the page is still loading.",
    parameters: {
      text: { type: "string", description: "Text to wait for (use textGone for disappearance)." },
      textGone: { type: "string", description: "Text whose disappearance to wait for." },
      time: { type: "number", description: "Seconds to wait unconditionally, at most 60." },
    },
  },
  {
    slug: "sandbox-pw-console-messages",
    name: "Sandbox Browser Console Messages",
    description:
      "Return all console messages logged in the page since navigation. " +
      "Useful for debugging frontend errors.",
    parameters: {},
  },
  {
    slug: "sandbox-pw-network-requests",
    name: "Sandbox Browser Network Requests",
    description:
      "Return all network requests made by the page since navigation, with " +
      "URLs, status codes, and resource types.",
    parameters: {},
  },
  {
    slug: "sandbox-pw-close",
    name: "Sandbox Browser Close",
    description:
      "Close the current page. Subsequent navigations open a fresh page.",
    parameters: {},
  },
];

function makeSandboxPwTool(spec: PwToolSpec): ToolDefinition {
  const texts = Object.keys(spec.parameters).filter((name) => spec.parameters[name]!.type === "string");
  return {
    slug: spec.slug,
    name: spec.name,
    description: spec.description,
    source: "custom:sandbox",
    inputSchema: {
      type: "object",
      properties: spec.parameters,
      required: spec.required ?? [],
    },

    async execute(params, context) {
      const missing = texts.filter((name) => spec.required?.includes(name) && name !== "element" && name !== "text" && !params[name]);
      if (missing.length > 0) return `Error: ${missing.join(", ")} required.`;
      const args: Record<string, unknown> = Object.fromEntries(texts.map((name) => [name, params[name] ?? ""]));
      for (const [name, { type }] of Object.entries(spec.parameters)) if (type !== "string" && typeof params[name] === type) args[name] = params[name];
      if (typeof args["time"] === "number") args["time"] = Math.min(Math.max(args["time"], 0), 60);
      return callSandboxTool(context, spec.slug.replace("sandbox-pw-", "browser-"), args, CALL_TIMEOUT_MS);
    },
  };
}

export const SANDBOX_PW_TOOLS: ToolDefinition[] = PW_TOOLS.map(makeSandboxPwTool);
