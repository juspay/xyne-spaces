import { callEnv } from "./call-env.js";
/** Settings read from process.env on each access, with the same names and defaults as claw-auth's CONFIG. */
const vespaQuery = (): string => (callEnv("VESPA_QUERY_ENDPOINT") ?? "http://localhost:8081").replace(/\/+$/, "");

export const SERVER_ENV = {
  get isProduction(): boolean {
    return callEnv("NODE_ENV") === "production";
  },
  get xyneClawUrl(): string {
    return callEnv("XYNE_CLAW_URL") ?? "http://localhost:3002";
  },
  /** Public Spaces URL for links people click. */
  get spacesAppUrl(): string {
    return (
      callEnv("PUBLIC_SPACES_URL") ??
      callEnv("SPACES_APP_URL") ??
      callEnv("VITE_XYNE_BACKEND_URL") ??
      callEnv("SPACES_BACKEND_URL") ??
      ""
    );
  },
  /** The second brain's tools (spaces-brain-*): listed only with BRAIN_SEARCH on; the backend needs ENABLE_BRAIN_SEARCH too. */
  get brainSearch(): boolean {
    return ["1", "true", "on", "yes"].includes((callEnv("BRAIN_SEARCH") ?? "").trim().toLowerCase());
  },
  /**
   * The second brain's build tools (spaces-brain-start-build, -add-call, -write-page, -finish-build):
   * listed only with BRAIN_SEARCH and BRAIN_WRITE on; the backend needs ENABLE_BRAIN_INGEST too.
   */
  get brainWrite(): boolean {
    return ["1", "true", "on", "yes"].includes((callEnv("BRAIN_WRITE") ?? "").trim().toLowerCase());
  },
  get vespaQueryEndpoint(): string {
    return vespaQuery();
  },
  get vespaConfigEndpoint(): string {
    const explicit = callEnv("VESPA_CONFIG_ENDPOINT");
    if (explicit) return explicit.replace(/\/+$/, "");
    try {
      const u = new URL(vespaQuery());
      u.port = "19071";
      return u.toString().replace(/\/+$/, "");
    } catch {
      return "http://localhost:19071";
    }
  },
  get vespaConfigTenant(): string {
    return callEnv("VESPA_CONFIG_TENANT") ?? "default";
  },
  get vespaConfigApplication(): string {
    return callEnv("VESPA_CONFIG_APPLICATION") ?? "default";
  },
  get vespaConfigEnvironment(): string {
    return callEnv("VESPA_CONFIG_ENVIRONMENT") ?? "default";
  },
  get vespaConfigRegion(): string {
    return callEnv("VESPA_CONFIG_REGION") ?? "default";
  },
  get vespaConfigInstance(): string {
    return callEnv("VESPA_CONFIG_INSTANCE") ?? "default";
  },
};
