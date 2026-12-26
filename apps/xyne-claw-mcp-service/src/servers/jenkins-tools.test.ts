import { beforeEach, expect, it, vi } from "vitest";

const safeFetch = vi.fn<(url: string) => Promise<Response>>();
vi.mock("xyne-claw-shared/mcp/safe-fetch", () => ({ safeFetch: (url: string) => safeFetch(url) }));

const { tools } = await import("./jenkins-tools.js");

const config = { baseUrl: "https://ci.example.net", jobPath: "/job/app", username: "u", apiToken: "t" };
const call = (name: string, args: Record<string, unknown>) => tools.find((t) => t.name === name)!.handler(args, { config });
const urls = () => safeFetch.mock.calls.map(([url]) => url);

beforeEach(() => {
  safeFetch.mockReset();
  safeFetch.mockImplementation(async () => new Response("{}"));
});

it.each([
  [{ branch: "main", buildNumber: 7, stageName: "12" }, "/7/execution/node/12/wfapi/log"],
  [{ branch: "main", buildNumber: "7" }, "/7/consoleText"],
])("reads the log %j asks for", async (args, path) => {
  await call("jenkins_get_build_logs", args);
  expect(urls()).toEqual([`https://ci.example.net/job/app/job/main${path}`]);
});

it("takes the latest build when none is named", async () => {
  safeFetch.mockResolvedValueOnce(new Response('{"number":9}'));
  await call("jenkins_get_build_logs", { branch: "feature/x", buildNumber: null });
  expect(urls()).toEqual(["https://ci.example.net/job/app/job/feature%2Fx/lastBuild/api/json", "https://ci.example.net/job/app/job/feature%2Fx/9/consoleText"]);
});

it.each([
  ["jenkins_get_build_logs", { branch: "main", buildNumber: 7, stageName: "../../x" }],
  ["jenkins_get_build_logs", { branch: "main", buildNumber: 7, stageName: "Build and Test" }],
  ["jenkins_get_build_logs", { branch: "main", buildNumber: "7/../../x" }],
  ["jenkins_get_build_status", { branch: "main", buildNumber: "7/../../x" }],
  ["jenkins_get_build_status", { branch: "main", buildNumber: -1 }],
  ["jenkins_get_build_status", { branch: ".." }],
  ["jenkins_list_builds", { branch: "main", limit: "1}&tree=x" }],
  ["jenkins_list_builds", { branch: "main", limit: 1.5 }],
  ["jenkins_trigger_build", { branch: ".." }],
])("%s sends nothing for %j", async (name, args) => {
  await expect(call(name, args)).rejects.toThrow();
  expect(safeFetch).not.toHaveBeenCalled();
});

it("names each stage's id, and says what a stage or build number has to be", async () => {
  safeFetch.mockResolvedValueOnce(new Response('{"number":7,"result":"FAILURE"}')).mockResolvedValueOnce(new Response('{"stages":[{"id":"12","name":"Build and Test","status":"FAILED","durationMillis":2000}]}'));
  expect(JSON.stringify(await call("jenkins_get_build_status", { branch: "main" }))).toContain("Build and Test [id 12]: FAILED (2s)");
  await expect(call("jenkins_get_build_logs", { branch: "main", stageName: "Build and Test" })).rejects.toThrow("jenkins_get_build_status lists each stage of the build with its id");
  await expect(call("jenkins_get_build_status", { branch: "main", buildNumber: "lastBuild" })).rejects.toThrow("leave it out for the latest build");
});
