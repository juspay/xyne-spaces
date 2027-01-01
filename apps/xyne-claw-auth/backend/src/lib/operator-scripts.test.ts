import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const backend = fileURLToPath(new URL("../../", import.meta.url));

/** Runs an operator script against a local address nothing listens on. */
function run(script: string, args: string[], env: Record<string, string>): string {
  const out = spawnSync(process.execPath, ["--import", "tsx", `scripts/${script}`, ...args], {
    cwd: backend,
    encoding: "utf8",
    env: { PATH: process.env["PATH"] ?? "", DATABASE_URL: "postgresql://localhost:1/none", ...env },
  });
  expect(out.status).not.toBe(0);
  return out.stderr + out.stdout;
}

describe("operator scripts", () => {
  it("cleanup-sdlc-local runs only where NODE_ENV is development or test", () => {
    expect(run("cleanup-sdlc-local.ts", ["--yes"], { NODE_ENV: "production" })).toContain("NODE_ENV must be development or test");
  }, 60_000);

  it("cleanup-sdlc-local runs only with a local database user", () => {
    const env = { NODE_ENV: "development", DATABASE_URL: "postgresql://app%40project.iam@localhost:1/none" };
    expect(run("cleanup-sdlc-local.ts", ["--yes"], env)).toContain("names a cloud database user");
  }, 60_000);

  it("reregister-webhooks reads the user token and the session id from the environment only", () => {
    expect(readFileSync(`${backend}scripts/reregister-webhooks.ts`, "utf8")).not.toContain("--session-id");
    expect(run("reregister-webhooks.ts", ["--user-token=x"], { NODE_ENV: "test" })).toContain("fatal: SPACES_USER_TOKEN is required");
  }, 60_000);
});
