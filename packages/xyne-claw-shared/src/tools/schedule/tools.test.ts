import { afterEach, describe, expect, it, vi } from "vitest";
import { listScheduledJobs, scheduledJobControl } from "./tools.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const baseOpts = {
  authUrl: "http://auth",
  serviceAuth: (method: string, url: string) => ({ "x-service-assertion": `sig:${method}:${url}`, "x-session-token": "run-tok" }),
  userId: "u1",
  agentSlug: "claw",
  includeInactive: false,
};

describe("listScheduledJobs", () => {
  it("scopes the request to the user + agent and signs it as the runtime", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ success: true, data: [] }));
    await listScheduledJobs({ ...baseOpts, fetchImpl: fetchImpl as unknown as typeof fetch });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://auth/claw/api/v1/scheduled-jobs?userId=u1&agentSlug=claw");
    expect(init.method).toBe("GET");
    const headers = init.headers as Record<string, string>;
    expect(headers["x-service-assertion"]).toBe("sig:GET:http://auth/claw/api/v1/scheduled-jobs?userId=u1&agentSlug=claw");
    expect(headers["x-session-token"]).toBe("run-tok");
    expect(headers["x-s2s-key"]).toBeUndefined();
  });

  it("returns job ids and hides cancelled/completed jobs by default", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        success: true,
        data: [
          { id: "job_active", label: "Sneakers alert", type: "cron", status: "active", cronExpression: "*/30 * * * *", task: "check mail for sneakers" },
          { id: "job_paused", label: "Digest", type: "once", status: "paused" },
          { id: "job_done", label: "Old", type: "once", status: "completed" },
          { id: "job_cancelled", label: "Gone", type: "cron", status: "cancelled" },
        ],
      }),
    );
    const out = await listScheduledJobs({ ...baseOpts, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(out).toContain("jobId: job_active");
    expect(out).toContain("Sneakers alert");
    expect(out).toContain("jobId: job_paused");
    expect(out).not.toContain("job_done");
    expect(out).not.toContain("job_cancelled");
  });

  it("never hands a sealed name or task to the model", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ success: true, data: [{ id: "job_1", label: "⟦text:t_0123456789abcdef01234567⟧", type: "cron", status: "active", cronExpression: "0 9 * * *", task: "⟦text:t_89abcdef0123456701234567⟧" }] }),
    );
    const out = await listScheduledJobs({ ...baseOpts, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(out).toContain('jobId: job_1 | (name sealed) | active | cron "0 9 * * *"');
    expect(out).not.toContain("⟦");
  });

  it("includes inactive jobs when asked", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ success: true, data: [{ id: "job_cancelled", status: "cancelled", type: "cron" }] }),
    );
    const out = await listScheduledJobs({ ...baseOpts, includeInactive: true, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(out).toContain("jobId: job_cancelled");
  });

  it("says so when there is nothing to list", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ success: true, data: [] }));
    const out = await listScheduledJobs({ ...baseOpts, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(out).toMatch(/No active or paused scheduled jobs/);
  });

  it("surfaces the upstream error", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ success: false, error: "Authentication required" }, 401));
    const out = await listScheduledJobs({ ...baseOpts, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(out).toBe("Error: Failed to list scheduled jobs: Authentication required");
  });
});

describe("scheduledJobControl action='list'", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("does not require jobId and lists via GET", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ success: true, data: [{ id: "job_1", label: "Sneakers", type: "cron", status: "active" }] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(scheduledJobControl.inputSchema.required).toEqual(["action"]);
    const out = await scheduledJobControl.execute(
      { action: "list" },
      { meta: { userId: "u1", agentSlug: "claw" }, config: { XYNE_CLAW_AUTH_URL: "http://auth" } } as never,
    );
    expect(out).toContain("jobId: job_1");
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toContain("/claw/api/v1/scheduled-jobs?userId=u1&agentSlug=claw");
  });

  it("still requires jobId for mutating actions", async () => {
    const out = await scheduledJobControl.execute(
      { action: "cancel" },
      { meta: { userId: "u1", agentSlug: "claw" }, config: {} } as never,
    );
    expect(out).toBe("Error: jobId is required.");
  });

  it("asks for another time, and says it isn't moved yet", async () => {
    const context = { meta: { userId: "u1", agentSlug: "claw" }, config: { XYNE_CLAW_AUTH_URL: "http://auth" } } as never;
    expect(await scheduledJobControl.execute({ action: "reschedule", jobId: "job_1" }, context)).toContain("requires 'cronExpression'");
    const fetchMock = vi.fn(async () => jsonResponse({ success: true, data: { id: "job_1", status: "active", card: "thread" } }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await scheduledJobControl.execute({ action: "reschedule", jobId: "job_1", cronExpression: "0 10 * * *" }, context)).toContain("NOT moved yet");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://auth/claw/api/v1/scheduled-jobs/job_1/reschedule");
    expect(JSON.parse(String(init.body))).toMatchObject({ cronExpression: "0 10 * * *" });
  });
});
