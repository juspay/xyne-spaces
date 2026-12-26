import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { xlsxOf, zipOf } from "../../../attachments/__fixtures__/office-files.js";
import { withCallEnv } from "../../call-env.js";
import { kbScopeEnv, type KbScope } from "./tools.js";
import { extractXlsxText } from "./xlsx.js";

const spacesFetch = vi.fn();
const spacesFetchBuffer = vi.fn();
vi.mock("../../xyne-spaces-client.js", () => ({ spacesFetch, spacesFetchBuffer, search: vi.fn() }));
const { callKbTool } = await import("./handlers.js");

// What the agent's bot can read: two collections, a file in each.
const TREE = {
  collections: [
    { id: "c1", name: "Runbooks", scopeType: "WORKSPACE", scopeId: "w1", parentId: null, rootCollectionId: null, items: [{ id: "f1", name: "deploy.md", itemType: "file", fileId: "v1" }] },
    { id: "c2", name: "HR", scopeType: "WORKSPACE", scopeId: "w1", parentId: null, rootCollectionId: null, items: [{ id: "f2", name: "salaries.md", itemType: "file", fileId: "v2" }] },
  ],
};

const run = (scope: KbScope | null, tool: string, args: Record<string, unknown>) =>
  withCallEnv({ XYNE_SPACES_AGENT_TOKEN: "agent", XYNE_SPACES_WORKSPACE_ID: "w1", XYNE_KB_SCOPE: scope ? kbScopeEnv(scope) : "" }, () => callKbTool(tool, args));
const text = (r: Awaited<ReturnType<typeof callKbTool>>) => (r.content[0] as { text: string }).text;

describe("the knowledge base in the MCP service", () => {
  beforeEach(() => {
    spacesFetch.mockReset().mockResolvedValue(TREE);
    spacesFetchBuffer.mockReset().mockResolvedValue({ buffer: Buffer.from("step 1: deploy"), contentType: "text/markdown" });
  });

  it("reads a file the agent's grants cover", async () => {
    const r = await run({ kbScope: "COLLECTIONS", grants: [{ collectionId: "c1", fileId: null }] }, "kb-read-file", { fileId: "f1" });
    expect(r.isError).toBeUndefined();
    expect(text(r)).toContain("step 1: deploy");
    expect(spacesFetch).toHaveBeenCalledWith("/api/collections/claw/accessible?includeItems=1", { method: "GET" });
  });

  it("reads a workbook, and answers with the limit when it unpacks to more", async () => {
    const read = async (buffer: Buffer) => {
      spacesFetchBuffer.mockResolvedValue({ buffer, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      return text(await run({ kbScope: "USER", grants: [] }, "kb-read-file", { fileId: "f1" }));
    };
    const load = vi.spyOn(Object.getPrototypeOf(new ExcelJS.Workbook().xlsx), "load");
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("Costs").addRow(["Desk", 40]);
    expect(await read(Buffer.from(await workbook.xlsx.writeBuffer()))).toContain("### Sheet: Costs\nRow 1: A1: Desk | B1: 40");
    expect(load).toHaveBeenCalledTimes(1);
    const large = await zipOf({ "xl/worksheets/sheet1.xml": Buffer.alloc(51 * 1024 * 1024, " ") }, "STORE");
    expect(await read(large)).toBe("Failed to read file `f1`: This file is too large to read here: a part of it is over 50 MB when unpacked.");
    expect(load).toHaveBeenCalledTimes(1);
    load.mockRestore();
  });

  it("stops within its limits and says so, whatever the cells hold", async () => {
    const cells = (n: number) => Array.from({ length: n }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="s"><v>0</v></c></row>`).join("");
    const start = performance.now();
    const breaks = await extractXlsxText(await xlsxOf({ S: cells(41), T: cells(1) }, `<si><t>${`${"x".repeat(23)}_x000D_\n`.repeat(100)}</t></si>`), "f.xlsx");
    expect(breaks).toMatch(/…\(truncated to 100k characters\)$/);
    const blank = await extractXlsxText(await xlsxOf({ S: cells(5000) }, `<si><t xml:space="preserve">${" ".repeat(1000)}</t></si>`), "f.xlsx");
    expect(blank).toMatch(/not read: its cells hold more than 1,000,000 characters, most of them blank\)$/);
    expect(blank).not.toContain("_Empty sheet._");
    const far = `<row r="1048576"><c r="A1048576"><v>1</v></c></row>`;
    expect(await extractXlsxText(await xlsxOf(Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`S${i}`, far]))), "f.xlsx")).toMatch(/not read: its sheets have more than 20,000,000 rows\)$/);
    expect(performance.now() - start).toBeLessThan(8000);
  }, 30_000);

  it("refuses a file the bot can read but the grants don't cover", async () => {
    const r = await run({ kbScope: "COLLECTIONS", grants: [{ collectionId: "c1", fileId: null }] }, "kb-read-file", { fileId: "f2" });
    expect(r.isError).toBe(true);
    expect(spacesFetchBuffer).not.toHaveBeenCalled();
  });

  it("in USER mode is bounded only by what the bot can read", async () => {
    expect((await run({ kbScope: "USER", grants: [] }, "kb-read-file", { fileId: "f2" })).isError).toBeUndefined();
    expect((await run({ kbScope: "USER", grants: [] }, "kb-read-file", { fileId: "f9" })).isError).toBe(true);
  });

  it("a file-level grant covers only that file", async () => {
    const scope: KbScope = { kbScope: "COLLECTIONS", grants: [{ collectionId: "c1", fileId: "f1" }] };
    expect((await run(scope, "kb-read-file", { fileId: "f1" })).isError).toBeUndefined();
    expect((await run({ kbScope: "COLLECTIONS", grants: [{ collectionId: "c2", fileId: "f9" }] }, "kb-read-file", { fileId: "f2" })).isError).toBe(true);
  });

  it("runs nothing on a malformed scope, and never takes one from the arguments", async () => {
    for (const bad of ["{", JSON.stringify({ kbScope: "ALL", grants: [] }), JSON.stringify({ kbScope: "COLLECTIONS", grants: [{ collectionId: 1 }] })]) {
      const r = await withCallEnv({ XYNE_SPACES_AGENT_TOKEN: "agent", XYNE_KB_SCOPE: bad }, () => callKbTool("kb-read-file", { fileId: "f2" }));
      expect(r.isError).toBe(true);
    }
    const r = await run({ kbScope: "COLLECTIONS", grants: [{ collectionId: "c1", fileId: null }] }, "kb-read-file", { fileId: "f2", kbScope: "USER" });
    expect(r.isError).toBe(true);
    expect(spacesFetchBuffer).not.toHaveBeenCalled();
  });

  it("runs nothing without a scope from claw-auth", async () => {
    const r = await run(null, "kb-list-resources", {});
    expect(r.isError).toBe(true);
    expect(spacesFetch).not.toHaveBeenCalled();
  });
});
