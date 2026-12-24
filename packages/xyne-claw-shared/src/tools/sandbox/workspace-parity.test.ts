/**
 * What the model is told by a sandbox tool is the same whether the runtime does the work (a plain
 * call) or the sandbox's workspace server does (a sealed one): the real tools, once each way.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { ToolDefinition, ToolExecutionContext } from "../types.js";
import { startFakeK8s, type FakeK8s } from "./__tests__/fakes.js";
import { setRepoConfigLoader } from "./repo-config-source.js";
import { gitRead, sandboxCreate, sandboxEditFile, sandboxReadFile, sandboxRun, sandboxWriteFile } from "./tools.js";

const root = mkdtempSync(path.join(tmpdir(), "parity-"));
process.env["WORKSPACE_ROOT"] = root;
// By a name TypeScript doesn't follow: the server is its own project.
const workspaceTools = new URL("../../../../../claw-deployments/kata-infra/agent-workspace/src/tools.ts", import.meta.url).pathname;
const { runTool } = (await import(/* @vite-ignore */ workspaceTools)) as { runTool: (tool: string, args: unknown) => Promise<Record<string, unknown> | undefined> };

/** git-read names its folder by the path a sandbox has it at. */
const inRoot = (text: string) => text.replace("/workspace/", `${root}/`);

/** The workspace server's plain routes, as its main.ts answers them. */
const server: Server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c)).on("end", () => {
    const send = (body: unknown, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const url = new URL(req.url ?? "/", "http://sandbox.test");
    const body = chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString()) as Record<string, string>) : {};
    try {
      if (url.pathname === "/read") return send({ content: readFileSync(url.searchParams.get("path")!).toString("base64"), encoding: "base64" });
      if (url.pathname === "/write") {
        writeFileSync(body["path"]!, Buffer.from(body["content"]!, body["encoding"] === "base64" ? "base64" : "utf8"));
        return send({ path: body["path"], written: true });
      }
      if (url.pathname === "/execute") {
        try {
          return send({ stdout: execFileSync("/bin/bash", ["-c", inRoot(body["command"]!)], { cwd: root, encoding: "utf8", stdio: "pipe" }), stderr: "", exit_code: 0 });
        } catch (err) {
          const { stdout, stderr, status } = err as { stdout: string; stderr: string; status: number };
          return send({ stdout, stderr, exit_code: status });
        }
      }
      return send({ ok: true });
    } catch (err) {
      return send({ message: String(err) }, 500);
    }
  });
});

const TEXTS = new Set(["cmd", "path", "content", "oldString", "newString"]);
const token = "a1".repeat(24);
const at = (name: string) => path.join(root, name);
let k8s: FakeK8s;
let sessionId: string;
let plain: ToolExecutionContext;
let sealed: ToolExecutionContext;
const held: string[] = [];

beforeAll(async () => {
  k8s = await startFakeK8s();
  k8s.useAsKubeconfig();
  setRepoConfigLoader(async () => ({}));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  plain = {
    config: { KATA_ROUTER_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, KATA_NAMESPACE: "test-ns", KATA_TEMPLATE: "kata-workspace-template" },
    meta: { userId: "user-1", conversationId: "conv-parity", agentSlug: "test-agent" },
  };
  // The data plane's part: the texts filled in, and the result as JSON (sandbox_calls.rs finish).
  const open = (v: unknown): unknown => (Array.isArray(v) ? v.map(open) : typeof v === "string" ? v.replace(/^⟦ref:r_(\d+)⟧$/, (_, n: string) => held[Number(n)]!) : v);
  sealed = {
    ...plain,
    sealedSandboxCall: async ({ tool, args }) => {
      const { truncated: _, ...result } = (await runTool(tool, Object.fromEntries(Object.entries(args).map(([k, v]) => [k, k === "folder" ? inRoot(v as string) : open(v)]))))!;
      return typeof result["error"] === "string" ? { text: `Error: ${result["error"]}`, failed: true } : { text: JSON.stringify(result), failed: false };
    },
  };
  sessionId = (JSON.parse(await sandboxCreate.execute({}, plain)) as { sessionId: string }).sessionId;
});
afterAll(async () => {
  setRepoConfigLoader(null);
  k8s.unref();
  await new Promise((done) => server.close(done));
});

const seal = (text: string) => `⟦ref:r_${String(held.push(text) - 1).padStart(24, "0")}⟧`;
async function both(tool: ToolDefinition, params: Record<string, unknown>, reset: () => void = () => undefined) {
  reset();
  const before = await tool.execute({ sessionId, ...params }, plain);
  const file = typeof params["path"] === "string" && tool !== sandboxReadFile ? readFileSync(params["path"] as string, "utf8") : "";
  reset();
  const markers = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, Array.isArray(v) ? v.map((x: string) => (x ? seal(x) : x)) : TEXTS.has(k) && typeof v === "string" && v ? seal(v) : v]));
  const after = await tool.execute({ sessionId, ...markers }, sealed);
  const read = (text: string): unknown => (text.startsWith("{") ? JSON.parse(text) : text);
  expect(read(after)).toEqual(read(before));
  if (file) expect(readFileSync(params["path"] as string, "utf8")).toBe(file);
  return after;
}

it("a text file is read the same, whole and in part", async () => {
  writeFileSync(at("a.txt"), "one\ntwo\r\nthree ✓\n\nfive\n");
  writeFileSync(at("empty"), "");
  for (const range of [{}, { offset: 2 }, { offset: 2, limit: 2 }, { limit: 1 }, { offset: 99 }, { offset: "3", limit: "1" }, { offset: 0, limit: -1 }, { offset: 1.9 }]) {
    await both(sandboxReadFile, { path: at("a.txt"), ...range });
  }
  await both(sandboxReadFile, { path: at("empty") });
});

it("a secret is hidden the same, also when the lines asked for start inside it", async () => {
  writeFileSync(at("env"), `A=1\nMY_TOKEN=${token}\nurl https://u:${token}@host.test/r\n-----BEGIN ${"PRIVATE"} KEY-----\n${token}\n${token}\n-----END ${"PRIVATE"} KEY-----\nend\n`);
  for (const range of [{}, { offset: 2, limit: 1 }, { offset: 5, limit: 1 }]) expect(await both(sandboxReadFile, { path: at("env"), ...range })).not.toContain(token);
  expect(await both(sandboxReadFile, { path: at("env"), offset: 8, limit: 1 })).toContain("end");
  expect(await both(sandboxRun, { cmd: "cat env" })).not.toContain(token);
});

it("a path through a link names the same file", async () => {
  mkdirSync(at("real/deep"), { recursive: true });
  symlinkSync(at("real/deep"), at("link"));
  writeFileSync(at("real/b.txt"), "through the link");
  writeFileSync(at("b.txt"), "beside it");
  expect(await both(sandboxReadFile, { path: `${root}/link/../b.txt` })).toContain("through the link");
});

it("a large log is read in part the same", async () => {
  writeFileSync(at("log"), "a line of the log\n".repeat(400_000));
  await both(sandboxReadFile, { path: at("log"), offset: 399_990, limit: 5 });
});

it("a command gives the same output and exit code", async () => {
  for (const cmd of ["echo hi", "printf 'a\\nb'", "echo no >&2; exit 1", "true"]) await both(sandboxRun, { cmd });
});

it("a file is written and edited the same", async () => {
  await both(sandboxWriteFile, { path: at("w"), content: "x ✓\n" });
  await both(sandboxWriteFile, { path: at("w"), content: "aGk=", encoding: "base64" });
  const reset = () => writeFileSync(at("w"), "a b $& a\n");
  for (const edit of [{ oldString: "b", newString: "$& $1 $$" }, { oldString: "a", newString: "c" }, { oldString: "a", newString: "c", replaceAll: true }, { oldString: "zz", newString: "c" }, { oldString: "b ", newString: "" }]) {
    await both(sandboxEditFile, { path: at("w"), ...edit }, reset);
  }
});

it("the workspace server's copy of git-read's rules is this one", () => {
  const rules = (file: string | URL) => readFileSync(file, "utf8");
  expect(rules(path.join(path.dirname(workspaceTools), "git-read-rules.ts"))).toBe(rules(new URL("./git-read-rules.ts", import.meta.url)));
});

it("git-read gives the same, and refuses the same", async () => {
  // The tool looks in /workspace/<repo>; here that is this test's folder, both ways.
  const repo = path.join(root, "app");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe" });
  git("init", "-q", "-b", "main");
  writeFileSync(path.join(repo, "a.txt"), `one $x | two\nit's three\nMY_TOKEN=${token}\n`);
  git("add", ".");
  git("commit", "-q", "-m", "first");
  for (const args of [
    ["log", "-1", "--format=%s"], ["show", "HEAD:a.txt"], ["grep", "-n", "it's", "HEAD"], ["grep", "nothing like it"], ["ls-files"], ["show", "HEAD:none"], ["branch", "--list"],
    ["push", "origin", "main"], ["branch", "-D", "main"], ["branch", "new"], ["log", "--output=/tmp/x"], ["diff", "/etc/hosts", "a.txt"], ["fetch", "ext::id"], ["fetch", "origin", "a:b"],
  ]) {
    expect(await both(gitRead, { repo: "app", args }), args.join(" ")).not.toContain(token);
  }
});

it("a sealed git-read takes a pattern no shell reads", async () => {
  const found = await gitRead.execute({ sessionId, repo: "app", args: ["grep", "-E", "\\$x \\| (two|2)", "HEAD"].map(seal) }, sealed);
  expect(JSON.parse(found)).toMatchObject({ exitCode: 0, stdout: "HEAD:a.txt:one $x | two\n" });
});
