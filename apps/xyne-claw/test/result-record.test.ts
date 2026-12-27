/** A finished run's record: written before its result is sent, and replayed when the run is delivered again. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunResult } from "../src/agent.js";
import { useRuntimeTestKey } from "./runtime-test-key.js";

useRuntimeTestKey();
type TaskOptions = { structuredOutputRef?: { value?: unknown } };
const m = vi.hoisted(() => ({ internalFetch: vi.fn(), callbackFetch: vi.fn(), runTask: vi.fn(), records: new Map<string, Buffer>(), sealed: new Map<string, string>(), sealing: true, summary: "" }));
vi.mock("../src/safe-fetch.js", async (original) => ({ ...(await original<object>()), internalFetch: m.internalFetch, callbackFetch: m.callbackFetch }));
vi.mock("../src/storage.js", async (original) => ({
  ...(await original<object>()),
  gcsDownloadResultMarker: async (key: string) => m.records.get(key) ?? null,
  gcsUploadResultMarker: async (key: string, data: Buffer) => { m.records.set(key, data); return true; },
}));
vi.mock("../src/agent.js", async (original) => ({ ...(await original<object>()), runTask: m.runTask }));
vi.mock("../src/custom-tools.js", async (original) => {
  const real = await original<typeof import("../src/custom-tools.js")>();
  return { ...real, loadCustomTools: (...args: Parameters<typeof real.loadCustomTools>) => ({ ...real.loadCustomTools(...args), getLastAttachmentSummary: () => m.summary, getAttachments: () => (m.summary ? [{ fileName: "a.html", mimeType: "text/html", data: "" }] : []) }) };
});

const { SERVER } = await import("../src/config.js");
const { executeRunFromPayload } = await import("../src/run-execution.js");
const { ANSWER_NOT_KEPT, ANSWER_NOT_SEALED, FILES_ONLY_ANSWER, fillRefMarkers } = await import("xyne-claw-shared/text-refs");
const { recordedAnswer } = await import("../src/result-record.js");

const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const ref = (n: number) => `⟦ref:r_${String(n).padStart(24, "0")}⟧`;
const READABLE = "The answer: 42 invoices are open";
const done = (more: Partial<RunResult> = {}) => ({ text: "", toolsUsed: ["send-mail"], toolInvocations: [], tokenUsage: {}, ...more }) as RunResult;
const payload = {
  sessionId: "s1", idempotencyKey: "root-1", sessionToken: "token", userId: "u1", agentSlug: "tester", conversationId: "c1", task: "x",
  callbackUrl: `${SERVER.authServiceUrl}/result`,
};
/** One delivery of the queued run; the bodies it sent as its result. */
async function deliver(more: object = {}): Promise<Array<Record<string, unknown>>> {
  m.callbackFetch.mockClear();
  await executeRunFromPayload({ ...payload, ...more });
  return m.callbackFetch.mock.calls.filter(([url]) => url === payload.callbackUrl).map(([, init]) => JSON.parse(init.body));
}
const record = () => m.records.get("root-1")!.toString("utf8");
/** What claw-auth shows for a text: its markers opened. */
const opened = (text: string) => text.replace(/⟦ref:[^⟧]+⟧/g, (marker) => m.sealed.get(marker) ?? marker);

const formatted = (format: object, value: unknown) => {
  m.runTask.mockImplementation(async (options: TaskOptions) => { options.structuredOutputRef!.value = value; return done(); });
  return { agentConfig: { outputFormat: format } };
};
const asMarkdown = () => formatted({ type: "markdown" }, READABLE);

beforeEach(() => {
  m.records.clear();
  m.sealed.clear();
  m.sealing = true;
  m.summary = "";
  m.runTask.mockReset().mockResolvedValue(done({ text: ref(1) }));
  m.callbackFetch.mockReset().mockImplementation(async () => reply(200));
  m.internalFetch.mockReset().mockImplementation(async (url: string, init?: { body?: string }) => {
    if (String(url).endsWith("/data-plane/ticket")) return reply(200, { success: true, data: { runId: "run_1", claimTicket: "t", platformCredentialRef: "p", classifierCredentialRef: "c" } });
    if (String(url).endsWith("/v1/runs/claim")) return reply(200, { leaseUntil: 1 });
    if (String(url).endsWith("/v1/refs/seal")) {
      if (!m.sealing) return reply(503, { error: "unavailable" });
      const items = (JSON.parse(init!.body!).items as Array<{ text: string }>).map(({ text }) => {
        const marker = ref(100 + m.sealed.size);
        m.sealed.set(marker, text);
        return { ref: marker.slice(5, -1), marker, facts: { chars: text.length, tokens: 1, empty: false } };
      });
      return reply(200, { items });
    }
    return reply(200, { success: true, data: [] });
  });
});

describe("the record of a finished run", () => {
  it.each([
    ["an agent with an output format", asMarkdown],
    ["the twin's message", () => {
      m.runTask.mockResolvedValue(done({ twinDelivery: { action: "reply", message: READABLE } as unknown as NonNullable<RunResult["twinDelivery"]> }));
      return { agentSlug: "digital-twin", eventType: "USER_MENTIONED" };
    }],
  ])("holds markers for %s", async (_name, setUp) => {
    const [sent] = await deliver(setUp());
    expect(sent).toMatchObject({ status: "completed", result: READABLE });
    expect(record()).not.toContain("42 invoices");
    expect(JSON.parse(record())).toMatchObject({ idempotencyKey: "root-1", sessionId: "s1", status: "completed", toolsUsed: ["send-mail"], completedAt: expect.any(String) });
    expect(opened(JSON.parse(record()).result)).toBe(READABLE);
  });

  it("and the callback hold markers for the attachment summary; the files go out without it when it can't be sealed", async () => {
    m.summary = READABLE;
    m.runTask.mockResolvedValue(done());
    const [sent] = await deliver();
    expect(JSON.stringify(m.callbackFetch.mock.calls)).not.toContain("42 invoices");
    expect(opened(sent!["result"] as string)).toBe(READABLE);
    m.sealing = false;
    m.records.clear();
    expect(await deliver()).toEqual([expect.objectContaining({ status: "completed", result: FILES_ONLY_ANSWER })]);
  });

  it("keeps an answer that is markers, and seals only the text beside them", async () => {
    await deliver();
    expect(JSON.parse(record()).result).toBe(ref(1));
    expect(m.sealed.size).toBe(0);
    m.runTask.mockResolvedValue(done({ text: `Hello ${ref(1)}\n\n${ref(2)} bye` }));
    m.records.clear();
    await deliver();
    expect([...m.sealed.values()]).toEqual(["Hello ", " bye"]);
    expect(opened(JSON.parse(record()).result)).toBe(`Hello ${ref(1)}\n\n${ref(2)} bye`);
  });

  it("keeps a JSON answer valid, with each text sealed on its own", async () => {
    const value = { title: ref(1), priority: "high", points: 3, tags: [ref(2), "new"], done: false };
    await deliver(formatted({ type: "json", schema: { type: "object" } }, value));
    const kept = JSON.parse(JSON.parse(record()).result);
    expect(kept).toMatchObject({ title: ref(1), points: 3, tags: [ref(2), expect.stringMatching(/^⟦ref:/)], done: false });
    expect(JSON.parse(opened(JSON.stringify(kept)))).toEqual(value);
  });

  it("seals the words around a marker inside a JSON answer's text, from a template too", async () => {
    const value = { status: `Status: ${ref(1)}, see ${ref(2)}`, title: ref(1), note: "", points: 3, list: [`${ref(2)} "quoted"`] };
    await deliver(formatted({ type: "json", schema: { type: "object" } }, value));
    const kept = JSON.parse(JSON.parse(record()).result);
    expect([...m.sealed.values()]).toEqual(["Status: ", ", see ", ' "quoted"']);
    expect(kept).toMatchObject({ status: expect.stringMatching(/^(⟦ref:r_[0-9a-f]{24}⟧){4}$/), title: ref(1), note: "", points: 3 });
    const texts = new Map([...m.sealed].map(([marker, text]) => [marker.slice(5, -1), text]));
    expect(JSON.parse(fillRefMarkers(JSON.stringify(kept), texts))).toEqual(value);

    m.records.clear();
    await deliver(formatted({ type: "json", schema: { type: "object" }, template: '{"msg":"Status: {{status}}"}' }, { status: ref(1) }));
    expect(JSON.parse(opened(JSON.parse(record()).result))).toEqual({ msg: `Status: ${ref(1)}` });
  });

  it("has no answer outside a data-plane run", async () => {
    expect(await recordedAnswer(READABLE)).toEqual({});
  });
});

it("a result carries its answer once, as `result`", async () => {
  const value = { invoices: 42 };
  const [sent] = await deliver({ ...formatted({ type: "json", schema: { type: "object" } }, value), eventType: "automation" });
  expect(JSON.parse(opened(sent!["result"] as string))).toEqual(value);
  const { result: _result, ...rest } = sent!;
  expect(JSON.stringify(rest)).not.toContain("invoices");
});

describe("a finished run delivered again", () => {
  /** The pod ends after it wrote the record and before its result arrived. */
  const crashBeforeResult = async (more: object) => {
    m.callbackFetch.mockImplementation(async () => reply(400));
    await deliver(more);
    m.callbackFetch.mockImplementation(async () => reply(200));
    m.runTask.mockClear();
  };

  it("sends its answer once and does not start", async () => {
    const more = asMarkdown();
    await crashBeforeResult(more);
    const sent = await deliver(more);
    expect(m.runTask).not.toHaveBeenCalled();
    expect(sent).toEqual([expect.objectContaining({ sessionId: "s1", status: "completed", toolsUsed: ["send-mail"] })]);
    expect(opened(sent[0]!["result"] as string)).toBe(READABLE);
  });

  it("says also then that a JSON format's answer is one text", async () => {
    const more = formatted({ type: "json", schema: { type: "string" } }, '{"name":"x"}');
    const [first] = await deliver(more);
    expect(first).toMatchObject({ status: "completed", answerIsText: true });
    m.records.clear();
    await crashBeforeResult(more);
    expect(await deliver(more)).toEqual([expect.objectContaining({ status: "completed", answerIsText: true })]);
    m.records.clear();
    expect((await deliver(formatted({ type: "json", schema: { type: "object" } }, { name: "x" })))[0]).not.toHaveProperty("answerIsText");
  });

  it("sends the answer of a record that holds it as text", async () => {
    m.records.set("root-1", Buffer.from(JSON.stringify({ idempotencyKey: "root-1", sessionId: "s1", status: "completed", result: READABLE, toolsUsed: [] })));
    expect(await deliver()).toEqual([expect.objectContaining({ status: "completed", result: READABLE })]);
    expect(m.runTask).not.toHaveBeenCalled();
  });

  it("says the answer is lost when it couldn't be sealed", async () => {
    m.sealing = false;
    const more = asMarkdown();
    await crashBeforeResult(more);
    expect(JSON.parse(record())).toMatchObject({ status: "completed" });
    expect(record()).not.toContain("42 invoices");
    expect(await deliver(more)).toEqual([expect.objectContaining({ status: "completed", result: ANSWER_NOT_KEPT })]);
    expect(m.runTask).not.toHaveBeenCalled();
  });

  it("ends in an error when a JSON answer can't be sealed, and does not start again", async () => {
    m.sealing = false;
    const more = formatted({ type: "json", schema: { type: "object" } }, { title: ref(1), note: READABLE });
    const [failed] = await deliver(more);
    expect(failed).toMatchObject({ status: "failed", error: ANSWER_NOT_SEALED });
    expect(failed).not.toHaveProperty("result");
    expect(failed).not.toHaveProperty("emptyReason");
    expect(JSON.stringify(m.callbackFetch.mock.calls) + record()).not.toContain("42 invoices");
    m.runTask.mockClear();
    expect(await deliver(more)).toEqual([expect.objectContaining({ status: "completed", result: ANSWER_NOT_KEPT })]);
    expect(m.runTask).not.toHaveBeenCalled();
  });

  it("sends an empty answer as empty", async () => {
    m.runTask.mockResolvedValue(done());
    await crashBeforeResult({});
    expect(await deliver()).toEqual([expect.objectContaining({ status: "completed", result: "" })]);
  });
});
