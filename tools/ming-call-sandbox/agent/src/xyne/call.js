// Joining and leaving calls, and the call's own buttons (mic, screen share), driven through the
// dashboard's stable data-track-name attributes.
import { CFG } from '../config.js';
import { callPage } from '../browsers.js';
import { log, sleep } from '../util.js';

export const control = (name) => callPage.locator(`[data-track-name="${name}"]`).first();
export const inCall = () => control('END_CALL').isVisible().catch(() => false);

// Accepts a full invite link from any host, a /call/<id> path, or a bare id, and opens it on
// the configured dashboard.
function localCallUrl(link) {
  const id = String(link).trim().match(/\/call\/([^/?#]+)/)?.[1] || String(link).trim();
  return `${CFG.xyneUrl}/call/${id}`;
}

// Joins through the call link, like a person opening a shared link (links join muted), then
// unmutes. Screen sharing waits until someone asks for it. Returns false if already in a call:
// reloading the page then would drop the bot from it.
export async function joinCall(link) {
  const url = localCallUrl(link);
  if (await inCall()) { log('[xyne] already in a call, not rejoining', url); return false; }
  log('[xyne] joining', url);
  await callPage.goto(url, { waitUntil: 'commit', timeout: 90000 });   // generous: a Kata microVM is slower
  await control('MIC_TOGGLE').waitFor({ state: 'visible', timeout: 90000 });
  log('[xyne] in the call');
  await sleep(1500);
  await setMic(true);
  return true;
}

// Starts a call in a channel, like clicking its call button (used by test.sh to get a call
// without a person). `channel` is a dashboard URL or path: /<workspaceId>/chat/dir/<channelId>.
export async function startCall(channel) {
  if (await inCall()) { log('[xyne] already in a call'); return false; }
  const url = /^https?:/.test(channel) ? channel : `${CFG.xyneUrl}${channel.startsWith('/') ? '' : '/'}${channel}`;
  log('[xyne] starting a call in', url);
  await callPage.goto(url, { waitUntil: 'commit', timeout: 90000 });
  const trigger = control('Call_Trigger');
  await trigger.waitFor({ state: 'visible', timeout: 90000 });
  if (/part of the channel/i.test((await trigger.getAttribute('aria-label')) || '')) {   // only members can start calls
    await callPage.getByRole('button', { name: /join (channel|#?\w+)/i }).first().click();
    await sleep(3000);
  }
  await trigger.click();
  const confirm = callPage.getByRole('button', { name: 'Okay' });
  await confirm.waitFor({ state: 'visible', timeout: 10000 }).then(() => confirm.click()).catch(() => {});
  await control('END_CALL').waitFor({ state: 'visible', timeout: 90000 });
  log('[xyne] in the call');
  await sleep(1500);
  await setMic(true);
  return true;
}

export async function leaveCall() {
  await control('END_CALL').click().catch(() => {});
  log('[xyne] left the call');
}

// Clicks a call toggle until its aria-pressed reads `pressedWhenDone`; skips disabled buttons
// (screen share is disabled while the call whiteboard is open).
async function toggleUntil(name, pressedWhenDone, label) {
  const button = control(name);
  if ((await button.getAttribute('aria-disabled')) === 'true' || (await button.isDisabled().catch(() => false))) {
    log(`[xyne] ${label}: skipped (${(await button.getAttribute('aria-label')) || 'button disabled'})`);
    return false;
  }
  const done = async () => ((await button.getAttribute('aria-pressed')) === 'true') === pressedWhenDone;
  for (let attempt = 0; attempt < 3 && !(await done()); attempt++) {
    await button.click();
    await sleep(2500);
  }
  const ok = await done();
  log(`[xyne] ${label}: ${ok ? 'ok' : 'FAILED (button did not change)'}`);
  return ok;
}

export const setMic = (on) => toggleUntil('MIC_TOGGLE', !on, on ? 'mic on' : 'mic off');   // aria-pressed means muted
export const shareScreen = (on) => toggleUntil('TOGGLE_SCREEN_SHARE', on, on ? 'screen share on' : 'screen share off');
