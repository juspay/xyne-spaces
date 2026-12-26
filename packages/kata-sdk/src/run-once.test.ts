import type { CustomObjectsApi } from "@kubernetes/client-node";
import { afterEach, expect, it, vi } from "vitest";
import { KataClient } from "./client.js";
import { runOnce } from "./run-once.js";

afterEach(() => vi.unstubAllGlobals());

const client = () =>
  new KataClient({
    routerUrl: "http://router.test",
    minCreateSpacingMs: 0,
    k8sClient: {
      createNamespacedCustomObject: async () => ({}),
      deleteNamespacedCustomObject: async () => ({}),
      getNamespacedCustomObject: async ({ plural }: { plural: string }) =>
        plural === "sandboxclaims" ? { status: { sandbox: { name: "box" } } } : { status: { conditions: [{ type: "Ready", status: "True" }] } },
    } as unknown as CustomObjectsApi,
  });

/** A sandbox: what `find` lists after the run, the files' real sizes, and its answer to a poll. */
function sandbox(listed: Record<string, number>, sizes: Record<string, number>, poll: (init: RequestInit) => Promise<Response> | Response) {
  let ran = false;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/execute") return Response.json({ stdout: ran ? Object.entries(listed).map(([path, size]) => `1\t${size}\t${path}\n`).join("") : "" });
    if (pathname === "/execute/detached") {
      ran = true;
      return Response.json({ jobId: "j" });
    }
    if (pathname === "/jobs/j") return poll(init);
    if (pathname === "/read") return Response.json({ content: Buffer.alloc(sizes[searchParams.get("path")!]!).toString("base64") });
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

it("a poll that gets no answer ends with the time for the command", async () => {
  const limits = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => (ms > 15_000 && ms < 17_000 ? AbortSignal.abort(new DOMException("late", "TimeoutError")) : new AbortController().signal));
  try {
    sandbox({}, {}, ({ signal }) => new Promise((_, reject) => {
      if (signal?.aborted) reject(signal.reason as Error);
      else signal?.addEventListener("abort", () => reject(signal.reason as Error));
    }));
    expect(await runOnce(client(), { command: "true", timeoutMs: 1_000 })).toMatchObject({ timedOut: true, exitCode: -1 });
  } finally {
    limits.mockRestore();
  }
});
