/** GitHub growth and audience tools Claw adds to the github connector: listings only. The MCP service runs them (xyne-claw-mcp-common connector-tools/github-insights.ts). */
import type { ConnectorToolInfo as McpToolInfo } from "./types.js";

const OWNER_PROP = { type: "string", description: "Repository owner / org (e.g. juspay)" } as const;
const REPO_PROP = { type: "string", description: "Repository name (e.g. xyne-spaces)" } as const;

export const GITHUB_INSIGHTS_TOOLS: McpToolInfo[] = [
  {
    name: "github-list-stargazers",
    readOnly: true,
    description:
      "List the people who starred a repository, WITH the date each star was added, newest first by default. " +
      "Use this for 'who starred us', 'who starred us this week', or to pull an audience list out of a repo.\n\n" +
      "GitHub returns stargazers oldest-first and has no sort parameter, so recent stars live on the LAST page — this tool walks backwards for you. " +
      "Set `enrich: true` to attach each stargazer's name, company, location and follower count (batched via GraphQL, so 100 people cost 2 requests, not 100) " +
      "plus an aggregate breakdown of top companies and locations. Use `since`/`until` to bound the window and `summaryOnly` when you only want the counts.\n\n" +
      "Returns a manifest with `complete` — TRUE only when the whole matching set was enumerated, not a `max`-limited prefix. Check it before saying 'all N stargazers'. " +
      "For totals and growth rates over a long period use github-star-history instead; this tool is for the actual people.",
    inputSchema: {
      type: "object",
      properties: {
        owner: OWNER_PROP,
        repo: REPO_PROP,
        order: { type: "string", enum: ["newest", "oldest"], description: "Sort by star date. Default newest (walks back from the last page)." },
        since: { type: "string", description: "Only stars added on/after this ISO date (YYYY-MM-DD)." },
        until: { type: "string", description: "Only stars added on/before this ISO date (YYYY-MM-DD)." },
        max: { type: "number", description: "Maximum stargazers to return (default 200, cap 2000). `complete` reports whether the full set fit." },
        enrich: { type: "boolean", description: "Attach profile details (name, company, location, followers) and aggregate them. Default false." },
        summaryOnly: { type: "boolean", description: "Return counts and aggregates without the per-person rows. Default false." },
      },
      required: ["owner", "repo"],
    },
  },
  {
    name: "github-star-history",
    readOnly: true,
    description:
      "Star growth over time for a repository: weekly and daily add counts, 7/30/90-day totals with period-over-period change, best day, best week, and a trend verdict (accelerating / slowing / flat). " +
      "This is the tool for 'how fast are we growing', 'did the launch move the needle', or any star chart — NOT github-list-stargazers, which enumerates people and is capped by pagination depth.\n\n" +
      "Backed by GitHub's /stargazers/history endpoint plus the exact current count. If that endpoint is unavailable for the repo, the series is reconstructed from recent starred_at timestamps and the response sets `derived: true` — treat those older weeks as a floor, not a fact. " +
      "`format: \"series\"` adds the raw weekly (or daily) arrays and a cumulative star curve; the default summary is usually enough to answer in prose.",
    inputSchema: {
      type: "object",
      properties: {
        owner: OWNER_PROP,
        repo: REPO_PROP,
        weeks: { type: "number", description: "How many weeks of history to cover (default 52, max 260)." },
        granularity: { type: "string", enum: ["week", "day"], description: "Series granularity when format=series. Default week." },
        format: { type: "string", enum: ["summary", "series"], description: "summary = derived metrics only (default). series = include the raw arrays." },
      },
      required: ["owner", "repo"],
    },
  },
  {
    name: "github-stargazer-profiles",
    readOnly: true,
    description:
      "Profile the humans behind a repo's stars: who they work for, where they are, how big their own following is. " +
      "Answers 'what kind of people star us', 'are any of our stargazers from notable companies', and 'do these stars look organic'.\n\n" +
      "Give it owner+repo to profile that repo's stargazers (newest first), or pass an explicit `logins` list to profile specific accounts. " +
      "Returns aggregates — top companies, top locations, median followers, total follower reach, the 15 highest-follower accounts, and the share of accounts younger than 90 days " +
      "(a high young-account ratio is the usual signature of purchased stars). Set `includeRows: true` for the per-person table; by default only the rollup comes back so the payload stays small.",
    inputSchema: {
      type: "object",
      properties: {
        owner: OWNER_PROP,
        repo: REPO_PROP,
        logins: { type: "array", items: { type: "string" }, description: "Explicit GitHub usernames to profile. When set, owner/repo are optional." },
        limit: { type: "number", description: "How many stargazers to profile when reading from a repo (default 100, max 500)." },
        since: { type: "string", description: "Only profile people who starred on/after this ISO date (YYYY-MM-DD)." },
        order: { type: "string", enum: ["newest", "oldest"], description: "Which end of the stargazer list to profile. Default newest." },
        includeRows: { type: "boolean", description: "Include the per-person rows alongside the aggregates. Default false." },
      },
      required: [],
    },
  },
  {
    name: "github-repo-traffic",
    readOnly: true,
    description:
      "Repository traffic for the last 14 days: page views, unique visitors, git clones, unique cloners, the top 10 referring sites and the top 10 most-viewed paths. " +
      "This is reach rather than reaction — it shows people who looked or cloned without starring, and `topReferrers` is how you find out which blog post or HN thread is actually driving discovery.\n\n" +
      "IMPORTANT: GitHub only exposes traffic to tokens with PUSH access to the repository, and only keeps 14 days of it. A read-only PAT gets a 403 with that explanation. " +
      "If you need history beyond a fortnight, this must be captured periodically — the API cannot backfill.",
    inputSchema: {
      type: "object",
      properties: {
        owner: OWNER_PROP,
        repo: REPO_PROP,
        metrics: {
          type: "array",
          items: { type: "string", enum: ["views", "clones", "referrers", "paths"] },
          description: "Which traffic metrics to fetch. Default: all four.",
        },
        per: { type: "string", enum: ["day", "week"], description: "Bucket size for the views/clones series. Default day." },
      },
      required: ["owner", "repo"],
    },
  },
  {
    name: "github-repo-snapshot",
    readOnly: true,
    description:
      "One-call health snapshot of a repository: stars, forks, real watcher count, open issues, topics, license, primary language, default branch, creation date and days since the last push. " +
      "Use it as the baseline for any growth report or as a cheap 'how is repo X doing right now'.\n\n" +
      "Note GitHub's open_issues_count INCLUDES pull requests; pass `splitIssues: true` for the true open-issue vs open-PR split. " +
      "`includeLanguages` adds the language byte breakdown, `includeCommunity` adds GitHub's community health score and which of README / LICENSE / CONTRIBUTING / CODE_OF_CONDUCT / issue templates are missing — the concrete checklist for making a repo easier to adopt.",
    inputSchema: {
      type: "object",
      properties: {
        owner: OWNER_PROP,
        repo: REPO_PROP,
        splitIssues: { type: "boolean", description: "Resolve the true open issues vs open PRs split via search. Default false." },
        includeLanguages: { type: "boolean", description: "Include the language byte breakdown. Default false." },
        includeCommunity: { type: "boolean", description: "Include the community health score and missing community files. Default false." },
      },
      required: ["owner", "repo"],
    },
  },
  {
    name: "github-list-forks",
    readOnly: true,
    description:
      "List forks of a repository, newest first, flagging which ones are ACTIVE (commits landed after the fork was created) versus drive-by copies. " +
      "Forking is a stronger adoption signal than starring — a star is a bookmark, a fork is intent to use — and the active ratio tells you which of the two you are actually getting.\n\n" +
      "`since` bounds the window, `activeOnly` filters to forks with real work in them, and `enrich` attaches each fork owner's name, company and follower count so you can see which organisations are building on the project.",
    inputSchema: {
      type: "object",
      properties: {
        owner: OWNER_PROP,
        repo: REPO_PROP,
        sort: { type: "string", enum: ["newest", "oldest", "stargazers"], description: "Fork ordering. Default newest." },
        max: { type: "number", description: "Maximum forks to return (default 50, cap 500)." },
        since: { type: "string", description: "Only forks created on/after this ISO date (YYYY-MM-DD)." },
        activeOnly: { type: "boolean", description: "Only forks with commits after creation. Default false." },
        enrich: { type: "boolean", description: "Attach fork-owner profile details and aggregate them. Default false." },
      },
      required: ["owner", "repo"],
    },
  },
  {
    name: "github-release-downloads",
    readOnly: true,
    description:
      "Release asset download counts per release and per asset, plus the all-release total and the average per release. " +
      "For any project that ships binaries this is the closest thing GitHub has to a real usage number — stars are interest, downloads are use.\n\n" +
      "Pass `tag` for a single release, or `max` to cover the most recent N (default 20). " +
      "Counts cover uploaded RELEASE ASSETS only: source-tarball downloads, git clones (see github-repo-traffic) and package-registry installs (npm, PyPI, Docker Hub) are invisible to this endpoint.",
    inputSchema: {
      type: "object",
      properties: {
        owner: OWNER_PROP,
        repo: REPO_PROP,
        tag: { type: "string", description: "Fetch a single release by tag (e.g. v1.4.0) instead of the recent list." },
        max: { type: "number", description: "How many recent releases to include (default 20, cap 200)." },
        includeAssets: { type: "boolean", description: "Include the per-asset breakdown. Default true." },
      },
      required: ["owner", "repo"],
    },
  },
  {
    name: "github-repo-activity",
    readOnly: true,
    description:
      "Development activity from GitHub's computed stats: weekly commit volume, and the split between commits by the repo owner and commits from everyone else — the clearest single read on whether a project has a community or is a solo effort.\n\n" +
      "`metrics: [\"contributors\"]` adds the ranked contributor list with each person's first and last commit week and who is new in the last 90 days (rising maintainers, or a bus-factor warning). " +
      "These endpoints answer 202 while GitHub computes them; this tool polls through that, and says so in `notes` if the numbers are still not ready.",
    inputSchema: {
      type: "object",
      properties: {
        owner: OWNER_PROP,
        repo: REPO_PROP,
        metrics: {
          type: "array",
          items: { type: "string", enum: ["participation", "commit_activity", "contributors"] },
          description: "Which stats to fetch. Default: participation + commit_activity.",
        },
        weeks: { type: "number", description: "How many trailing weeks to summarise (default 12, max 52)." },
        topContributors: { type: "number", description: "How many contributors to list when metrics includes contributors (default 15)." },
      },
      required: ["owner", "repo"],
    },
  },
  {
    name: "github-community-pulse",
    readOnly: true,
    description:
      "Community engagement over a window: issues and PRs opened, PRs merged, issues closed, who merged their FIRST contribution, and the median time to first response on recent issues. " +
      "This is the metric that separates 'trended on HN for a day' from 'people are actually building on this' — and slow first-response time is the most common reason early contributors never come back.\n\n" +
      "Pass `excludeLogins` with the maintainer usernames so the counts reflect outside activity rather than your own team. " +
      "Runs on the search API (30 requests/minute), so first-time-contributor checks are capped at 15 authors and response latency samples the most recent issues — both caps are reported in the payload rather than silently applied.",
    inputSchema: {
      type: "object",
      properties: {
        owner: OWNER_PROP,
        repo: REPO_PROP,
        days: { type: "number", description: "Window size in days (default 30, max 365)." },
        excludeLogins: { type: "array", items: { type: "string" }, description: "Maintainer usernames to exclude, so counts reflect outside contributors." },
        includeNewContributors: { type: "boolean", description: "Identify first-time contributors among merged-PR authors. Default true." },
        responseLatency: { type: "boolean", description: "Sample recent issues for time-to-first-response. Default true." },
        maxIssuesSampled: { type: "number", description: "How many recent issues to sample for latency (default 20, cap 50)." },
      },
      required: ["owner", "repo"],
    },
  },
  {
    name: "github-compare-repos",
    readOnly: true,
    description:
      "Benchmark several repositories side by side: stars, forks, watchers, open issues, language, license, age, days since last push, and (by default) how many stars each gained in the last 30 days with the period-over-period change. " +
      "Use it to place a repo against its alternatives — absolute star counts say little without the comparison, and `relativeGrowthPct` (recent stars as a share of total) surfaces a small repo growing faster than a big one.\n\n" +
      "Accepts up to 10 repos as \"owner/repo\" strings. A repo that cannot be read comes back with an `error` field instead of failing the whole call.",
    inputSchema: {
      type: "object",
      properties: {
        repos: { type: "array", items: { type: "string" }, description: "Repositories to compare, as owner/repo strings. Max 10." },
        includeStarVelocity: { type: "boolean", description: "Include recent star velocity per repo. Default true." },
        velocityDays: { type: "number", description: "Star velocity window in days (default 30, max 180)." },
        includeReleases: { type: "boolean", description: "Include release count and total asset downloads. Default false." },
        includeActivity: { type: "boolean", description: "Include commits in the last 12 weeks. Default false." },
      },
      required: ["repos"],
    },
  },
];

/** True when `tool` is one of the insights tools. */
export function isGithubInsightsTool(tool: string): boolean {
  return GITHUB_INSIGHTS_TOOLS.some((t) => t.name === tool);
}
