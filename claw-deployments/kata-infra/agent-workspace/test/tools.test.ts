import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const root = mkdtempSync(path.join(tmpdir(), "workspace-"));
process.env["WORKSPACE_ROOT"] = root;
const { openFile, runTool } = await import("../src/tools.js");
const at = (name: string) => path.join(root, name);

test("a command gives its output and exit code", async () => {
  assert.deepEqual(await runTool("run", { command: "echo hi; echo no >&2; exit 3" }), { stdout: "hi\n", stderr: "no\n", exitCode: 3, truncated: false });
  const long = (await runTool("run", { command: "head -c 1000001 /dev/zero | tr '\\0' a" }))!;
  assert.equal((long["stdout"] as string).length, 1_000_000);
  assert.equal(long["truncated"], true);
});

test("a background job is polled until it ends", async () => {
  const { jobId } = (await runTool("start", { command: "echo later" })) as { jobId: string };
  assert.match(jobId, /^[0-9a-f]{16}$/);
  let job = await runTool("job", { jobId });
  for (let i = 0; i < 100 && !job!["done"]; i++) {
    await new Promise((r) => setTimeout(r, 20));
    job = await runTool("job", { jobId });
  }
  assert.deepEqual(job, { done: true, stdout: "later\n", stderr: "", exitCode: 0, truncated: false });
  const long = (await runTool("start", { command: "head -c 1000001 /dev/zero | tr '\\0' a; echo end" })) as { jobId: string };
  for (let i = 0; i < 200 && !(job = await runTool("job", long))!["done"]; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok((job!["stdout"] as string).length === 1_000_000 && (job!["stdout"] as string).endsWith("aend\n") && job!["truncated"], "the end of a long output");
  assert.deepEqual(await runTool("job", { jobId: "0".repeat(16) }), { error: "Job not found." });
});

test("a file is written, edited and read", async () => {
  const file = at("notes/plan.md");
  assert.deepEqual(await runTool("write", { path: file, content: "a $& b a" }), { path: file, written: true });
  assert.match((await runTool("edit", { path: file, oldString: "a", newString: "c" }))!["error"] as string, /matches 2 times/);
  assert.match((await runTool("edit", { path: file, oldString: "zz", newString: "c" }))!["error"] as string, /not found/);
  assert.deepEqual(await runTool("edit", { path: file, oldString: "b", newString: "$& $1" }), { path: file, replaced: 1 });
  assert.deepEqual(await runTool("edit", { path: file, oldString: "a", newString: "", replaceAll: true }), { path: file, replaced: 2 });
  assert.deepEqual(await runTool("read", { path: file }), { path: file, content: " $& $& $1 ", totalLines: 1, encoding: "utf8" });
  await runTool("write", { path: file, content: "aGk=", encoding: "base64" });
  assert.equal(await readFile(file, "utf8"), "hi");
  assert.deepEqual(await runTool("read", { path: " notes/plan.md " }), { path: file, content: "hi", totalLines: 1, encoding: "utf8" });
  assert.match((await runTool("read", { path: at("none") }))!["error"] as string, /ENOENT/);
});

test("a binary file and a delivered one come as bytes with a type", async () => {
  writeFileSync(at("a.PNG"), Buffer.from([1, 0, 2]));
  const file = { name: "a.PNG", mimeType: "image/png", data: "AQAC" };
  assert.deepEqual(await runTool("read", { path: at("a.PNG") }), file);
  assert.deepEqual(await runTool("deliver", { path: at("a.PNG") }), file);
  writeFileSync(at("big.bin"), Buffer.alloc(7 * 1024 * 1024 + 1));
  assert.match((await runTool("read", { path: at("big.bin") }))!["error"] as string, /over the/);
  assert.deepEqual(await runTool("deliver", { path: at("big.bin") }), { stream: true });
  truncateSync(at("big.bin"), 100 * 1024 * 1024 + 1);
  assert.match((await runTool("deliver", { path: at("big.bin") }))!["error"] as string, /over the/);
});

test("a file is streamed as it is, up to the limit", async () => {
  for (const size of [0, 3, 200_000]) {
    writeFileSync(at("out.zip"), Buffer.alloc(size, 7));
    const file = await openFile({ path: at("out.zip") });
    assert.ok(!("error" in file));
    const { body, ...about } = file;
    assert.deepEqual(about, { name: "out.zip", mimeType: "application/zip", size });
    assert.deepEqual(Buffer.concat(await body.toArray()), Buffer.alloc(size, 7));
  }
  for (const args of [{ path: at("big.bin") }, { path: root }, { path: at("none") }, {}, null]) assert.ok("error" in (await openFile(args)), JSON.stringify(args));
});

const token = "a1".repeat(24);
const key = `-----BEGIN ${"PRIVATE"} KEY-----\n${`${"k9".repeat(32)}\n`.repeat(20)}-----END ${"PRIVATE"} KEY-----`;
const jobDone = async (command: string) => {
  const { jobId } = (await runTool("start", { command })) as { jobId: string };
  for (let i = 0; i < 1000; i++) {
    const job = (await runTool("job", { jobId }))!;
    if (job["done"]) return job;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("the job did not end");
};

test("secrets are replaced before anything is cut", async () => {
  writeFileSync(at("env"), `MY_TOKEN=${token}\n`);
  for (const result of [await runTool("run", { command: "cat env; cat env >&2; exit 1" }), await jobDone("cat env; cat env >&2"), await runTool("read", { path: at("env") })]) {
    assert.ok(!JSON.stringify(result).includes(token) && JSON.stringify(result).includes("[REDACTED_ENV_SECRET]"), JSON.stringify(result));
  }
  // One the cut falls inside, at the end of a command's output and at the start of a job's.
  writeFileSync(at("late"), `${"x".repeat(999_960)}\n${key}`);
  assert.ok(!((await runTool("run", { command: "cat late" }))!["stdout"] as string).includes("k9k9"));
  writeFileSync(at("early"), `${key}\n${"x".repeat(1_000_000 - 700)}`);
  assert.ok(!((await jobDone("cat early"))["stdout"] as string).includes("k9k9"));
  assert.match((await runTool("read", { path: `/none/MY_TOKEN=${token}` }))!["error"] as string, /REDACTED/);
});

test("a job that drops the start of a long output drops no half of a secret", async () => {
  writeFileSync(at("long"), `${key}\n`.repeat(17_000));
  const job = await jobDone("cat long; echo end");
  assert.ok(job["truncated"] === true && (job["stdout"] as string).endsWith("end\n") && !(job["stdout"] as string).includes("k9k9"));
});

test("lines of a large text are read, and not all of it", async () => {
  writeFileSync(at("log"), "a line of the log\n".repeat(400_000));
  assert.deepEqual(await runTool("read", { path: at("log"), offset: 399_999, limit: 1 }), { path: at("log"), content: "a line of the log", startLine: 399_999, endLine: 399_999, totalLines: 400_001, encoding: "utf8" });
  assert.match((await runTool("read", { path: at("log") }))!["error"] as string, /offset and limit/);
  writeFileSync(at("key"), key);
  assert.ok(!JSON.stringify(await runTool("read", { path: at("key"), offset: 3, limit: 2 })).includes("k9k9"), "lines inside a secret");
});

test("a path goes to the filesystem as it is given", async () => {
  mkdirSync(at("real/deep"), { recursive: true });
  symlinkSync(at("real/deep"), at("link"));
  writeFileSync(at("real/a.txt"), "through the link");
  writeFileSync(at("a.txt"), "beside it");
  for (const file of [`${root}/link/../a.txt`, "link/../a.txt"]) assert.equal((await runTool("read", { path: file }))!["content"], "through the link");
  assert.match((await runTool("read", { path: " " }))!["error"] as string, /empty/);
});

test("only a regular file is read", async () => {
  execFileSync("mkfifo", [at("pipe")]);
  for (const tool of ["read", "deliver"]) for (const file of [at("pipe"), root]) assert.match((await runTool(tool, { path: file }))!["error"] as string, /not a file/);
});

test("only a named tool with arguments runs", async () => {
  for (const [tool, args] of [["toString", {}], ["setup", {}], [1, {}], ["run", null]] as const) assert.equal(await runTool(tool, args), undefined);
  assert.deepEqual(await runTool("run", { command: 1 }), { error: "command must be a string." });
});

test("a call kept to one folder reads nothing outside it, through a link either", async () => {
  mkdirSync(at("repos"), { recursive: true });
  writeFileSync(at("repos/a"), "inside");
  writeFileSync(at("beside"), "outside");
  symlinkSync(at("beside"), at("repos/link"));
  const within = at("repos");
  assert.equal((await runTool("read", { path: at("repos/a"), within }))!["content"], "inside");
  for (const path of [at("beside"), at("repos/link"), `${within}/../beside`, "/proc/self/cmdline", "/etc/hosts"]) {
    for (const tool of ["read", "deliver"]) assert.ok((await runTool(tool, { path, within }))!["error"], `${tool} ${path}`);
    assert.ok("error" in (await openFile({ path, within })), path);
  }
});

test("git reads one repository, without a shell, within its rules", async () => {
  const folder = at("repo");
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe" });
  mkdirSync(folder);
  git("init", "-q", "-b", "main");
  writeFileSync(path.join(folder, "a.txt"), `$(touch ${at("ran")}); two\nMY_TOKEN=${token}\n`);
  git("add", ".");
  git("commit", "-q", "-m", "first");
  const read = (...args: unknown[]) => runTool("git", { folder, args });
  const shown = (await read("show", "HEAD:a.txt"))!;
  assert.ok(shown["exitCode"] === 0 && (shown["stdout"] as string).startsWith("$(touch") && !JSON.stringify(shown).includes(token), JSON.stringify(shown));
  assert.equal((await read("grep", "-F", `$(touch ${at("ran")}); two`, "HEAD"))!["exitCode"], 0);
  assert.equal((await read("grep", "none of it"))!["exitCode"], 1);
  assert.ok(!existsSync(at("ran")));
  // One that reads its input ends.
  assert.equal((await read("cat-file", "--batch"))!["exitCode"], 0);
  for (const args of [["push"], ["branch", "new"], ["log", `--output=${at("ran")}`], ["diff", "/etc/hosts", "a.txt"], ["log", 1], []]) assert.equal(typeof (await read(...args))!["error"], "string", args.join(" "));
  assert.ok(!existsSync(at("ran")));
  assert.match((await runTool("git", { folder, args: "log" }))!["error"] as string, /list/);
});
