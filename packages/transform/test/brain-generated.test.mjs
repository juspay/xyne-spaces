import { test } from "node:test";
import assert from "node:assert/strict";
import { fillBrainGenerated, runComposeTemplate } from "../dist/index.js";

test("brainGenerated: placeholders become their values as one safe line", () => {
  const block = "- 2026-12-22 · [[switch-to-adyen|{{v:0}}]] — {{v:1}}\n| [[t\\|{{v:0}}]] | done |";
  const out = fillBrainGenerated(block, ["Switch | to ]Adyen", "Lower fees\nfor India cards"]);
  assert.equal(out, "- 2026-12-22 · [[switch-to-adyen|Switch to Adyen]] — Lower fees for India cards\n| [[t\\|Switch to Adyen]] | done |");
  assert.equal(fillBrainGenerated("{{v:5}}!", []), "!");
});

test("brainGenerated: runs as a compose template", async () => {
  const out = await runComposeTemplate("brainGenerated", { block: "## Parts\n- [[a|{{v:0}}]]", values: ["Alpha"] });
  assert.equal(out, "## Parts\n- [[a|Alpha]]");
});
