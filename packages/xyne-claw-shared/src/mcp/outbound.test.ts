import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dns = vi.hoisted(() => ({ address: "93.184.216.34" }));
vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: dns.address, family: 4 }] }));

import { GOOGLE_HOSTS, MICROSOFT_HOSTS, providerFetch, publicFetch, runCallbackFetch, serviceFetch } from "./outbound.js";
import { configuredFetch, isBlockedIpAddress, safeFetch } from "./safe-fetch.js";
import { generateImageTool } from "../tools/generate-image/index.js";

const redirect = (location: string, status = 302) => new Response(null, { status, headers: { location } });
const fetchMock = vi.fn<(url: string | URL, init?: RequestInit) => Promise<Response>>();
const called = () => fetchMock.mock.calls.map(([url]) => String(url));

beforeEach(() => {
  dns.address = "93.184.216.34";
  fetchMock.mockReset().mockImplementation(async () => new Response("ok"));
  vi.stubGlobal("fetch", fetchMock);
  for (const name of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) vi.stubEnv(name, "");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("outbound calls from shared tools", () => {
  it("serviceFetch stays on the configured origin, on a redirect too", async () => {
    await serviceFetch("http://hindsight.local:8888", "http://hindsight.local:8888/v1/banks");
    await expect(serviceFetch("http://hindsight.local:8888", "http://169.254.169.254/")).rejects.toMatchObject({ code: "not-config-origin" });
    fetchMock.mockResolvedValueOnce(redirect("http://169.254.169.254/"));
    await expect(serviceFetch("http://hindsight.local:8888", "http://hindsight.local:8888/a")).rejects.toMatchObject({ code: "not-config-origin" });
    expect(called()).toEqual(["http://hindsight.local:8888/v1/banks", "http://hindsight.local:8888/a"]);
  });

  it("configuredFetch follows a redirect only to a configured origin", async () => {
    const origins = ["http://spaces.local:3000", "http://files.local:3000"];
    fetchMock.mockResolvedValueOnce(redirect("http://169.254.169.254/"));
    await expect(configuredFetch("http://spaces.local:3000/a", {}, { origins })).rejects.toMatchObject({ code: "not-config-origin" });
    expect(called()).toEqual(["http://spaces.local:3000/a"]);

    // Every hop is checked, not only the first.
    fetchMock.mockResolvedValueOnce(redirect("http://files.local:3000/b")).mockResolvedValueOnce(redirect("http://other.local/c"));
    await expect(configuredFetch("http://spaces.local:3000/a", {}, { origins })).rejects.toMatchObject({ code: "not-config-origin" });
    expect(called().slice(1)).toEqual(["http://spaces.local:3000/a", "http://files.local:3000/b"]);

    fetchMock.mockResolvedValueOnce(redirect("/b"));
    await configuredFetch("http://spaces.local:3000/a", { headers: { "x-host-token": "t" } }, { origins });
    expect(called().at(-1)).toBe("http://spaces.local:3000/b");
    expect(new Headers(fetchMock.mock.calls.at(-1)![1]!.headers).get("x-host-token")).toBe("t");
  });

  it("configuredFetch sends only the content headers on to another configured origin", async () => {
    fetchMock.mockResolvedValueOnce(redirect("http://files.local:3000/b", 307));
    await configuredFetch("http://spaces.local:3000/a", {
      method: "POST",
      body: "{}",
      headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: "Bearer t", "x-host-token": "t" },
    }, { origins: ["http://spaces.local:3000", "http://files.local:3000"] });
    const headers = new Headers(fetchMock.mock.calls[1]![1]!.headers);
    expect([...headers.keys()].sort()).toEqual(["accept", "content-type"]);
  });

  it("safeFetch keeps its other headers on a redirect to another host", async () => {
    fetchMock.mockResolvedValueOnce(redirect("https://b.example/x"));
    await safeFetch("https://a.example/x", { headers: { "x-trace-id": "1", Authorization: "Bearer t" } });
    const headers = new Headers(fetchMock.mock.calls[1]![1]!.headers);
    expect([headers.get("x-trace-id"), headers.get("authorization")]).toEqual(["1", null]);
  });

  it("runCallbackFetch calls claw-auth's origins only", async () => {
    vi.stubEnv("XYNE_CLAW_AUTH_URL", "http://auth.local:3003");
    vi.stubEnv("XYNE_CLAW_CALLBACK_ORIGINS", "http://auth-2.local:3003, ");
    await runCallbackFetch("http://auth.local:3003/progress");
    await runCallbackFetch("http://auth-2.local:3003/progress");
    await expect(runCallbackFetch("http://other.local/progress")).rejects.toMatchObject({ code: "not-config-origin" });
  });

  it("providerFetch follows a redirect only to a listed host, without the token", async () => {
    const init = { headers: { Authorization: "Bearer t" } };
    fetchMock.mockResolvedValueOnce(redirect("https://doc-0.googleusercontent.com/x"));
    await providerFetch("https://docs.google.com/document/d/1/export", GOOGLE_HOSTS, init, { followRedirects: true });
    expect(called()[1]).toBe("https://doc-0.googleusercontent.com/x");
    expect(new Headers(fetchMock.mock.calls[1]![1]!.headers).has("authorization")).toBe(false);

    fetchMock.mockResolvedValueOnce(redirect("https://internal.example/x"));
    await expect(providerFetch("https://www.googleapis.com/a", GOOGLE_HOSTS, init, { followRedirects: true })).rejects.toMatchObject({ code: "blocked-address" });
  });

  it("a leading dot lists subdomains, not look-alike hosts", async () => {
    await providerFetch("https://contoso.sharepoint.com/f", MICROSOFT_HOSTS);
    for (const url of ["https://evilsharepoint.com/f", "https://sharepoint.com.evil.example/f", "http://contoso.sharepoint.com/f"]) {
      await expect(providerFetch(url, MICROSOFT_HOSTS)).rejects.toThrow();
    }
  });

  it("publicFetch refuses a redirect to a private address, with and without a proxy", async () => {
    for (const proxy of ["", "http://proxy.local:3128"]) {
      vi.stubEnv("HTTPS_PROXY", proxy);
      fetchMock.mockResolvedValueOnce(redirect("https://10.0.0.5/"));
      await expect(publicFetch("https://cdn.example/a")).rejects.toMatchObject({ code: "blocked-address" });
    }
  });
});

describe("generate-image downloads the image it is pointed at safely", () => {
  const run = (imageUrl: string) => {
    fetchMock.mockResolvedValueOnce(Response.json({ data: [{ url: imageUrl }] }));
    return generateImageTool.execute({ prompt: "a cat" }, {
      config: { IMAGE_GENERATION_MODEL: "m", IMAGE_GENERATION_ENDPOINT: "http://images.local:4000/v1/images", IMAGE_GENERATION_API_KEY: "k" },
    } as never);
  };

  it("refuses a private address and any plain-http host but the endpoint's own", async () => {
    expect(await run("https://169.254.169.254/latest")).toContain("Error generating image");
    expect(await run("http://claw-auth.local:3003/x")).toContain("Error generating image");
    expect(called()).toEqual(["http://images.local:4000/v1/images", "http://images.local:4000/v1/images"]);
  });

  it("downloads from a public host, and from the endpoint itself", async () => {
    expect(await run("https://cdn.example/a.png")).toContain("[ATTACHMENT:a_cat.png:image/png]");
    expect(await run("http://images.local:4000/files/a.png")).toContain("[ATTACHMENT:a_cat.png:image/png]");
  });
});

describe("IPv6 forms that carry an IPv4 address are not public", () => {
  it.each(["::", "::1", "::7f00:1", "::a9fe:a9fe", "::ffff:127.0.0.1", "::ffff:0:7f00:1", "64:ff9b::a9fe:a9fe", "64:ff9b:1::a9fe:a9fe", "2002:a9fe:a9fe::", "2001::1", "168.63.129.16"])(
    "%s", (ip) => expect(isBlockedIpAddress(ip)).toBe(true));
  it.each(["2001:4860:4860::8888", "2606:4700::1111", "8.8.8.8", "::ffff:8.8.8.8"])("%s stays public", (ip) => expect(isBlockedIpAddress(ip)).toBe(false));
});
