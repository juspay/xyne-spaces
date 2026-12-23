import assert from "node:assert/strict";
import { mkdtempSync, truncateSync, writeFileSync } from "node:fs";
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
  assert.deepEqual(await runTool("read", { path: file }), { path: file, content: " $& $& $1 " });
  await runTool("write", { path: file, content: "aGk=", encoding: "base64" });
  assert.equal(await readFile(file, "utf8"), "hi");
  assert.deepEqual(await runTool("read", { path: " notes/plan.md " }), { path: file, content: "hi" });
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

test("only a named tool with arguments runs", async () => {
  for (const [tool, args] of [["toString", {}], ["setup", {}], [1, {}], ["run", null]] as const) assert.equal(await runTool(tool, args), undefined);
  assert.deepEqual(await runTool("run", { command: 1 }), { error: "command must be a string." });
});
