// Ming's tools: a headless Chromium it browses in (and shares, ./screen.ts), and web search.
import { chromium, type Page } from 'playwright-core';
import { CFG, log } from './config.ts';
import { isSharing, setScreenShare } from './screen.ts';

export let page: Page | null = null;   // the one browser page; what the screen share shows

type Args = Record<string, unknown>;
const fn = (name: string, description: string, properties: Args = {}, required: string[] = []) =>
  ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
export const TOOL_SCHEMAS = [
  fn('search_web', 'Search the web and show the results.', { query: { type: 'string' } }, ['query']),
  fn('open_website', 'Open a web page.', { url: { type: 'string' } }, ['url']),
  fn('open_result', 'Open the Nth search result or link on the current page (1 = first).', { position: { type: 'integer' } }, ['position']),
  fn('read_page', 'Read what the current page says, to answer questions about it or summarise it.'),
  fn('scroll_page', 'Scroll the current page.', { direction: { type: 'string', enum: ['down', 'up'] } }, ['direction']),
  fn('go_back', 'Go back to the previous page.'),
  fn('set_screen_share', 'Start or stop sharing the browser in the call.', { on: { type: 'boolean' } }, ['on']),
];

async function open(url: string): Promise<string> {
  if (!page) {
    const browser = await chromium.launch({ executablePath: CFG.chrome, headless: true, args: ['--no-sandbox'] });
    page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  }
  log('[tools] opening', url);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch((e: Error) => log('[tools] goto:', e.message));
  return page.url();
}

const RESULT_LINKS = 'a[data-testid="result-title-a"], li.b_algo h2 a, h2 a[href], h3 a[href], article a[href]';

async function run(name: string, args: Args, spoken: string): Promise<string> {
  if (name === 'search_web') return `Showing results for "${args.query}": ${await open('https://duckduckgo.com/?q=' + encodeURIComponent(String(args.query)))}`;
  if (name === 'open_website') return `Opened ${await open(/^https?:/.test(String(args.url)) ? String(args.url) : `https://${args.url}`)}.`;
  if (name === 'set_screen_share') {
    // The router sometimes reads "next slide" as "stop sharing", so stopping needs the words.
    if (!args.on && !/\b(stop|turn off|end)\b.*\bshar/i.test(spoken)) return 'Screen sharing stays on: nobody asked to stop it.';
    if (args.on && !page) await open(CFG.openUrl);
    await setScreenShare(!!args.on, page!);
    return `Screen sharing is ${isSharing() ? 'on' : 'off'}.`;
  }
  if (!page) return 'Nothing is open in the browser yet.';
  if (name === 'open_result') {
    await page.waitForSelector(RESULT_LINKS, { timeout: 6000 }).catch(() => {});
    const href = await page.evaluate(([sel, n]) => [...document.querySelectorAll<HTMLAnchorElement>(sel)]
      .filter((a) => a.href && a.offsetParent)[n - 1]?.href, [RESULT_LINKS, Number(args.position) || 1] as const);
    return href ? `Opened ${await open(href)}.` : `There is no result number ${args.position}.`;
  }
  if (name === 'read_page') {
    const text = await page.evaluate(() => ((document.querySelector('main, article') || document.body) as HTMLElement).innerText);
    return `The page "${await page.title()}" (${page.url()}) says: ${text.replace(/\s+/g, ' ').slice(0, 2500)}`;
  }
  if (name === 'scroll_page') { await page.mouse.wheel(0, args.direction === 'up' ? -600 : 600); return `Scrolled ${args.direction}.`; }
  if (name === 'go_back') { await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {}); return `Went back to ${page.url()}.`; }
  return `Unknown tool ${name}.`;
}

// One at a time: they share the one page.
let queue: Promise<unknown> = Promise.resolve();
export function runTool(name: string, args: Args, spoken = ''): Promise<string> {
  const result = queue.then(() => run(name, args, spoken)).catch((e: Error) => `That failed: ${e.message}`);
  queue = result;
  return result;
}
