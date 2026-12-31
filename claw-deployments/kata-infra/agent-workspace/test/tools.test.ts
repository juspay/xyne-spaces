import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const root = mkdtempSync(path.join(tmpdir(), "workspace-"));
process.env["WORKSPACE_ROOT"] = root;
const { jobs, openFile, runCommand, runTool, startJob } = await import("../src/tools.js");
const at = (name: string) => path.join(root, name);

test("a command gives its output and exit code", async () => {
  assert.deepEqual(await runTool("run", { command: "echo hi; echo no >&2; exit 3" }), { stdout: "hi\n", stderr: "no\n", exitCode: 3, truncated: false });
  const long = (await runTool("run", { command: "head -c 1000001 /dev/zero | tr '\\0' a" }))!;
  assert.equal((long["stdout"] as string).length, 1_000_000);
  assert.equal(long["truncated"], true);
});

const alive = (pid: string) => {
  try {
    return process.kill(Number(pid), 0);
  } catch {
    return false;
  }
};

test("a command that takes too long is stopped with what it started", async () => {
  const { stdout, exitCode } = await runCommand("sleep 60 & echo $!; wait", 300);
  assert.equal(exitCode, 1);
  for (let i = 0; i < 100 && alive(stdout); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(alive(stdout), false);
});

test("what a finished command left in the background goes on", async () => {
  const { stdout, exitCode } = await runCommand("(while sleep 0.1; do echo on; done) & echo $!; exit 3", 300);
  assert.equal(exitCode, 3);
  const pid = stdout.split("\n")[0]!;
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(alive(pid), true);
  process.kill(Number(pid));
});

test("a job that ended is kept until fifty newer ones have", async () => {
  const mine: typeof jobs = new Map();
  const ids: string[] = [];
  for (let i = 0; i < 52; i++) {
    ids.push(startJob("true", mine));
    while (!mine.get(ids[i]!)!.done) await new Promise((r) => setTimeout(r, 2));
  }
  assert.deepEqual(ids.map((id) => mine.has(id)), ids.map((_, i) => i > 1));
});

test("a long job that ends last can be read, and only fifty ended ones are kept", async () => {
  const mine: typeof jobs = new Map();
  const marker = path.join(root, "go-on");
  const long = startJob(`until [ -e '${marker}' ]; do sleep 0.02; done`, mine);
  const short = Array.from({ length: 60 }, () => startJob("true", mine));
  const running = () => [...mine.values()].filter((job) => !job.done).length;
  while (running() > 1) await new Promise((r) => setTimeout(r, 5));
  const kept = mine.size;
  writeFileSync(marker, "");
  while (running() > 0) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual([kept, mine.size], [51, 50]);
  assert.equal(mine.get(long)?.exitCode, 0);
  startJob("true", mine);
  assert.ok(mine.has(long) && short.some((id) => mine.has(id)));
});

test("a command that can't be started leaves no job", () => {
  const mine: typeof jobs = new Map();
  assert.throws(() => startJob("echo \0", mine));
  assert.equal(mine.size, 0);
});

test("the output kept of ended jobs is limited together, the newest first", async () => {
  const mine: typeof jobs = new Map();
  for (const id of ["a", "b", "c"]) mine.set(id, { done: true, stdout: "x".repeat(20_000_000), stderr: "x".repeat(20_000_000), exitCode: 0, truncated: false });
  const last = startJob("echo hi", mine);
  while (!mine.get(last)!.done) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual([...mine.keys()], ["b", "c", last]);
});

test("only so many jobs run at once", async () => {
  const mine: typeof jobs = new Map();
  for (let i = 0; i < 100; i++) mine.set(String(i), { done: false, stdout: "", stderr: "", exitCode: null, truncated: false });
  assert.throws(() => startJob("true", mine), /100 background jobs/);
  mine.get("0")!.done = true;
  startJob("true", mine);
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

test("an output cut inside a character is still text", async () => {
  const [pair, shown] = ["\u{1F600}", "\uFFFD"];
  writeFileSync(at("faces"), `a${pair.repeat(600_000)}`);
  const first = (await runTool("run", { command: "cat faces" }))!["stdout"] as string;
  assert.ok(first.isWellFormed() && first.endsWith(`${pair}${shown}`) && first.length === 1_000_000);
  const last = (await jobDone("cat faces; echo"))["stdout"] as string;
  assert.ok(last.isWellFormed() && last.startsWith(`${shown}${pair}`) && last.length === 1_000_000);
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
