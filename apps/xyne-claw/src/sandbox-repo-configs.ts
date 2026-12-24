import { disabledSandboxTools, getRepoConfigsFor, setRepoConfigLoader, type RepoConfigMap } from "xyne-claw-shared";
import { SERVER } from "./config.js";
import { createLogger } from "./logger.js";
import { clawAuthHeaders, currentRunSessionToken, decodeSessionTokenPayload } from "./run-credentials.js";
import { internalFetch } from "./safe-fetch.js";

const log = createLogger("sandbox-repo-configs");

const FETCH_TIMEOUT_MS = 5_000;

/** The current run's profiles (its org's and workspace's); claw-auth reads the run from its token. */
async function fetchRepoConfigs(): Promise<RepoConfigMap> {
  const url = `${SERVER.authServiceUrl}/claw/api/v1/internal/sandbox-repos`;
  const res = await internalFetch(url, {
    headers: clawAuthHeaders("GET", url),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`sandbox-repos ${res.status}`);
  const body = (await res.json()) as { success?: boolean; data?: RepoConfigMap; error?: string };
  if (!body.success || !body.data || typeof body.data !== "object") {
    throw new Error(`sandbox-repos invalid response${body.error ? `: ${body.error}` : ""}`);
  }
  return body.data;
}

export function installSandboxRepoConfigLoader(): void {
  // kept per run and agent (an agent the run called shares its session, with a token of its own):
  // outside a run there is no token, and only the built-ins apply
  const runOf = () => {
    const token = currentRunSessionToken();
    const run = token ? decodeSessionTokenPayload(token) : null;
    return run?.sid ? `${run.sid}:${run.aslug ?? ""}` : undefined;
  };
  setRepoConfigLoader(async () => {
    try {
      return await fetchRepoConfigs();
    } catch (err) {
      // once per run per retry window (repo-config-source.ts): its pinned profile may be missing until one succeeds
      log.warn(`[sandbox-repo-configs] fetch failed run=${runOf() ?? "-"}, using the last loaded ones, if any: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  }, runOf);
}

export async function disabledAgentSandboxTools(
  run: { restrictedMode: boolean; readOnlyJob: boolean; forceReadOnlySandbox: boolean; workspaceId: string | undefined },
  config: Record<string, unknown>,
) {
  const { restrictedMode, readOnlyJob, workspaceId } = run;
  const forceReadOnlySandbox = run.forceReadOnlySandbox || config["forceReadOnlySandbox"] === true;
  const repo = typeof config["sandboxRepo"] === "string" ? config["sandboxRepo"].trim() : "";
  const pinnedProfile = !forceReadOnlySandbox && (restrictedMode || readOnlyJob) && repo
    ? (await getRepoConfigsFor(workspaceId))[repo]
    : undefined;
  return disabledSandboxTools({ restrictedMode, readOnlyJob, forceReadOnlySandbox }, pinnedProfile);
}
