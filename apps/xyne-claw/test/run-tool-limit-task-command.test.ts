import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * A task that starts with a command (`/explainer`, `/record-skill`, …) force-mounts that command's
 * tools. A run with a tool limit must not get past its list that way: the forced tools are only
 * those the limit's custom list allows, and the limit is read before they are mounted.
 */
describe("a limited run's task command", () => {
  it("mounts only the command tools the limit allows", () => {
    const src = readFileSync(new URL("../src/routes/run.ts", import.meta.url), "utf8");
    const forced = src.slice(src.indexOf("const commandToolLimit"), src.indexOf("const meta: Record<string, string>"));
    expect(forced).toContain("runToolLimitOf(agentConfig ?? {})");
    expect(forced).toContain('runToolLimitAllows(commandToolLimit, "custom", name)');
    expect(src.indexOf("const commandToolLimit")).toBeLessThan(src.indexOf("forcedCustomSlugs: [...forcedTaskCommandTools]"));
  });
});
