import { beforeEach, describe, expect, it, vi } from "vitest";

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

it("reads a build's log", async () => {
  await call("jenkins_get_build_logs", { branch: "main", buildNumber: "7" });
  expect(urls()).toEqual(["https://ci.example.net/job/app/job/main/7/consoleText"]);
});

describe("a stage's log", () => {
  const node = "https://ci.example.net/job/app/job/main/7/execution/node";
  const jenkins = (steps: number[], logs: Record<string, object>) =>
    safeFetch.mockImplementation(async (url) => {
      if (url === `${node}/12/wfapi/describe`) return Response.json({ id: "12", stageFlowNodes: steps.map((id) => ({ id: String(id) })) });
      const log = logs[/node\/(\d+)\/wfapi\/log$/.exec(url)?.[1] ?? ""];
      return log ? Response.json(log) : new Response("", { status: 404 });
    });
  const stageLog = async () => ((await call("jenkins_get_build_logs", { branch: "main", buildNumber: 7, stageName: "12" })).content[0] as { text: string }).text;

  it("is the logs of its steps, in order", async () => {
    jenkins([13, 14, 15], { 13: { text: "one\n" }, 14: { length: 0 }, 15: { text: "two\nthree\n", hasMore: true } });
    expect(await stageLog()).toBe("Logs for build #7, stage id 12\n---\none\n(the end of this step's log)\ntwo\nthree");
  });

  it("takes the last 30 steps of a long stage", async () => {
    const steps = Array.from({ length: 40 }, (_, i) => 100 + i);
    jenkins(steps, Object.fromEntries(steps.map((id) => [id, { text: `step ${id}` }])));
    expect(await stageLog()).toContain("---\n(the last 30 of 40 steps)\nstep 110\n");
    expect(safeFetch).toHaveBeenCalledTimes(31);
  });

  it("says when no step has one, and when the stage can't be read", async () => {
    jenkins([13], { 13: { length: 0 } });
    expect(await stageLog()).toBe("No logs available for stage id 12 of build #7: none of its steps has a log");
    safeFetch.mockImplementation(async () => new Response("", { status: 404 }));
    expect(await stageLog()).toMatch(/^Stage id 12 of build #7 could not be read/);
  });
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
