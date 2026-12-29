import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { outsideSecrets } from "./redact.js";

/** The sandbox's workspace server is built from its own folder, so it holds copies of these. */
it.each(["redact.ts", "read-range.ts"])("the workspace server's %s is this one", (name) => {
  const at = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  expect(at(`../../../../../claw-deployments/kata-infra/agent-workspace/src/${name}`)).toBe(at(`./${name}`));
});

it("a text is cut after the secret the cut falls in", () => {
  const secret = `MY_TOKEN=${"a1".repeat(24)}`;
  const text = `before ${secret} after`;
  expect(outsideSecrets(text, 20)).toBe(7 + secret.length);
  expect(outsideSecrets(text, 3)).toBe(3);
  expect(outsideSecrets(text, text.length - 2)).toBe(text.length - 2);
});
