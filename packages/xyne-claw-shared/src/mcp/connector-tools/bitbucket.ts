/** Bitbucket tools Claw adds to the bitbucket connector, and the deployment's Bitbucket server. The MCP service runs the tools (xyne-claw-mcp-common connector-tools/bitbucket.ts). */
import type { ConnectorToolInfo as McpToolInfo } from "./types.js";

/**
 * The one Bitbucket server connections may reach: the deployment's BITBUCKET_BASE_URL
 * (it may be in-cluster). Pinned, not a per-connection field, so a connection can't send
 * its token, or point the tools, anywhere else. No in-repo default.
 */
export const DEFAULT_BITBUCKET_BASE_URL = (process.env["BITBUCKET_BASE_URL"] ?? "").replace(/\/+$/, "");

/** The configured Bitbucket base URL; refuses when the deployment set none. */
export function bitbucketBaseUrl(): string {
  if (!DEFAULT_BITBUCKET_BASE_URL) throw new Error("Bitbucket is not configured on this deployment (BITBUCKET_BASE_URL)");
  return DEFAULT_BITBUCKET_BASE_URL;
}

export const BITBUCKET_CUSTOM_TOOLS: McpToolInfo[] = [
  {
    name: "upload-pr-screenshot",
    description:
      "Upload a screenshot to a Bitbucket pull request. Returns a markdown image link that can be embedded in the PR description.\n\n" +
      "Pass the image bytes via `fileData` (base64). For screenshots taken with `sandbox-pw-screenshot`, the bytes are returned inline in the tool result — pass that base64 string here. " +
      "`fileName` is required (used for the upload filename and the markdown alt text).",
    inputSchema: {
      type: "object",
      properties: {
        projectKey: { type: "string", description: "Bitbucket project key (e.g. XYNE)" },
        repoSlug: { type: "string", description: "Repository slug (e.g. xyne-spaces)" },
        prId: { type: "string", description: "Pull request ID (number as string)" },
        fileData: { type: "string", description: "Base64-encoded image bytes. Use the bytes from sandbox-pw-screenshot's [ATTACHMENT:...] payload." },
        fileName: { type: "string", description: "Filename to use for the upload (e.g. page.png)." },
        mimeType: { type: "string", description: "MIME type of the image (default: image/png)" },
        caption: { type: "string", description: "Caption/alt text for the image" },
      },
      required: ["projectKey", "repoSlug", "prId", "fileData"],
    },
  },
  {
    name: "get-pr-comments",
    description:
      "Get ALL comments on a Bitbucket pull request, paginated. Bypasses the upstream MCP's 20-comment cap on its PR-comments tool by walking the activities API directly. " +
      "Returns a flat list of comments with replies, comment state (resolved/open), inline-anchor info (file path, line, lineType), and IDs/parent IDs so the agent can reconstruct threads. " +
      "Use `includeDeleted=true` to also include comments marked as deleted (default: false — deleted comments are filtered out).",
    inputSchema: {
      type: "object",
      properties: {
        projectKey: { type: "string", description: "Bitbucket project key (e.g. XYNE)" },
        repoSlug: { type: "string", description: "Repository slug (e.g. xyne-spaces)" },
        prId: { type: "string", description: "Pull request ID (number as string)" },
        maxComments: {
          type: "number",
          description: "Safety cap on total comments returned (default: 500). Increase only if you really need it — large PRs can have thousands of activity rows.",
        },
        includeDeleted: {
          type: "boolean",
          description: "Include comments whose text is the soft-delete placeholder. Default: false.",
        },
      },
      required: ["projectKey", "repoSlug", "prId"],
    },
  },

  {
    name: "list-pull-requests",
    description:
      "List pull requests with SERVER-SIDE filtering by state and target branch, walking every page to completion. " +
      "Use this instead of listing PRs page-by-page and filtering client-side — Bitbucket Server filters target branch natively " +
      "(`at=refs/heads/<branch>&direction=INCOMING`), so client-side filtering silently under-counts whenever a page boundary falls " +
      "inside the filtered set.\n\n" +
      "Returns a MANIFEST built for provable completeness: the exact PR id list, the count, and a `complete` flag that is true ONLY when " +
      "Bitbucket reported isLastPage (i.e. the whole result set was enumerated, not truncated by `max`). Every returned PR is also " +
      "re-checked client-side against `targetBranch`; any mismatch is reported in `targetBranchMismatches` rather than silently dropped. " +
      "If you need 'the last N merged PRs into branch X', call this once with state=MERGED, targetBranch=X, order=NEWEST, max=N.",
    inputSchema: {
      type: "object",
      properties: {
        projectKey: { type: "string", description: "Bitbucket project key (e.g. JBIZ)" },
        repoSlug: { type: "string", description: "Repository slug (e.g. ardra-b2b)" },
        state: {
          type: "string",
          enum: ["MERGED", "OPEN", "DECLINED", "ALL"],
          description: "PR state filter. Default MERGED.",
        },
        targetBranch: {
          type: "string",
          description: "Destination branch name (e.g. vpa-beta) — bare name or refs/heads/<name>. Filtered server-side.",
        },
        order: { type: "string", enum: ["NEWEST", "OLDEST"], description: "Sort order. Default NEWEST." },
        max: { type: "number", description: "Maximum PRs to return (default 1000). `complete` reports whether the full set fit." },
        idsOnly: { type: "boolean", description: "Return only the id manifest, omitting per-PR rows. Default false." },
      },
      required: ["projectKey", "repoSlug"],
    },
  },

  {
    name: "get-pr-template",
    description:
      "Fetch a repository's pull-request description template so a bot can pre-fill a PR body. " +
      "Bitbucket Data Center has no native PR-template API, so this reads a template FILE from the repo. " +
      "By default it probes common paths (PULL_REQUEST_TEMPLATE.md, .bitbucket/, docs/, .github/) and returns " +
      "the first that exists. Pass `path` to fetch one explicit file (no probing); pass `at` to pin a " +
      "branch/tag/commit (defaults to the repo default branch). Returns JSON: " +
      "{ found, path, at, content, triedPaths }. found=false means no template exists \u2014 handle that case.",
    inputSchema: {
      type: "object",
      properties: {
        projectKey: { type: "string", description: "Bitbucket project key (e.g. XYNE)" },
        repoSlug: { type: "string", description: "Repository slug (e.g. xyne-spaces)" },
        at: { type: "string", description: "Optional branch/tag/commit to read from. Defaults to the repo default branch." },
        path: { type: "string", description: "Optional explicit template file path. If set, only this path is fetched (no probing)." },
      },
      required: ["projectKey", "repoSlug"],
    },
  },
];
