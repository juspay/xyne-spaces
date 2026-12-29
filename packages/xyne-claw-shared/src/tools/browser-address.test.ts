import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const callTool = vi.hoisted(() => vi.fn());
vi.mock("./sandbox-pw/client.js", () => ({
  getSandboxPwClient: async () => ({ ok: true, client: { callTool }, session: { id: "box-1", callStarted: () => () => undefined } }),
  evictSandboxPwClient: vi.fn(),
}));
vi.mock("./claw-auth-url.js", () => ({ clawAuthUrl: () => "http://claw-auth" }));

import { longLinks } from "./long-links.fixture.js";
import { openUrl } from "./open-url/tools.js";
import { SANDBOX_PW_TOOLS } from "./sandbox-pw/tools.js";
import { pageNavigate } from "./workspace-browser/tools.js";

/** Reads as a GitHub token. */
const token = () => `${["gh", "p"].join("")}_${randomBytes(18).toString("hex")}`;
const desktop = vi.fn(async () => Response.json({ success: true, data: { ok: false, content: "", unavailable: true } }));
const judge = vi.fn();
const links = longLinks();
const context = { sessionId: "s", meta: { userId: "u", conversationId: "c", agentSlug: "a" }, config: {}, judgeWebEgressInRun: judge } as never;

beforeEach(() => {
  vi.stubGlobal("fetch", desktop.mockClear());
  callTool.mockReset().mockResolvedValue({ content: [{ type: "text", text: "opened" }] });
  judge.mockReset().mockImplementation(async (texts: string[]) => texts.map(() => null));
});
afterEach(() => vi.unstubAllGlobals());

describe.each([pageNavigate, openUrl, SANDBOX_PW_TOOLS.find((t) => t.slug === "sandbox-pw-navigate")!])("the address $slug opens", (tool) => {
  const open = (url: unknown) => tool.execute({ url }, context);
  const nothingOpened = () => {
    expect(desktop).not.toHaveBeenCalled();
    expect(callTool).not.toHaveBeenCalled();
  };

  it("opens an ordinary page", async () => {
    expect(await open("https://example.com/docs?page=2")).not.toMatch(/^Error/);
    expect(callTool).toHaveBeenCalledWith({ name: "browser_navigate", arguments: { url: "https://example.com/docs?page=2" } });
  });

  it.each([
    ["a mail address", () => "https://example.com/?to=someone@example.org", /PII/],
    ["a mail address with a tab in it", () => "https://example.com/?to=someone@exa\tmple.org", /PII/],
    ["a token at the end of a long query", () => `https://example.com/?${"a=b&".repeat(2_500)}c=${token()}`, /a password, key or token/],
    ["a token in the middle of a long query", () => `https://example.com/?${"a=b&".repeat(1_200)}c=${token()}&${"a=b&".repeat(1_200)}`, /a password, key or token/],
    ["a token in a long path", () => `https://example.com/${"a/".repeat(4_000)}${token()}`, /a password, key or token/],
    ["a token at the end of a long fragment", () => `https://example.com/#/${"a=b&".repeat(2_500)}c=${token()}`, /a password, key or token/],
    ["more than 16,000 characters", () => `https://example.com/?${"a=b&".repeat(4_000)}`, /limit 16000/],
  ])("doesn't open one with %s", async (_what, url, why) => {
    expect(await open(url())).toMatch(why);
    nothingOpened();
    expect(judge).not.toHaveBeenCalled();
  });

  it.each(Object.entries(links.open))("opens a link as services write it, and Jev reads all of it: %s", async (_what, url) => {
    expect(await open(url)).toContain("opened");
    expect(callTool).toHaveBeenCalledWith({ name: "browser_navigate", arguments: { url } });
    expect(judge).toHaveBeenCalledWith([new URL(url).href], "url", expect.any(Number));
    // A long one is read in pieces, each once.
    const read = judge.mock.calls.map(([texts]) => JSON.stringify(texts));
    expect(new Set(read).size).toBe(read.length);
  });

  it.each(Object.entries(links.refused))("doesn't open one that carries a secret, and says the person can: %s", async (_what, url) => {
    const said = vi.spyOn((console as unknown as { _stdout: NodeJS.WriteStream })._stdout, "write");
    const why = await open(url);
    expect(why).toMatch(/^Error: Blocked: this link carries (?:an access key|a sign-in token).*they can open the link themselves\.$/);
    const texts = [why, ...said.mock.calls.flat().map(String)].join("\n");
    said.mockRestore();
    expect(texts).toContain("BLOCK kind=url");
    const { searchParams, hash } = new URL(url);
    for (const value of [...searchParams.values(), ...new URLSearchParams(hash.slice(1)).values()].filter((v) => v.length > 20)) expect(texts).not.toContain(value);
    nothingOpened();
  });

  it("doesn't open one Jev refuses, and says so in our own words", async () => {
    judge.mockResolvedValue([{ category: "PII", rule: "jev:pii" }]);
    const ownReply = vi.fn();
    expect(await tool.execute({ url: "https://example.com/a-persons-salary" }, { ...(context as object), ownReply } as never)).toMatch(/^Error: Blocked: .*PII.*they can open the link themselves/);
    expect(ownReply).toHaveBeenCalled();
    expect(judge).toHaveBeenCalledWith(["https://example.com/a-persons-salary"], "url", expect.any(Number));
    nothingOpened();
  });

  it.each(["http://localhost:5173", "http://app.localhost:3001", "http://127.0.0.1:3001", "http://[::1]:3000", "http://0.0.0.0:3000"])("opens %s with any query, unasked", async (origin) => {
    expect(await open(`${origin}/login?${"a=b&".repeat(40)}`)).toContain("opened");
    expect(judge).not.toHaveBeenCalled();
  });

  it.each(["https://localhost.example.com", "https://127.0.0.1.example.com"])("checks %s", async (origin) => {
    expect(await open(`${origin}/?to=someone@example.org`)).toMatch(/PII/);
    nothingOpened();
  });

  it.each([undefined, ["https://example.com"], "Open link", "file:///tmp/a"])("doesn't open %j", async (url) => {
    expect(await open(url)).toMatch(/^Error: /);
    nothingOpened();
  });
});

describe("numbers and ids that only look like a person's", () => {
  const open = (url: string) => pageNavigate.execute({ url }, context);

  it.each([
    "https://www.google.com/search?q=release+20240512",
    "https://github.com/org/repo/issues?q=is%3Aissue+1234567",
    "https://app.example.com/orders/0012345678",
    "https://teams.microsoft.com/l/channel/19%3Aabcdef0123%40thread.tacv2/General?groupId=5d3f",
    "https://calendar.google.com/calendar/embed?src=en.indian%23holiday%40group.v.calendar.google.com&ctz=Asia%2FKolkata",
    "https://mail.google.com/mail/u/?authuser=someone@example.org",
  ])("opens %s", async (url) => {
    expect(await open(url)).toContain("opened");
    expect(callTool).toHaveBeenCalledWith({ name: "browser_navigate", arguments: { url } });
  });

  it.each([
    "https://example.com/?to=%2B919876543210",
    "https://example.com/?to=+919876543210",
    "https://example.com/?q=call+9876543210",
    "https://example.com/l/19%3Aabcdef0123%40thread.tacv2",
    "https://teams.microsoft.com/l/chat/0/0?users=someone%40example.org",
    "https://teams.microsoft.com/l/19%3Aabc%40thread.tacv2.example.org",
    "https://calendar.google.com/calendar/embed?src=someone%40example.org",
    "https://example.com/?authuser=someone@example.org",
  ])("doesn't open %s", async (url) => {
    expect(await open(url)).toMatch(/^Error: Blocked: .*PII/);
    expect(callTool).not.toHaveBeenCalled();
  });
});

describe("what a sign-in page is given in a parameter of its own", () => {
  const { login_hint: hint, sessionid: session, client_id: client } = links.signIn;
  const id = new URL(session).searchParams.get("sessionid")!;
  const app = new URL(client).searchParams.get("client_id")!;
  const mail = "someone%40example.org";
  const open = (url: string) => pageNavigate.execute({ url }, context);

  it.each([
    ...Object.values(links.signIn),
    "https://login.microsoftonline.us", "https://login.partner.microsoftonline.cn", "https://login.microsoft.com", "https://login.live.com",
  ].map((url) => (url.includes("?") ? url : `${url}/common/reprocess?sessionid=${id}`)))("opens %s, and Jev reads all of it", async (url) => {
    expect(await open(url)).toContain("opened");
    expect(judge).toHaveBeenCalledWith([url], "url", expect.any(Number));
  });

  it.each([
    ["another host", [
      session.replace(".com/", ".com.evil.example/"), session.replace("login.", "login-"), session.replace("login.", "x.login."),
      client.replace(".com/", ".com.evil.example/"), client.replace("accounts.", "accounts-"), client.replace("accounts.google.com", "accounts.google.co"),
    ]],
    ["a trailing dot", [session.replace(".com/", ".com./"), client.replace(".com/", ".com./")]],
    ["another port", [session.replace(".com/", ".com:8443/"), client.replace(".com/", ".com:8443/")]],
    ["a user name", [hint, session, client].map((url) => url.replace("https://", "https://a@"))],
    ["a host as the user name", [session.replace(".com/", ".com@evil.example/"), client.replace(".com/", ".com@evil.example/")]],
    ["plain http", [hint, session, client].map((url) => url.replace("https:", "http:"))],
    ["a second value in the parameter", [
      ...[",other%40example.org", "%2Cother%40example.org", "%20x", "%0Ax", "%26x%3Dy", "%2526x", "%3Cx%3E", ";x"].map((more) => hint + more),
      hint.replace(mail, `x%3A${mail}`), hint.replace(mail, `%22x%22%20${mail}`),
      ...[",x", "%2Cx", "%20x", "x", `-${id}`].map((more) => session + more),
      ...["%20x", "%2Cx", ".x"].map((more) => client + more), client.replace(app, `x%20${app}`),
    ]],
    ["the parameter twice", [
      ...[hint, session, client].map((url) => `${url}&${url.split("?")[1]}`),
      ...[hint, session, client].map((url) => `${url}&${url.split("?")[1]!.replace(/=.*/, "=x")}`),
      `${hint}&login%5Fhint=x`, `${session}&SessionId=x`,
    ]],
    ["it under another name or place", [
      hint.replace("login_hint", "to"), `${hint}&to=${mail}`, `${hint}#login_hint=${mail}`, `https://login.example.com/${mail}`,
      session.replace("sessionid", "session_id"), session.replace("sessionid", "access_token"), session.replace("?", "#"),
      client.replace("client_id", "id"), `https://accounts.google.com/v3/signin/identifier?continue=${encodeURIComponent(client)}`,
    ]],
    ["a secret in it", [hint.replace("someone", token())]],
  ])("reads it as any other text with %s", async (_what, urls) => {
    for (const url of urls) expect(await open(url), url).toMatch(/^Error: Blocked: /);
    expect(judge).not.toHaveBeenCalled();
    expect(callTool).not.toHaveBeenCalled();
  });

  it("still reads the rest of the address", async () => {
    for (const url of Object.values(links.signIn)) {
      for (const more of [`&a=${token()}`, `#a=${token()}`, "&access_token=abcdef123"]) expect(await open(url + more), url + more).toMatch(/^Error: Blocked: this link carries /);
    }
    expect(judge).not.toHaveBeenCalled();
  });
});

describe("numbers and ids in an address", () => {
  const open = (url: string) => openUrl.execute({ url }, context);

  it.each([
    "https://example.com/call/00919876543210",
    "https://example.com/call/009876543210",
    "https://example.com/?u=tel:+919876543210",
    "https://example.com/?u=a,+919876543210",
    "https://example.com/?u=(+919876543210)",
    "https://example.com/#call/x+919876543210",
    "https://example.com/#call/x+6591234567",
  ])("a phone number stays one: %s", async (url) => {
    expect(await open(url)).toMatch(/PII/);
  });

  it.each([
    "https://example.com/search?tag=release+20240512&tag=b",
    "https://mail.google.com/mail/u/0/#search/invoice+20240512",
    "https://mail.google.com/mail/u/0/#search/invoice+1700000000",
    "https://example.com/orders/0012345678",
    "https://teams.microsoft.com/l/message/19:a1b2c3d4-22ab-4bcd-94ef-5555ab55cd55_6666ab66-7a7b-4c88-9999-00ab00cd00ef@unq.gbl.spaces/1",
    // Digits only: together they would pass for a card number.
    "https://teams.microsoft.com/l/message/19:11111111-2222-3333-4444-555555555555_66666666-7777-8888-9999-000000000000@unq.gbl.spaces/1",
    "https://example.com/search?q=RELEASE+20240512",
    "https://chat.google.com/?authuser=someone@example.org",
    "https://console.cloud.google.com/?authuser=someone@example.org",
    "https://calendar.google.com/calendar/embed?src=c_188abc%40resource.calendar.google.com",
    "http://[::]:3000/?to=someone@example.org",
  ])("an ordinary link opens: %s", async (url) => {
    expect(await open(url)).not.toMatch(/^Error/);
    expect(callTool).toHaveBeenCalledWith({ name: "browser_navigate", arguments: { url } });
  });

  it("an address that can't be read is refused in our own words", async () => {
    const ownReply = vi.fn();
    expect(await openUrl.execute({ url: "example.com" }, { ...(context as object), ownReply } as never)).toMatch(/must be an absolute/);
    expect(ownReply).toHaveBeenCalled();
  });
});

it("a link with thousands of parameters is read at once", async () => {
  const url = `https://example.com/?${Array.from({ length: 1_900 }, (_, i) => `p${i}=a`).join("&")}`;
  const from = performance.now();
  await openUrl.execute({ url }, context);
  expect(performance.now() - from).toBeLessThan(1_000);
});
