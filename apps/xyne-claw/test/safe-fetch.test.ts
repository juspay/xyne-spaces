import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env["XYNE_CLAW_AUTH_URL"] = "http://auth.local";
  process.env["LITELLM_URL"] = "http://litellm.local";
});
const dns = vi.hoisted(() => ({ address: "93.184.216.34" }));
vi.mock("node:dns/promises", () => ({
  lookup: async () => {
    if (!dns.address) throw new Error("ENOTFOUND");
    return [{ address: dns.address, family: 4 }];
  },
}));

const { callbackFetch, gatewayFetch, internalFetch, providerFetch, publicFetch, registerInternalOrigin } = await import("../src/safe-fetch.js");

const redirect = (location: string, status = 307) => new Response(null, { status, headers: { location } });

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

  it("internalFetch follows a redirect only to a configured service", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(redirect("http://auth.local/next")).mockResolvedValueOnce(new Response("ok"));
    await internalFetch("http://litellm.local/a", { method: "POST", headers: { Authorization: "Bearer t", "Content-Type": "application/json" }, body: "{}" });
    const [url, init] = vi.mocked(fetch).mock.calls[1]!;
    expect(url).toBe("http://auth.local/next");
    // Another origin: the token does not follow.
    expect(new Headers((init as RequestInit).headers).get("authorization")).toBeNull();
    expect(new Headers((init as RequestInit).headers).get("content-type")).toBe("application/json");

    vi.mocked(fetch).mockClear();
    vi.mocked(fetch).mockResolvedValueOnce(redirect("http://169.254.169.254/latest"));
    await expect(internalFetch("http://litellm.local/a")).rejects.toMatchObject({ code: "not-config-origin" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("gatewayFetch calls the model gateway and no other configured service", async () => {
    await gatewayFetch("http://litellm.local/v1/chat/completions", { method: "POST" });
    await expect(gatewayFetch("http://auth.local/claw/api/v1/internal/x", { method: "POST" })).rejects.toMatchObject({ code: "not-config-origin" });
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

  it("callbackFetch follows a redirect only within claw-auth's origin", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(redirect("http://auth.local/progress/2")).mockResolvedValueOnce(new Response("ok"));
    await callbackFetch("http://auth.local/progress", { method: "POST", body: "{}" });
    expect(vi.mocked(fetch).mock.calls[1]![0]).toBe("http://auth.local/progress/2");

    vi.mocked(fetch).mockClear();
    // The gateway is a configured service, but not somewhere a run's result may be sent.
    vi.mocked(fetch).mockResolvedValueOnce(redirect("http://litellm.local/v1"));
    await expect(callbackFetch("http://auth.local/progress", { method: "POST", body: "{}" })).rejects.toMatchObject({ code: "not-config-origin" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("a redirect to an invalid URL is refused, not thrown raw", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(redirect("http://"));
    await expect(internalFetch("http://litellm.local/a")).rejects.toMatchObject({ code: "invalid-url" });
  });

  it("a configured value with no scheme is not an origin", async () => {
    vi.stubEnv("XOR_URL", "xor-host:4000");
    await expect(internalFetch("xor-host:4000/v1/decisions")).rejects.toMatchObject({ code: "not-config-origin" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("providerFetch calls only the provider's hosts, over https", async () => {
    await providerFetch("https://api.example.com/v1", ["api.example.com"]);
    // A redirect off the provider's host is an error, not a second request.
    expect((vi.mocked(fetch).mock.calls[0]![1] as RequestInit).redirect).toBe("error");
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

  it("publicFetch behind an egress proxy follows a redirect and checks each hop", async () => {
    vi.stubEnv("HTTPS_PROXY", "http://proxy.local:3128");
    vi.mocked(fetch).mockResolvedValueOnce(redirect("https://api.byo.test/v1")).mockResolvedValueOnce(new Response("ok"));
    const res = await publicFetch("https://byo.test/v1", { method: "POST", body: "{}" });
    expect(res.status).toBe(200);
    expect((vi.mocked(fetch).mock.calls[1]![1] as RequestInit).method).toBe("POST");

    vi.mocked(fetch).mockClear();
    vi.mocked(fetch).mockResolvedValueOnce(redirect("https://10.0.0.5/v1"));
    await expect(publicFetch("https://byo.test/v1", { method: "POST" })).rejects.toMatchObject({ code: "blocked-address" });
    vi.mocked(fetch).mockResolvedValueOnce(redirect("http://byo.test/v1"));
    await expect(publicFetch("https://byo.test/v1", { method: "POST" })).rejects.toMatchObject({ code: "blocked-scheme" });
  });

  it("publicFetch behind an egress proxy refuses a name the pod cannot resolve", async () => {
    vi.stubEnv("HTTPS_PROXY", "http://proxy.local:3128");
    dns.address = "";
    await expect(publicFetch("https://byo.test/v1", { method: "POST" })).rejects.toMatchObject({ code: "dns" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("publicFetch sends an unresolvable name only where the proxy is stated to check destinations", async () => {
    vi.stubEnv("HTTPS_PROXY", "http://proxy.local:3128");
    vi.stubEnv("XYNE_CLAW_EGRESS_PROXY_CHECKS_DESTINATIONS", "true");
    dns.address = "";
    await publicFetch("https://byo.test/v1", { method: "POST" });
    expect(fetch).toHaveBeenCalledTimes(1);
    await expect(publicFetch("https://169.254.169.254/v1")).rejects.toMatchObject({ code: "blocked-address" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("createStreamingFetch", () => {
  it("waits for a silent server as long as quietMs says", async () => {
    vi.unstubAllGlobals();
    const { createServer } = await import("node:http");
    const { createStreamingFetch } = await import("xyne-claw-shared/mcp/safe-fetch");
    const server = createServer((_req, res) => void setTimeout(() => res.end("done"), 1_500));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    try {
      const get = (quietMs: number) => createStreamingFetch({ allowHosts: ["127.0.0.1"], quietMs })(url).then((r) => r.text());
      await expect(get(100)).rejects.toMatchObject({ cause: { code: "UND_ERR_HEADERS_TIMEOUT" } });
      expect(await get(10_000)).toBe("done");
    } finally {
      server.close();
    }
  });

  it("follows a redirect only to an address it may open", async () => {
    vi.unstubAllGlobals();
    const { createServer } = await import("node:http");
    const { createStreamingFetch } = await import("xyne-claw-shared/mcp/safe-fetch");
    let to = "";
    const server = createServer((req, res) => void (req.url === "/end" ? res.end("end") : res.writeHead(307, { location: to }).end()));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as { port: number };
    const send = createStreamingFetch({ allowHosts: ["localhost"], lookup: async () => [{ address: "127.0.0.1", family: 4 }] });
    const get = () => send(`http://localhost:${port}/`, { method: "POST", body: "x" }).then((r) => r.text());
    try {
      to = "/end";
      expect(await get()).toBe("end");
      to = `http://127.0.0.1:${port}/end`;
      await expect(get()).rejects.toMatchObject({ code: "blocked-address" });
    } finally {
      server.close();
    }
  });
});
