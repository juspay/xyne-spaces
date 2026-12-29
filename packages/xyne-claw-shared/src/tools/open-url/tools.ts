import type { ToolDefinition } from "../types.js";
import { refusedAddress } from "../browser-address.js";
import { openCheckedAddress } from "../sandbox-pw/tools.js";

export const openUrl: ToolDefinition = {
  slug: "open-url",
  name: "Open URL",
  description:
    "Open a web page for the user. Opens the page in the sandbox browser, on the server, and returns the page snapshot so you can keep working with it. " +
    "Use it when the user asks to open, launch, visit, or go to a specific page or link. Pass the absolute http(s) URL in `url`.",
  source: "custom:open-url",
  inputSchema: {
    type: "object",
    properties: {
      url: { type: "string", description: "Absolute http(s) URL to open, e.g. https://www.google.com" },
      title: { type: "string", description: "Optional short label for the link." },
    },
    required: ["url"],
  },
  async execute(params, context) {
    const url = typeof params["url"] === "string" ? params["url"].trim() : "";
    const refusal = await refusedAddress(url, context);
    if (refusal) return refusal;
    const result = await openCheckedAddress(url, context);
    if (result.startsWith("Error")) return result;
    return `Opened ${url} in the sandbox browser.\n${result}`;
  },
};
