// Signs the bot in through Xyne's normal email/password form, and fills first-time onboarding.
import { CFG } from '../config.js';
import { callPage } from '../browsers.js';
import { log, sleep } from '../util.js';

export async function ensureLoggedIn() {
  await callPage.goto(CFG.xyneUrl + '/', { waitUntil: 'domcontentloaded' });
  const password = callPage.locator('input[type=password][placeholder="Password"]');
  // The app briefly passes through /auth while it restores a saved session, so let it settle first.
  await sleep(6000);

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
  log('[xyne] signed in, at', callPage.url());
}
