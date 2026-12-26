import { beforeEach, expect, it, vi } from "vitest";

const extractEvalPairs = vi.fn(async () => ({ pairs: [] }));
vi.mock("../src/eval-extract.js", () => ({ extractEvalPairs }));
const { evalExtractRouter } = await import("../src/routes/eval-extract.js");

type Layer = { route: { stack: Array<{ handle: (req: unknown, res: unknown) => Promise<void> }> } };
const handler = (evalExtractRouter as unknown as { stack: Layer[] }).stack[0]!.route.stack.at(-1)!.handle;

async function post(messages: unknown[]): Promise<number> {
  let status = 200;
  const res = { status: (code: number) => ((status = code), res), json: () => res };
  await handler({ body: { messages } }, res);
  return status;
}
const message = (i: number, text = "hi") => ({ id: `m${i}`, text, role: "customer" });

beforeEach(() => extractEvalPairs.mockClear());

it("reads a thread of up to 500 messages and 12,500,000 characters", async () => {
  expect(await post(Array.from({ length: 500 }, (_, i) => message(i)))).toBe(200);
  expect(await post([message(1, "x".repeat(12_499_998))])).toBe(200);
  expect(extractEvalPairs).toHaveBeenCalledTimes(2);
});

it("refuses a longer one before the model is asked", async () => {
  expect(await post(Array.from({ length: 501 }, (_, i) => message(i)))).toBe(400);
  expect(await post([message(1, "x".repeat(12_499_999))])).toBe(400);
  expect(extractEvalPairs).not.toHaveBeenCalled();
});
