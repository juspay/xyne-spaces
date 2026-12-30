import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const webhookSrc = readFileSync(resolve(here, "./webhook.ts"), "utf8");

it("logs a goal judge's decision without its free-text reason", () => {
  const lines = webhookSrc.split("\n").filter((line) => line.includes("log.info(`[goal] terminated"));
  expect(lines).toHaveLength(1);
  for (const line of lines) expect(line).not.toMatch(/reason/);
});
