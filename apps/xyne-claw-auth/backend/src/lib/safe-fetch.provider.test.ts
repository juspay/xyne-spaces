import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../config.js", () => ({
  CONFIG: {
    spacesInternalUrl: "http://xyne-backend-02.xyne-apps.svc.cluster.local:3001",
    xyneClawUrl: "http://runtime.xyne-apps.svc:3002",
    litellmBaseUrl: "http://gateway.xyne-apps.svc:4000",
  },
}));

const { serviceForUrl } = await import("./internal-service-auth.js");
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

  it("keeps provider requests on the checked URL", async () => {
    const fetchMock = vi.fn(async () => new Response("ok"));
    vi.stubGlobal("fetch", fetchMock);
    await providerFetch("https://graph.facebook.com/media", MEDIA_HOSTS, { redirect: "follow" });
    expect(fetchMock).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({ redirect: "error" }));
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

describe("serviceForUrl", () => {
  it.each([
    ["http://xyne-backend.xyne-apps.svc.cluster.local:3001", "xyne-spaces"],
    ["http://xyne-backend-02.xyne-apps.svc.cluster.local:3001", "xyne-spaces"],
    ["http://xyne-backend.xyne-apps.svc:3001", "xyne-spaces"],
    ["http://runtime.xyne-apps.svc:3002", "xyne-claw"],
    ["http://gateway.xyne-apps.svc:4000", undefined],
    ["http://other.xyne-apps.svc.cluster.local:3001", undefined],
    ["http://xyne-backend.other.svc:3001", undefined],
    ["http://xyne-backend.xyne-apps.svc:4000", undefined],
    ["http://xyne-backend-copy.xyne-apps.svc:3001", undefined],
  ])("names the service at %s", (origin, service) => {
    expect(serviceForUrl(origin)).toBe(service);
  });
});
