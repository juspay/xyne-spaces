import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../config.js", () => ({ CONFIG: {} }));

const { providerFetch, SafeFetchError } = await import("./safe-fetch.js");

const MEDIA_HOSTS = ["graph.facebook.com", "lookaside.fbsbx.com"];

describe("providerFetch", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends a provider's own https URL through the global fetch (the egress proxy)", async () => {
    const fetchMock = vi.fn(async () => new Response("ok"));
    vi.stubGlobal("fetch", fetchMock);
    const res = await providerFetch("https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1", MEDIA_HOSTS, { headers: { authorization: "Bearer t" } });
    expect(await res.text()).toBe("ok");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    ["another host", "https://attacker.example/steal", "blocked-address"],
    ["a look-alike subdomain", "https://lookaside.fbsbx.com.attacker.example/x", "blocked-address"],
    ["plain http", "http://lookaside.fbsbx.com/x", "blocked-scheme"],
    ["credentials in the URL", "https://user:pw@lookaside.fbsbx.com/x", "blocked-userinfo"],
    ["not a URL", "lookaside.fbsbx.com/x", "invalid-url"],
  ])("refuses %s, and sends nothing", async (_label, url, code) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(providerFetch(url, MEDIA_HOSTS)).rejects.toMatchObject({ code });
    await expect(providerFetch(url, MEDIA_HOSTS)).rejects.toBeInstanceOf(SafeFetchError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
