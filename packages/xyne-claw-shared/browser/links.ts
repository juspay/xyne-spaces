/** Where each provider's own sign-in and install pages are. */
const HOSTS = {
  claude: ["claude.ai", "claude.com", "anthropic.com"],
  github: ["github.com"],
  openai: ["openai.com"],
  slack: ["slack.com"],
} as const;

/** `link` when it is an https page of `provider`'s own site; throws otherwise. For a link the server answers, before opening it. */
export function providerLink(provider: keyof typeof HOSTS, link: string): string {
  const url = URL.canParse(link) ? new URL(link) : null;
  const own = url?.protocol === "https:" && !url.username && !url.password && !url.port && HOSTS[provider].some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`));
  if (!own) throw new Error("This sign-in link isn't valid.");
  return url!.href;
}
