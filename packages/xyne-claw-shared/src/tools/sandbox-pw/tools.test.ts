import { beforeEach, expect, it, vi } from "vitest";

const call = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => "done"));
vi.mock("../sandbox/tools.js", () => ({ callSandboxTool: call }));

import { SANDBOX_PW_TOOLS } from "./tools.js";

const context = { meta: {} } as never;
const run = (slug: string, params: Record<string, unknown> = {}) => SANDBOX_PW_TOOLS.find((t) => t.slug === slug)!.execute(params, context);

beforeEach(() => call.mockClear());

it("names the data plane's tool and gives it every text, and only what the tool takes", async () => {
  expect(await run("sandbox-pw-click", { element: "Go", ref: "e2", other: "x" })).toBe("done");
  expect(call).toHaveBeenLastCalledWith(context, "browser-click", { element: "Go", ref: "e2" }, 90_000);
  await run("sandbox-pw-type", { ref: "e2", text: "", submit: true });
  expect(call.mock.lastCall!.slice(1, 3)).toEqual(["browser-type", { element: "", ref: "e2", text: "", submit: true }]);
  await run("sandbox-pw-wait-for", { time: 600, text: "Ready" });
  expect(call.mock.lastCall!.slice(1, 3)).toEqual(["browser-wait-for", { text: "Ready", textGone: "", time: 60 }]);
  await run("sandbox-pw-screenshot", { fullPage: true, filename: "x.png" });
  expect(call.mock.lastCall!.slice(1, 3)).toEqual(["browser-screenshot", { fullPage: true }]);
});

it("asks for what is missing", async () => {
  expect(await run("sandbox-pw-navigate")).toBe("Error: url required.");
  expect(await run("sandbox-pw-click", { element: "Go" })).toBe("Error: ref required.");
  expect(call).not.toHaveBeenCalled();
});
