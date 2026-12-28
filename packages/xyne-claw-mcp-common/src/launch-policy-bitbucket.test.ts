/** The launch policy with the deployment's Bitbucket at an http address. */
import { expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env["BITBUCKET_BASE_URL"] = "http://bitbucket.example.net/";
});

const { checkLaunch, policyFromEnv } = await import("./launch-policy.js");
const { STATIC_ADAPTERS } = await import("xyne-claw-shared/mcp/connectors/static-adapters");

it("starts Bitbucket at the deployment's own address, and only there without TLS", () => {
  const adapter = STATIC_ADAPTERS["bitbucket"]!;
  if (adapter.transport !== "stdio") throw new Error("bitbucket");
  const launch = { transport: "stdio" as const, ...adapter.buildCommand({ username: "u", token: "t" }) };
  expect(checkLaunch(launch, policyFromEnv({}))).toBeNull();
  const other = { ...launch, env: { ...launch.env, BITBUCKET_BASE_URL: "http://other.example.net" } };
  expect(checkLaunch(other, policyFromEnv({}))).toBe("address: only https URLs");
});
