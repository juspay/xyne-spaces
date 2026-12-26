import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ xor: vi.fn(), count: vi.fn(), enabled: vi.fn() }));
vi.mock("../src/xor.js", async (original) => ({ ...(await original<object>()), xor: m.xor, xorEnabled: m.enabled }));
vi.mock("../src/metrics.js", () => ({ metric: { count: m.count, observe: vi.fn() } }));
const { WEB_EGRESS_JEV_QUESTIONS } = await import("xyne-claw-shared");
const { judgeWebEgress, judgeWebEgressInRun } = await import("../src/xor-decide.js");

beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("XYNE_COLLEAGUE_CALL_XOR_API_KEY", crypto.randomUUID());
  m.enabled.mockReturnValue(true);
});

it("counts a web check the judge did not answer", async () => {
  m.xor.mockResolvedValue(Object.fromEntries(WEB_EGRESS_JEV_QUESTIONS.map((q) => [q.id, { type: "noul", noul: 0 }])));
  expect(await judgeWebEgress(["q"], "search", 1000)).toEqual([null]);
  expect(m.count).not.toHaveBeenCalled();

  // No reply, a reply without answers, and a URL outside a run, which is never asked.
  m.xor.mockResolvedValueOnce(null).mockResolvedValueOnce({});
  expect(await judgeWebEgress(["q"], "search", 1000)).toBeNull();
  expect(await judgeWebEgress(["q"], "search", 1000)).toEqual([null]);
  expect(await judgeWebEgressInRun(["https://example.com"], "url", 1000)).toBeNull();
  expect(m.xor).toHaveBeenCalledTimes(3);
  expect(m.count.mock.calls).toEqual(["search", "search", "url"].map((egress) => ["web_egress_judge_unavailable", { egress }]));
});

it("keeps what was found on one text when another got no answer", async () => {
  const found = Object.fromEntries(WEB_EGRESS_JEV_QUESTIONS.map((q) => [q.id, { type: "noul", noul: 1 }]));
  m.xor.mockResolvedValueOnce(found).mockResolvedValueOnce({});
  expect(await judgeWebEgress(["a", "b"], "search", 1000)).toEqual([expect.any(Object), null]);
  expect(m.count).toHaveBeenCalledTimes(1);
});

it("counts a check while the judge is off", async () => {
  m.enabled.mockReturnValue(false);
  for (const name of ["XYNE_COLLEAGUE_CALL_XOR_API_KEY", "XOR_BACKEND", "JUDGE_BACKEND", "XOR_URL", "OUR_NORMAL_JEV_URL", "OUR_JEV_URL", "LITELLM_URL"]) vi.stubEnv(name, "");
  expect(await judgeWebEgress(["q"], "search", 1000)).toBeNull();
  expect(m.xor).not.toHaveBeenCalled();
  expect(m.count).toHaveBeenCalledTimes(1);
});
