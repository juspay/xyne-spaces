import { expect, it, vi } from "vitest";

/** The brief gauges count every org's briefs. */
const { memoryDb } = await import("../acl/memory-db.testkit.js");
const db = memoryDb({ GeneratedContent: [1, 2].map((n) => ({ id: `g${n}`, orgId: `org-${n}`, userId: `u${n}`, kind: "DAILY_BRIEF", generatedAt: new Date(), dateBucket: "x" })) });
vi.mock("../db.js", () => ({ prisma: db.client }));
vi.mock("../config.js", () => ({ CONFIG: { otelMetricsEnabled: true } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ get: async () => null, scard: async () => 0, pfcount: async () => 0 }) } }));
type Observe = (result: { observe: (gauge: { name: string }, value: number) => void }) => Promise<void>;
const batch = vi.hoisted(() => ({ run: undefined as unknown }));
vi.mock("@opentelemetry/api", () => {
  const instrument = (name: string) => ({ name });
  const meter = { createObservableGauge: instrument, createCounter: instrument, createHistogram: instrument, addBatchObservableCallback: (fn: unknown) => { batch.run = fn; } };
  return { metrics: { getMeter: () => meter } };
});
const { registerDailyBriefGauges } = await import("./daily-brief-metrics.js");

it("counts briefs of every org", async () => {
  registerDailyBriefGauges();
  const got: Record<string, number> = {};
  await (batch.run as Observe)({ observe: (gauge, value) => { got[gauge.name] = value; } });
  expect(got).toMatchObject({ daily_brief_total: 2, daily_brief_users_total: 2 });
});
