import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env["LITELLM_URL"] = "https://litellm.local";
});
const pkg = vi.hoisted(() => ({ fetchLiteLLMWithRetry: vi.fn(async () => new Response("ok")) }));
vi.mock("@xyne/litellm-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@xyne/litellm-client")>()),
  fetchLiteLLMWithRetry: pkg.fetchLiteLLMWithRetry,
}));

const { fetchGatewayLLM, gatewayUrlProblem } = await import("../src/gateway-llm.js");

const options = { timeoutMs: 1_000, label: "test" };

beforeEach(() => {
  pkg.fetchLiteLLMWithRetry.mockClear();
});

describe("fetchGatewayLLM calls the model gateway and nothing else", () => {
  it("sends a call on LITELLM_URL's origin to the package, unchanged", async () => {
    const init = { method: "POST", body: "{}" };
    const res = await fetchGatewayLLM("https://litellm.local/v1/chat/completions", init, options);
    expect(await res.text()).toBe("ok");
    expect(pkg.fetchLiteLLMWithRetry).toHaveBeenCalledWith("https://litellm.local/v1/chat/completions", init, options);
  });

  it("refuses any other origin before the package is called", async () => {
    for (const url of ["https://evil.example/v1/chat/completions", "http://litellm.local/v1", "https://litellm.local:8443/v1", "http://169.254.169.254/latest"]) {
      await expect(fetchGatewayLLM(url, { method: "POST" }, options)).rejects.toMatchObject({ code: "not-config-origin" });
    }
    expect(pkg.fetchLiteLLMWithRetry).not.toHaveBeenCalled();
  });

  it("accepts an https LITELLM_URL at boot", () => {
    expect(gatewayUrlProblem()).toBeUndefined();
  });
});
