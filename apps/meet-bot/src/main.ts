/**
 * The Xyne Automatic bot service: the backend sends it into Google Meets
 * (POST /sessions), it reports back on each one. See README.md.
 */
import { backendClient } from "./backendClient.js";
import { loadConfig } from "./config.js";
import { log } from "./log.js";
import { createBotServer } from "./server.js";
import { MeetSession } from "./session.js";

const config = loadConfig();
const missing = [
  !config.apiKey && "MEET_BOT_API_KEY",
  !config.backendUrl && "BACKEND_URL",
  !config.sso && "SSO_EMAIL",
].filter(Boolean);
if (missing.length > 0) {
  log.error("not_configured", { missing, hint: "see apps/meet-bot/README.md" });
  process.exit(1);
}

const server = createBotServer(config, (request, callbackToken) =>
  new MeetSession(request, config, backendClient(config, { sessionId: request.sessionId, callbackToken })),
);
server.listen(config.port, () => {
  log.info("meet_bot_listening", {
    port: config.port,
    backendUrl: config.backendUrl,
    sso: config.sso?.email,
    maxSessions: config.maxConcurrentSessions,
  });
});

// Leave meetings and report them ended, so the backend doesn't keep waiting on them.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    log.info("shutting_down", { signal });
    server.close();
    void server.stopSessions(15_000).finally(() => process.exit(0));
  });
}
