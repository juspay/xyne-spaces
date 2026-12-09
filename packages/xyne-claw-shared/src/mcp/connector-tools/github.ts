/** GitHub tools Claw adds to the github connector: listings only. The MCP service runs them (xyne-claw-mcp-common connector-tools/github.ts). */
import type { ConnectorToolInfo as McpToolInfo } from "./types.js";

export const GITHUB_CUSTOM_TOOLS: McpToolInfo[] = [
  {
    name: "upload-pr-attachment",
    description:
      "Upload proof-of-test media (screenshot or screen recording) to GitHub's attachment CDN and get back markdown to embed in a PR body or issue comment. " +
      "Nothing is committed to a branch, so proof media never enters the repo's history.\n\n" +
      "IMAGES AND VIDEO ONLY: png, jpg, gif, webp, svg, mp4, webm, mov. GitHub rejects pdf, zip, txt, log, json and csv outright — " +
      "for a log or other non-media artifact, paste the relevant excerpt into the PR body as a fenced code block instead.\n\n" +
      "Pass the bytes via `fileData` (base64). For screenshots from `sandbox-pw-screenshot`, or any file read with `sandbox-read-file`, the bytes are returned inline in the tool result — pass that base64 string here. " +
      "`fileName` is required and its EXTENSION decides the content type.\n\n" +
      "Videos: record with Playwright, then transcode webm to mp4 (`ffmpeg -i in.webm -c:v libx264 -pix_fmt yuv420p out.mp4`) for broad playback. " +
      "The returned markdown puts a video URL on its own bare line because that is what makes GitHub render a player — `![](...)` does not.\n\n" +
      "Pass `prNumber` to also post the markdown as a comment on that PR/issue. " +
      "The asset inherits the repository's visibility, so for a private repo the URL only renders for people who can already see the repo.",
    inputSchema: {
      type: "object",
      properties: {
        owner: { type: "string", description: "Repository owner / org (e.g. juspay)" },
        repo: { type: "string", description: "Repository name (e.g. xyne-spaces)" },
        fileData: { type: "string", description: "Base64-encoded file bytes. Use the bytes from sandbox-pw-screenshot's [ATTACHMENT:...] payload or sandbox-read-file's [INSPECT:...] payload." },
        fileName: { type: "string", description: "Filename for the upload, e.g. login-flow.mp4. The extension sets the content type." },
        prNumber: { type: "number", description: "Optional PR or issue number. When set, the markdown is also posted as a comment there." },
        caption: { type: "string", description: "Alt text / caption. Defaults to the filename." },
      },
      required: ["owner", "repo", "fileData", "fileName"],
    },
  },
];
