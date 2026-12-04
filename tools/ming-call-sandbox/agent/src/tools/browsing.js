// Tools that act on the work window: the browser people see when the bot shares its screen.
import { CFG } from '../config.js';
import { openWork, workPage } from '../browsers.js';
import { sleep } from '../util.js';

const NOTHING_OPEN = 'Nothing is open on the shared screen yet.';

const SEARCH_URLS = {
  duckduckgo: (q) => 'https://duckduckgo.com/?q=' + encodeURIComponent(q),
  bing: (q) => 'https://www.bing.com/search?q=' + encodeURIComponent(q),
  google: (q) => 'https://www.google.com/search?q=' + encodeURIComponent(q),   // shows a captcha to automated browsers
};

export async function openWebsite(url) {
  return `Opened ${await openWork(/^https?:/.test(url) ? url : 'https://' + url)} on the shared screen.`;
}

export async function searchWeb(query) {
  const url = (SEARCH_URLS[CFG.searchEngine] || SEARCH_URLS.duckduckgo)(query);
  return `Showing web results for "${query}" on the shared screen (${await openWork(url)}).`;
}

const RESULT_LINKS = 'a[data-testid="result-title-a"], li.b_algo h2 a, a h3, h2 a[href], h3 a[href], .titleline > a, article a[href]';

// Opens the Nth result: search-engine result titles first, else headline links on the page.
export async function openResult(n) {
  if (!workPage) return NOTHING_OPEN;
  // Search engines fill in their results with JavaScript after the page loads.
  await workPage.waitForSelector(RESULT_LINKS, { timeout: 6000 }).catch(() => {});
  const href = await workPage.evaluate((n) => {
    const visible = (sel) => [...document.querySelectorAll(sel)].filter((a) => a.href && a.offsetParent !== null);
    let links = visible('a[data-testid="result-title-a"], li.b_algo h2 a');                                   // DuckDuckGo, Bing
    if (!links.length) links = [...document.querySelectorAll('a h3')].map((h) => h.closest('a')).filter((a) => a?.offsetParent !== null);   // Google
    if (!links.length) links = visible('h2 a[href], h3 a[href], .titleline > a, article a[href]');           // any page
    return links[n - 1]?.href || null;
  }, n);
  if (!href) return `There is no result number ${n} on the page.`;
  return `Opened result ${n}: ${await openWork(href)}.`;
}

const ORDINALS = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, '1st': 1, '2nd': 2, '3rd': 3, '4th': 4, '5th': 5 };

// Clicks the visible link, button or text matching `text`. "first link" / "second result" mean a
// position, not text on the page, so those go to openResult.
export async function clickText(text) {
  const position = /\b(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th|\d+)\b.*\b(link|result)s?\b/i.exec(text);
  if (position) return openResult(ORDINALS[position[1].toLowerCase()] || Number(position[1]) || 1);
  if (!workPage) return NOTHING_OPEN;
  for (const candidate of [workPage.getByRole('link', { name: text }), workPage.getByRole('button', { name: text }), workPage.getByText(text)]) {
    const el = candidate.first();
    if (await el.isVisible().catch(() => false)) {
      await el.click({ timeout: 5000 });
      await sleep(800);
      return `Clicked "${text}". Now on ${workPage.url()}.`;
    }
  }
  return `Couldn't find "${text}" on the page.`;
}

// Types into the focused field, or the first visible text box if nothing is focused.
export async function typeText(text, pressEnter) {
  if (!workPage) return NOTHING_OPEN;
  const focused = await workPage.evaluate(() => { const a = document.activeElement; return !!a && (a.isContentEditable || /^(INPUT|TEXTAREA)$/.test(a.tagName)); });
  if (!focused) {
    const box = workPage.locator('input[type=text]:visible, input[type=search]:visible, input:not([type]):visible, textarea:visible, [contenteditable=true]:visible').first();
    if (!(await box.count())) return 'There is no text box on the page.';
    await box.click();
  }
  await workPage.keyboard.type(text, { delay: 20 });
  if (pressEnter) await workPage.keyboard.press('Enter');
  return `Typed "${text}"${pressEnter ? ' and pressed Enter' : ''}.`;
}

export async function readPage() {
  if (!workPage) return NOTHING_OPEN;
  const { title, body } = await workPage.evaluate(() => ({ title: document.title, body: (document.querySelector('main, article') || document.body).innerText }));
  return `The shared screen shows "${title}" (${workPage.url()}). Its text begins: ${body.replace(/\s+/g, ' ').slice(0, 2500)}`;
}

export async function scrollPage(direction) {
  if (!workPage) return NOTHING_OPEN;
  await workPage.mouse.wheel(0, direction === 'up' ? -600 : 600);
  return `Scrolled ${direction === 'up' ? 'up' : 'down'}.`;
}

export async function goBack() {
  if (!workPage) return NOTHING_OPEN;
  await workPage.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
  return `Went back to ${workPage.url()}.`;
}
