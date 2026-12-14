/**
 * Signs the bot in and joins one Google Meet, without the backend or LiveKit:
 *
 *   pnpm --filter meet-bot join <meet-link> [minutes-to-stay]
 *
 * Logs each step and what the meeting shows, stays a few minutes (default 2), then
 * leaves. Captures no audio. Ctrl+C leaves early.
 */
import { openBrowser } from "./browser.js";
import { loadConfig } from "./config.js";
import { log } from "./log.js";
import { parseMeetingUrl } from "./meetingUrl.js";
import { captureScript, joinMeeting, leaveMeeting, readState, waitUntilInCall } from "./meetPage.js";
import { installSsoResponder, signInWithSso } from "./sso.js";

const [link, minutes = "2"] = process.argv.slice(2);
const meeting = link ? parseMeetingUrl(link) : null;
if (!meeting) {
  console.error("Usage: pnpm --filter meet-bot join <meet.google.com link> [minutes-to-stay]");
  process.exit(1);
}
const config = loadConfig();
if (!config.sso) {
  console.error("SSO isn't configured: set SSO_EMAIL and the profile's values in apps/meet-bot/.env.");
  process.exit(1);
}
const stayMs = Math.max(0.5, Number(minutes) || 2) * 60_000;

let cancelled = false;
process.on("SIGINT", () => {
  cancelled = true;
});

const context = await openBrowser(config);
let ok = false;
try {
  await context.addInitScript({ content: captureScript(config.botDisplayName) });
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
    await waitUntilInCall(page, 5 * 60_000, () => cancelled);
  }
  log.info("join_in_call", { meeting: meeting.code });
  ok = true;

  const until = Date.now() + stayMs;
  while (!cancelled && Date.now() < until) {
    const { inCall, participants, remoteAudioTracks, ended, removed } = await readState(page);
    log.info("join_state", { inCall, participants, remoteAudioTracks, ended, removed });
    if (!inCall || ended || removed) break;
    await page.waitForTimeout(10_000);
  }
  await leaveMeeting(page);
  log.info("join_left", { meeting: meeting.code });
} catch (error) {
  log.error("join_failed", { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) });
} finally {
  await context.close().catch(() => undefined);
}
process.exit(ok ? 0 : 1);
