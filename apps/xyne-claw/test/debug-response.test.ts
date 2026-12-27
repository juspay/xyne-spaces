import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { PATHS } from "../src/config.js";
import { debugDirFor } from "../src/debug/index.js";
import { debugRouter } from "../src/routes/debug.js";

vi.mock("../src/session-store.js", () => ({ restoreSessionFromArchive: async () => false }));
vi.mock("../src/storage.js", () => ({ gcsListDebugIndex: async () => [], gcsListDebugRuns: async () => [] }));

it("returns the session without its local directory", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "debug-response-"));
  const original = PATHS.dataDir;
  try {
    Object.assign(PATHS, { dataDir });
    const dir = debugDirFor("example");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "debug-session.json"), JSON.stringify({ sessionId: "example" }));
    const route = debugRouter.stack.find((layer) => layer.route?.path === "/internal/sessions/:convId/debug")!.route!;
    const json = vi.fn();
    await route.stack.at(-1)!.handle({ params: { convId: "example" }, query: {} } as never, { json } as never, vi.fn());
    const { data } = json.mock.calls[0]![0];
    expect(data.debugSession).toEqual({ sessionId: "example" });
    expect(data).not.toHaveProperty("debugDir");
  } finally {
    Object.assign(PATHS, { dataDir: original });
    await rm(dataDir, { recursive: true, force: true });
  }
});
