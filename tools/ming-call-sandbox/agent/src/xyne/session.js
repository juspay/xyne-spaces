// Signs the bot in through Xyne's normal email/password form, and fills first-time onboarding.
import { CFG } from '../config.js';
import { callPage } from '../browsers.js';
import { log, sleep } from '../util.js';

export async function ensureLoggedIn() {
  await callPage.goto(CFG.xyneUrl + '/', { waitUntil: 'commit', timeout: 90000 });
  const password = callPage.locator('input[type=password][placeholder="Password"]');
  const signedInApp = callPage.locator('[data-track-name="OPEN_SEARCH"], [data-track-name="Open_Switcher"]').first();
  // Wait for whichever shows up: the login form, or the app (a saved session). Slow machines and
  // Kata microVMs can take tens of seconds; the app also passes through /auth while restoring a session.
  await Promise.race([
    password.waitFor({ state: 'visible', timeout: 60000 }),
    signedInApp.waitFor({ state: 'visible', timeout: 60000 }),
  ]).catch(() => {});

  if (await password.isVisible().catch(() => false)) {
    log('[xyne] signing in as', CFG.email);
    await callPage.locator('input[type=email][placeholder="Email address"]').last().fill(CFG.email);
    await password.fill(CFG.password);
    await callPage.locator('button[type=submit]', { hasText: 'Sign In' }).click();
    await callPage.waitForURL((u) => !/\/auth/.test(u.pathname), { timeout: 30000 });
  }

  if (/\/onboarding/.test(callPage.url())) {          // first sign-in asks for a name and role
    log('[xyne] filling onboarding');
    await callPage.locator('input').first().fill('Ming');
    await callPage.getByPlaceholder('Ex: Product Manager').fill('AI teammate').catch(() => {});
    await callPage.getByRole('button', { name: /Next/ }).click();
    await sleep(2000);
  }
  if (/\/auth/.test(callPage.url())) throw new Error(`still on the sign-in page (${callPage.url()})`);
  log('[xyne] signed in, at', callPage.url());
}
