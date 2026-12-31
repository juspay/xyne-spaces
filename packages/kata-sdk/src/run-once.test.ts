import type { CustomObjectsApi } from "@kubernetes/client-node";
import { afterEach, expect, it, vi } from "vitest";
import { readySandbox } from "./__tests__/ready-sandbox.js";
import { KataClient } from "./client.js";
import { runOnce } from "./run-once.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const client = () =>
  new KataClient({
    routerUrl: "http://router.test",
    minCreateSpacingMs: 0,
    signCall: () => ({}),
    k8sClient: {
      createNamespacedCustomObject: async () => ({}),
      deleteNamespacedCustomObject: async () => ({}),
      ...readySandbox,
    } as unknown as CustomObjectsApi,
  });

/** A sandbox: what `find` lists after the run, the files' real sizes, and its answer to a poll. */
function sandbox(listed: Record<string, number>, sizes: Record<string, number>, poll: () => Promise<Response> | Response) {
  let ran = false;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const { pathname } = new URL(url);
    if (pathname === "/execute") return Response.json({ stdout: ran ? Object.entries(listed).map(([path, size]) => `1\t${size}\t${path}\n`).join("") : "" });
    if (pathname === "/execute/detached") {
      ran = true;
      return Response.json({ jobId: "j" });
    }
    if (pathname === "/jobs/j") return poll();
    if (pathname === "/read") return Response.json({ content: Buffer.alloc(sizes[(JSON.parse(init.body as string) as { path: string }).path]!).toString("base64") });
    return Response.json({});
  });
}

it("leaves out a file that is larger than it was listed as", async () => {
  sandbox({ "/out/a": 10, "/out/grown": 10, "/out/b": 10 }, { "/out/a": 10, "/out/grown": 5000, "/out/b": 10 }, () => Response.json({ done: true, exitCode: 0 }));
  const result = await runOnce(client(), { command: "true", outputDir: "/out", maxOutputFileBytes: 1000 });
  expect(result.outputFiles.map((file) => file.path)).toEqual(["/out/a", "/out/b"]);
  expect(result.skippedOutputFiles).toEqual([{ path: "/out/grown", size: 10 }]);
});

it("keeps the files together under their limit, whatever they were listed as", async () => {
  sandbox({ "/out/a": 10, "/out/b": 10 }, { "/out/a": 900, "/out/b": 900 }, () => Response.json({ done: true, exitCode: 0 }));
  const result = await runOnce(client(), { command: "true", outputDir: "/out", maxOutputTotalBytes: 1000 });
  expect(result.outputFiles.map((file) => file.size)).toEqual([900]);
  expect(result.skippedOutputFiles).toEqual([{ path: "/out/b", size: 10 }]);
});

it("leaves out a file over 100 MiB, whatever limit is asked for", async () => {
  sandbox({ "/out/a": 10, "/out/huge": 150 * 1024 * 1024 }, { "/out/a": 10 }, () => Response.json({ done: true, exitCode: 0 }));
  const result = await runOnce(client(), { command: "true", outputDir: "/out", maxOutputFileBytes: 1e9, maxOutputTotalBytes: 1e9 });
  expect(result.outputFiles.map((file) => file.path)).toEqual(["/out/a"]);
  expect(result.skippedOutputFiles.map((file) => file.path)).toEqual(["/out/huge"]);
});

it.each([1, 2])("returns what the command said when its files are too many to list (list %i)", async (which) => {
  sandbox({ "/out/a": 10 }, { "/out/a": 10 }, () => Response.json({ done: true, exitCode: 0, stdout: "done" }));
  const plain = fetch;
  let lists = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) =>
    url.endsWith("/execute") && ++lists === which ? new Response("x", { headers: { "Content-Length": String(33 * 1024 * 1024) } }) : plain(url, init));
  expect(await runOnce(client(), { command: "true", outputDir: "/out" })).toMatchObject({ stdout: "done", exitCode: 0, outputFiles: [], skippedOutputFiles: [] });
  expect(lists).toBe(which);
});

it("takes a time that isn't in whole milliseconds", async () => {
  sandbox({}, {}, () => Response.json({ done: true, exitCode: 0 }));
  expect((await runOnce(client(), { command: "true", timeoutMs: 1500.4, readyTimeoutMs: 1000.4 })).exitCode).toBe(0);
  vi.spyOn(AbortSignal, "timeout");
  await client().exec("true", { timeoutMs: 1500.4 });
  expect(limits()).toContain(1501);
});

/** The limits given to the calls so far, in ms. */
const limits = () => vi.mocked(AbortSignal.timeout).mock.calls.map(([ms]) => ms);

it("a poll that gets no answer ends with the time for the command", async () => {
  vi.spyOn(AbortSignal, "timeout");
  let limit = 0;
  sandbox({}, {}, () => {
    limit = limits().at(-1)!;
    throw new DOMException("late", "TimeoutError");
  });
  expect(await runOnce(client(), { command: "true", timeoutMs: 1_000 })).toMatchObject({ timedOut: true, exitCode: -1 });
  // the second, and 15 to stop it
  expect(limit).toBeLessThanOrEqual(16_000);
  expect(limit).toBeGreaterThanOrEqual(10_000);
});

it("gives the last poll ten seconds", async () => {
  vi.spyOn(AbortSignal, "timeout");
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    let polls = 0;
    let limit = 0;
    sandbox({}, {}, () => {
      limit = limits().at(-1)!;
      if (polls++ > 0) return Response.json({ done: true, exitCode: 0 });
      vi.setSystemTime(Date.now() + 15_000);
      return Response.json({ done: false });
    });
    expect((await runOnce(client(), { command: "true", timeoutMs: 1_000 })).exitCode).toBe(0);
    expect(limit).toBe(10_000);
  } finally {
    vi.useRealTimers();
  }
});

it("returns a thousand files at most, and lists a thousand more", async () => {
  const names = Array.from({ length: 2500 }, (_, n) => `/out/${n}`);
  const sizes = Object.fromEntries(names.map((name) => [name, 1]));
  sandbox(sizes, sizes, () => Response.json({ done: true, exitCode: 0, stdout: "done" }));
  const result = await runOnce(client(), { command: "true", outputDir: "/out" });
  expect(result.stdout).toBe("done");
  expect(result.outputFiles).toHaveLength(1000);
  expect(result.skippedOutputFiles).toHaveLength(1000);
});

it("returns what the command said when its files take too long", async () => {
  vi.spyOn(AbortSignal, "timeout");
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    sandbox({ "/out/a": 1, "/out/b": 1, "/out/c": 1 }, { "/out/a": 1, "/out/b": 1, "/out/c": 1 }, () => Response.json({ done: true, exitCode: 0, stdout: "done" }));
    const plain = fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const asked = url.endsWith("/read") ? String(init.body) : "";
      if (asked.includes("/out/b")) {
        expect(limits().at(-1)).toBe(80_000);
        vi.setSystemTime(Date.now() + 180_000);
        throw new DOMException("late", "TimeoutError");
      }
      // the first takes 100 s of the three minutes
      if (asked.includes("/out/a")) vi.setSystemTime(Date.now() + 100_000);
      return plain(url, init);
    });
    const result = await runOnce(client(), { command: "true", outputDir: "/out" });
    expect(result.stdout).toBe("done");
    expect(result.outputFiles.map((file) => file.path)).toEqual(["/out/a"]);
    expect(result.skippedOutputFiles.map((file) => file.path)).toEqual(["/out/b", "/out/c"]);
  } finally {
    vi.useRealTimers();
  }
});
