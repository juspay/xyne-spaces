import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env["XYNE_CLAW_AUTH_URL"] = "http://auth.local";
  process.env["LITELLM_URL"] = "http://litellm.local";
});
const dns = vi.hoisted(() => ({ address: "93.184.216.34" }));
vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: dns.address, family: 4 }] }));

const { callbackFetch, internalFetch, providerFetch, publicFetch, registerInternalOrigin } = await import("../src/safe-fetch.js");

beforeEach(() => {
  dns.address = "93.184.216.34";
  vi.stubGlobal("fetch", vi.fn(async () => new Response("ok")));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("outbound fetches name what they call", () => {
  it("internalFetch calls a configured service and nothing else", async () => {
    await internalFetch("http://litellm.local/v1/models");
    expect(fetch).toHaveBeenCalledTimes(1);
    await expect(internalFetch("http://169.254.169.254/latest")).rejects.toMatchObject({ code: "not-config-origin" });
    await expect(internalFetch("https://example.com/")).rejects.toMatchObject({ code: "not-config-origin" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("internalFetch calls an origin this process registered", async () => {
    await expect(internalFetch("http://127.0.0.1:45001/dp/h")).rejects.toMatchObject({ code: "not-config-origin" });
    registerInternalOrigin("http://127.0.0.1:45001");
    await internalFetch("http://127.0.0.1:45001/dp/h");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("callbackFetch posts only to claw-auth's origin", async () => {
    await callbackFetch("http://auth.local/progress", { method: "POST" });
    await expect(callbackFetch("http://litellm.local/progress", { method: "POST" })).rejects.toMatchObject({ code: "not-config-origin" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("providerFetch calls only the provider's hosts, over https", async () => {
    await providerFetch("https://api.example.com/v1", ["api.example.com"]);
    await expect(providerFetch("https://api.example.com.evil.test/v1", ["api.example.com"])).rejects.toMatchObject({ code: "blocked-address" });
    await expect(providerFetch("http://api.example.com/v1", ["api.example.com"])).rejects.toMatchObject({ code: "blocked-scheme" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("publicFetch refuses a private address, with and without an egress proxy", async () => {
    dns.address = "10.0.0.5";
    await expect(publicFetch("https://byo.test/v1")).rejects.toMatchObject({ code: "blocked-address" });
    vi.stubEnv("HTTPS_PROXY", "http://proxy.local:3128");
    await expect(publicFetch("https://byo.test/v1")).rejects.toMatchObject({ code: "blocked-address" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("publicFetch behind an egress proxy sends through it and does not follow redirects", async () => {
    vi.stubEnv("HTTPS_PROXY", "http://proxy.local:3128");
    await publicFetch("https://byo.test/v1", { method: "POST" });
    const init = vi.mocked(fetch).mock.calls[0]![1] as RequestInit & { dispatcher?: unknown };
    expect(init.redirect).toBe("manual");
    expect(init.dispatcher).toBeUndefined();
  });
});
