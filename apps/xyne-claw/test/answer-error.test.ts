import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { answerError } from "../src/app.js";

const app = express();
app.post("/body", express.json(), (_req, res) => void res.json({}));
app.get("/fault", () => {
  throw new Error("a sentence");
});
app.get("/begun", (_req, res, next) => {
  res.write("one");
  next(new Error("a sentence"));
});
app.use(answerError);

const server = app.listen(0);
let base = "";
const printed = vi.spyOn(console, "error");
beforeAll(async () => {
  if (!server.listening) await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());

it("answers what no route answered, without the error's text", async () => {
  const body = await fetch(`${base}/body`, { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" });
  expect([body.status, await body.json()]).toEqual([400, { success: false, error: "Invalid request" }]);
  const fault = await fetch(`${base}/fault`);
  expect([fault.status, await fault.json()]).toEqual([500, { success: false, error: "Internal server error" }]);
  await expect(fetch(`${base}/begun`).then((res) => res.text())).rejects.toThrow();
  expect(printed).not.toHaveBeenCalled();
});
