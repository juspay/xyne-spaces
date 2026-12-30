import { expect, test } from "vitest";
import { providerLink } from "./links";

test("a provider's own https pages are opened as they came", () => {
  for (const [provider, link] of [
    ["claude", "https://claude.ai/oauth/authorize?code=true&scope=a%20b"],
    ["claude", "https://platform.claude.com/oauth/authorize"],
    ["claude", "https://console.anthropic.com/oauth/authorize"],
    ["github", "https://github.com/login/device"],
    ["openai", "https://auth.openai.com/oauth/authorize?state=s"],
    ["slack", "https://slack.com/oauth/v2/authorize?client_id=1.2&state=s"],
  ] as const) expect(providerLink(provider, link)).toBe(link);
});

test("anything else isn't", () => {
  for (const link of [
    "http://github.com/login/device", "https://github.com.example.test/login", "https://notgithub.com/login", "https://user@github.com/login",
    "https://github.com:8443/login", "https://slack.com/oauth", "javascript:alert(1)", "/login/device", "",
  ]) expect(() => providerLink("github", link)).toThrow(/isn't valid/);
});
