/**
 * Signs the bot in and joins one Google Meet, without the backend:
 *
 *   ALLOW_DIRECT=true pnpm --filter meet-bot-runner dev     (in another terminal)
 *   pnpm --filter meet-bot join <meet-link> [minutes-to-stay]
 *
 * Logs each step and what the meeting shows, stays a few minutes (default 2), then leaves. Ctrl+C
 * leaves early. With a ticket in MEET_TICKET, the Meet relay (MEET_RELAY_URL) hears the meeting, and
 * what it and Chrome each get is logged too.
 */
import { loadConfig } from "./config.js";
import { log } from "./log.js";
import { parseMeetingUrl } from "./meetingUrl.js";
import { joinMeeting, leaveMeeting, readConnection, readState, waitUntilInCall, watchScript } from "./meetPage.js";
import { Relay } from "./relay.js";
import { borrowBrowser } from "./runner.js";
import { installSsoResponder, signInWithSso } from "./sso.js";

const [link, minutes = "2"] = process.argv.slice(2);
const meeting = link ? parseMeetingUrl(link) : null;
if (!meeting) {
  console.error("Usage: pnpm --filter meet-bot join <meet.google.com link> [minutes-to-stay]");
  process.exit(1);
}
const config = await loadConfig();
if (!config.sso) {
  console.error("SSO isn't configured: set SSO_EMAIL and the profile's values in apps/meet-bot/.env.");
  process.exit(1);
}
const stayMs = Math.max(0.5, Number(minutes) || 2) * 60_000;

let cancelled = false;
process.on("SIGINT", () => {
  cancelled = true;
});

const { MEET_TICKET } = process.env;
const relay = MEET_TICKET ? new Relay("join", { meetTicket: async () => MEET_TICKET }, config.meetRelayUrl) : null;
const { context, giveBack } = await borrowBrowser(config, "join", relay ? await relay.open() : null);
let ok = false;
try {
  await relay?.install(context);
  await context.addInitScript({ content: watchScript(config.botDisplayName) });
  const page = await context.newPage();
  page.on("crash", () => log.error("join_page_crashed"));
  page.on("close", () => log.warn("join_page_closed", { cancelled }));
  context.browser()?.on("disconnected", () => log.warn("join_browser_disconnected"));
  const lastSsoError = await installSsoResponder(page, config.sso);
  await signInWithSso(page, config.sso, meeting.url, lastSsoError);
  if (!page.url().startsWith(meeting.url)) {
    await page.goto(meeting.url, { waitUntil: "domcontentloaded", timeout: 60_000 });
  }
  log.info("join_meet_opened", { meeting: meeting.code });

  const joined = await joinMeeting(page);
  log.info("join_clicked", { result: joined });
  if (joined === "asked") {
    log.info("join_waiting_room", { hint: "someone in the meeting has to admit the bot" });
  }
  // Even after "Join now" Meet can still be connecting.
  await waitUntilInCall(page, joined === "asked" ? 5 * 60_000 : 45_000, () => cancelled);
  log.info("join_in_call", { meeting: meeting.code });
  ok = true;
  await relay?.start(page);

  const until = Date.now() + stayMs;
  while (!cancelled && Date.now() < until) {
    const { inCall, participants, ended, removed } = await readState(page);
    log.info("join_state", { inCall, participants, ended, removed });
    if (relay) log.info("join_relay", { ...relay.stats(), lost: relay.lost, ...(await readConnection(page)) });
    if (!inCall || ended || removed) break;
    await page.waitForTimeout(10_000);
  }
  await leaveMeeting(page);
  log.info("join_left", { meeting: meeting.code });
} catch (error) {
  const open = context.pages()[0];
  if (open) log.warn("join_chrome", await readConnection(open));
  log.error("join_failed", { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) });
} finally {
  giveBack();
  relay?.close();
}
process.exit(ok ? 0 : 1);
