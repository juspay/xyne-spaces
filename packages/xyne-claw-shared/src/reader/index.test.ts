import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FileReadError, readFile, readPage, readThumbnail, setUpReader, withReaderCall } from "./index.js";
import { decoded, pdf, png } from "./thumbnail.fixture.js";

let dir = "";
let started = 0;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "reader-"));
  started = 0;
});
afterEach(() => {
  vi.useRealTimers();
  setUpReader({});
  rmSync(dir, { recursive: true, force: true });
});

const node = (script: string) => ({ command: process.execPath, args: ["-e", script] });
const WAITS = "setInterval(() => {}, 1000)";
/** Tells its pid as bwrap does, and a test through a file. */
const TELLS = () => `const fs = require("fs"); fs.writeSync(3, JSON.stringify({ "child-pid": process.pid })); fs.writeFileSync(${JSON.stringify(path.join(dir, "pid"))}, String(process.pid));`;

/** The first readers run these scripts, the rest are real ones. */
function readersRun(...scripts: string[]): void {
  setUpReader({ sandbox: (command, args) => (scripts[started++] === undefined ? { command, args } : node(scripts[started - 1]!)) });
}
const pid = () => vi.waitUntil(() => { try { return Number(readFileSync(path.join(dir, "pid"), "utf8")) || undefined; } catch { return undefined; } }, { timeout: 5_000 });
const runs = (p: number) => { try { process.kill(p, 0); return true; } catch { return false; } };

async function workbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("Plan").addRow(["river", 12]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

it("reads a workbook in a process of its own", async () => {
  readersRun();
  expect(await readFile("xlsx", "plan.xlsx", await workbook())).toContain("| river | 12 |");
  expect(started).toBe(1);
});

it("another person's file is read while one takes long, and the same person's waits", async () => {
  readersRun(WAITS);
  const stop = new AbortController();
  const long = withReaderCall({ person: "a", signal: stop.signal }, () => readFile("pdf", "long.pdf", Buffer.from("x"))).catch((err: Error) => err);
  await vi.waitUntil(() => started === 1);
  const buf = await workbook();
  const next = withReaderCall({ person: "a" }, () => readFile("xlsx", "next.xlsx", buf));
  expect(await withReaderCall({ person: "b" }, () => readFile("xlsx", "plan.xlsx", buf))).toContain("river");
  expect(started).toBe(2);
  stop.abort();
  expect(await long).toBeInstanceOf(FileReadError);
  expect(await next).toContain("river");
}, 30_000);

it("a cancelled call ends its reader", async () => {
  readersRun(TELLS() + WAITS);
  const stop = new AbortController();
  const read = withReaderCall({ signal: stop.signal }, () => readFile("pdf", "a.pdf", Buffer.from("x")));
  const reader = await pid();
  expect(runs(reader)).toBe(true);
  stop.abort();
  await expect(read).rejects.toThrow("This file couldn't be read: reading was stopped.");
  expect(runs(reader)).toBe(false);
});

it("a reader past its time is ended", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  readersRun(TELLS() + WAITS);
  const read = readFile("pdf", "a.pdf", Buffer.from("x")).catch((err: Error) => err.message);
  await vi.waitFor(async () => expect(readFileSync(path.join(dir, "pid"), "utf8")).not.toBe(""), { timeout: 5_000 });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await read).toBe("This file couldn't be read: it took longer than 30 seconds.");
});

it("a reader past its memory is ended", async () => {
  readersRun(`${TELLS()} globalThis.kept = Buffer.alloc(600 * 1024 * 1024, 1); ${WAITS}`);
  await expect(readFile("pdf", "a.pdf", Buffer.from("x"))).rejects.toThrow("This file couldn't be read: it needs more than 512 MB of memory.");
  expect(runs(await pid())).toBe(false);
}, 20_000);

it("a reader that writes too much is ended", async () => {
  readersRun(`const b = Buffer.alloc(1024 * 1024); const w = () => process.stdout.write(b, w); w();`);
  await expect(readFile("pdf", "a.pdf", Buffer.from("x"))).rejects.toThrow("it has too much text");
}, 20_000);

it("the place is free again after a crash, a kill and a command that can't start", async () => {
  const buf = await workbook();
  const commands = [node("process.exit(3)"), node("process.kill(process.pid, 'SIGKILL')"), { command: "/no/such/command", args: [] }];
  setUpReader({ filesAtOnce: 1, sandbox: (command, args) => commands[started++] ?? { command, args } });
  await withReaderCall({ person: "a" }, async () => {
    for (const why of ["it may be damaged", "it may be damaged", "the reader could not start"]) {
      await expect(readFile("xlsx", "a.xlsx", buf)).rejects.toThrow(`This file couldn't be read: ${why}.`);
    }
    expect(await readFile("xlsx", "a.xlsx", buf)).toContain("river");
  });
}, 30_000);

it("the place is free again when the command can't even be built", async () => {
  const buf = await workbook();
  setUpReader({ filesAtOnce: 1, sandbox: (command, args) => { if (started++ === 0) throw new Error("none"); return { command, args }; } });
  await expect(readFile("xlsx", "a.xlsx", buf)).rejects.toThrow(FileReadError);
  expect(await readFile("xlsx", "a.xlsx", buf)).toContain("river");
});

it("starts a reader without this process's environment", async () => {
  vi.stubEnv("READER_TEST_VALUE", "here");
  readersRun(`const s = JSON.stringify(Object.keys(process.env).filter((k) => k === "READER_TEST_VALUE").join()); process.stdout.write("result " + s.length + "\\n" + s);`);
  expect(await readFile("docx", "a.docx", Buffer.from("x"))).toBe("");
  vi.unstubAllEnvs();
});

it("where no reader can start, files and pages are refused and none is tried", async () => {
  setUpReader({ unavailable: true, sandbox: (command, args) => { started++; return { command, args }; } });
  await expect(readFile("xlsx", "plan.xlsx", await workbook())).rejects.toThrow(/isn't available/);
  await expect(readPage("<p>river</p>", { convert: true })).rejects.toThrow(/isn't available/);
  await expect(readThumbnail("image/png", png(4, 4))).rejects.toThrow(/isn't available/);
  expect(started).toBe(0);
});

it("gives a page's text and markdown, and only the text when that is asked for", async () => {
  readersRun();
  expect(await readPage("<p>one <b>two</b></p>", { convert: true })).toEqual({ text: "one two", markdown: "one **two**" });
  expect(await readPage("<p>one <b>two</b></p>", { convert: false })).toEqual({ text: "one two" });
});

it("pages have places of their own, apart from files", async () => {
  readersRun(WAITS, WAITS);
  const stop = new AbortController();
  const files = ["a", "b"].map((person) => withReaderCall({ person, signal: stop.signal }, () => readFile("pdf", "a.pdf", Buffer.from("x"))).catch(() => undefined));
  await vi.waitUntil(() => started === 2);
  expect((await readPage("<p>one</p>", { convert: true })).markdown).toBe("one");
  stop.abort();
  await Promise.all(files);
});

it("an archive whose reader is ended keeps the entries read before", async () => {
  const entry = JSON.stringify({ entry: { path: "a.txt", bytes: 5, status: "extracted", outputPath: "a.txt" }, file: { path: "a.txt", content: "river" } });
  readersRun(`process.stdout.write(${JSON.stringify(`entry0 ${entry.length}\n${entry}`)}, () => process.exit(3))`, "process.exit(3)");
  const { files } = await readFile("zip", "all.zip", Buffer.from("x"));
  expect(files.map((f) => f.path)).toEqual(["_MANIFEST.md", "a.txt"]);
  expect(files[0]!.content).toContain("Not read to the end");
  await expect(readFile("zip", "all.zip", Buffer.from("x"))).rejects.toThrow("it may be damaged");
});

it("a file that came whole before the output limit is kept", async () => {
  const entry = JSON.stringify({ entry: { path: "a.txt", bytes: 5, status: "extracted", outputPath: "a.txt" }, file: { path: "a.txt", content: "river" } });
  readersRun(`process.stdout.write(Buffer.concat([Buffer.from(${JSON.stringify(`entry0 ${entry.length}\n${entry}entry1 ${30 * 1024 * 1024}\n`)}), Buffer.alloc(${30 * 1024 * 1024}, 97)]))`);
  const { files } = await readFile("zip", "all.zip", Buffer.from("x"));
  expect(files.map((f) => f.path)).toEqual(["_MANIFEST.md", "a.txt"]);
  expect(files[0]!.content).toContain("too much text");
});

it("an archive of thousands of files nobody can read is listed to its end", async () => {
  const zip = new JSZip();
  for (let i = 0; i < 8_000; i++) zip.file(`${"d".repeat(1_000)}${i}.bin`, "");
  readersRun();
  const { files, manifest } = await readFile("zip", "all.zip", await zip.generateAsync({ type: "nodebuffer" }));
  expect(manifest).toHaveLength(8_000);
  expect(files[0]!.content).not.toContain("Not read to the end");
}, 60_000);

it("a damaged archive says so", async () => {
  readersRun();
  const { files } = await readFile("zip", "all.zip", Buffer.from("not an archive"));
  expect(files).toHaveLength(1);
  expect(files[0]!.content).toContain("Failed to open");
});

it("an archive read to its end has its list and every file once", async () => {
  const zip = new JSZip();
  for (const name of ["a.txt", "b.txt"]) zip.file(name, `in ${name}`);
  readersRun();
  const { files, manifest } = await readFile("zip", "all.zip", await zip.generateAsync({ type: "nodebuffer" }));
  expect(files.map((f) => f.path)).toEqual(["_MANIFEST.md", "a.txt", "b.txt"]);
  expect(manifest).toHaveLength(2);
});

it("says when it was the message's time that ran out", async () => {
  readersRun(WAITS);
  await expect(withReaderCall({ signal: AbortSignal.timeout(300) }, () => readFile("pdf", "long.pdf", Buffer.from("x")))).rejects.toThrow("send fewer or smaller files");
});

it("draws a pdf thumbnail in a process of its own, from the bytes alone", async () => {
  readersRun();
  const image = decoded(await readThumbnail("application/pdf", await pdf([792, 612])));
  expect({ width: image.width, height: image.height }).toEqual({ width: 640, height: 495 });
  expect(started).toBe(1);
}, 30_000);

it("draws an image thumbnail in a process of its own", async () => {
  readersRun();
  const image = decoded(await readThumbnail("image/png", png(1600, 400)));
  expect({ width: image.width, height: image.height }).toEqual({ width: 800, height: 200 });
}, 30_000);

it("starts no reader for a type that has no thumbnail", async () => {
  readersRun();
  expect(await readThumbnail("text/plain", Buffer.from("river"))).toBeNull();
  expect(started).toBe(0);
});

it("gives no thumbnail when the reader finds no picture in the bytes", async () => {
  readersRun();
  expect(await readThumbnail("image/png", Buffer.from("<svg></svg>"))).toBeNull();
  expect(started).toBe(1);
}, 30_000);

it("a thumbnail reader past its time is ended", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  readersRun(TELLS() + WAITS);
  const made = readThumbnail("application/pdf", Buffer.from("%PDF")).catch((err: Error) => err.message);
  await vi.waitFor(async () => expect(readFileSync(path.join(dir, "pid"), "utf8")).not.toBe(""), { timeout: 5_000 });
  await vi.advanceTimersByTimeAsync(15_000);
  expect(await made).toBe("This file couldn't be read: it took longer than 15 seconds.");
  expect(runs(await pid())).toBe(false);
});

it("a thumbnail reader that writes past its limit is ended", async () => {
  readersRun(`const b = Buffer.alloc(1024 * 1024); const w = () => process.stdout.write(b, w); w();`);
  await expect(readThumbnail("image/png", png(4, 4))).rejects.toThrow("it has too much text");
}, 20_000);

it("refuses what a reader gives back when it isn't a jpeg", async () => {
  readersRun(`process.stdin.resume(); process.stdin.on("end", () => process.stdout.write("thumbnail 6\\n<html>"));`);
  await expect(readThumbnail("image/png", png(4, 4))).rejects.toThrow("something other than a jpeg");
});

it("a reader whose renderer is missing gives no thumbnail, and the next one still runs", async () => {
  readersRun(`process.stdin.resume(); process.stdin.on("end", () => { throw new Error("Cannot find module '@embedpdf/pdfium'"); });`);
  await expect(readThumbnail("application/pdf", await pdf([200, 100]))).rejects.toThrow("This file couldn't be read: it may be damaged.");
  expect(decoded(await readThumbnail("image/png", png(4, 4))).width).toBe(4);
}, 30_000);
