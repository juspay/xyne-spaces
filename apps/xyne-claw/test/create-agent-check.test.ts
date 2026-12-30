import { test, expect, vi, afterEach } from "vitest";


import {
  checkCreateAgent,
  createAgentDroppedToolsNote,
  createAgentRefusedText,
  createAgentUnknownToolsText,
} from "../src/create-agent-check.js";
import { useRuntimeTestKey } from "./runtime-test-key.js";

useRuntimeTestKey();

afterEach(() => {
  vi.unstubAllGlobals();
});

function mockCheck(response: unknown): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

test("returns the server's refusal for a taken name", async () => {
  const fetchMock = mockCheck({
    ok: true,
    json: async () => ({ known: true, error: "An agent called **Cricket Scores** already exists here.", notGranted: [] }),
  });

  expect(await checkCreateAgent("run-token", { name: "Cricket Scores" })).toEqual({
    refusal: "An agent called **Cricket Scores** already exists here.",
    notGranted: [],
  });
  expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/internal/agent-create/check");
  const init = fetchMock.mock.calls[0]?.[1] as { headers: Record<string, string>; body: string };
  expect(init.headers["x-session-token"]).toBe("run-token");
  expect(JSON.parse(init.body)).toEqual({ params: { name: "Cricket Scores" } });
});

test("never sends the draft's prompt to the check", async () => {
  const fetchMock = mockCheck({ ok: true, json: async () => ({ error: null, notGranted: [] }) });
  await checkCreateAgent("run-token", { name: "Weather", systemPrompt: "CANARY prompt text", tools: ["web-search"] });
  const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
  expect(body).toEqual({ params: { name: "Weather", tools: ["web-search"] } });

  const sealed = { name: "Weather", systemPrompt: `⟦ref:r_${"a".repeat(24)}⟧` };
  await checkCreateAgent("run-token", sealed);
  expect(JSON.parse(String((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body))).toEqual({ params: sealed });
});

test("reports tools that do not exist", async () => {
  mockCheck({
    ok: true,
    json: async () => ({ known: true, error: null, notGranted: ["sandbox-run-command", 7, ""] }),
  });

  expect(await checkCreateAgent("run-token", { name: "Web Scraper" })).toEqual({
    refusal: null,
    notGranted: ["sandbox-run-command"],
  });
});

test("fails open when the check is unavailable", async () => {
  const pass = { refusal: null, notGranted: [] };
  mockCheck({ ok: false, json: async () => ({}) });
  expect(await checkCreateAgent("run-token", { name: "Weather" })).toEqual(pass);

  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("timeout"); }));
  expect(await checkCreateAgent("run-token", { name: "Weather" })).toEqual(pass);

  expect(await checkCreateAgent("", { name: "Weather" })).toEqual(pass);
});

test("tells the model plainly that no card is coming", () => {
  const text = createAgentRefusedText("An agent called **X** already exists here.");

  expect(text).toContain("NOT queued");
  expect(text).toContain("no draft card will appear");
  expect(text).toContain("Do not say a card is on screen");
});

test("sends the model back to fix unknown tool names", () => {
  const text = createAgentUnknownToolsText(["sandbox-run-command", "sandbox-create-session"]);

  expect(text).toContain("NOT queued");
  expect(text).toContain("`sandbox-run-command`, `sandbox-create-session`");
  expect(text).toContain("Call create-agent again");
});

test("warns about tools still dropped after the retry", () => {
  expect(createAgentDroppedToolsNote(["page-read2"])).toContain("will NOT be granted: `page-read2`");
});
