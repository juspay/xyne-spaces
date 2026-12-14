import { describe, expect, it, vi } from "vitest";
import { shapeCallResult, ToolResultError, withExtraCitations } from "./shape.js";

const opts = { tool: "export", serverType: "q-analytics-mcp", forwardFiles: false };
const png = { type: "image", data: "iVBORw0=", mimeType: "image/png" };

describe("shapeCallResult", () => {
  it("joins text and lifts citations, debug and allowed facts out of _meta", () => {
    const facts = { id: "PLAT-9", title: "sealed", count: 2, url: "x".repeat(513) };
    const shaped = shapeCallResult(
      { content: [{ type: "text", text: "a" }, { type: "text", text: "b" }], _meta: { citations: [{ id: 1 }], debug: { yql: "q" }, facts } },
      opts,
    );
    expect(shaped).toEqual({ content: "a\nb", citations: [{ id: 1 }], debug: { yql: "q" }, facts: { id: "PLAT-9" } });
  });

  it("forwards binary content as attachments only when asked", () => {
    const on = shapeCallResult({ content: [png] }, { ...opts, forwardFiles: true });
    expect(on.attachments).toEqual([{ fileName: "export-1.png", mimeType: "image/png", data: "iVBORw0=" }]);
    expect(on.content).toBe("Generated and forwarded 1 file(s) to the user: export-1.png.");

    const dropped = vi.fn();
    const off = shapeCallResult({ content: [{ type: "text", text: "done" }, png] }, opts, dropped);
    expect(off.attachments).toBeUndefined();
    expect(off.content).toMatch(/^done\n\n\[NOTE: this tool returned 1 binary file\(s\) \(export-1\.png\).*q-analytics-mcp/);
    expect(dropped).toHaveBeenCalledWith(["export-1.png"]);
  });

  it("throws on isError with the upstream status", () => {
    let err: unknown;
    try {
      shapeCallResult({ content: [{ type: "text", text: "Bad credentials" }], isError: true, _meta: { httpStatus: 401 } }, opts);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ToolResultError);
    expect(err).toMatchObject({ message: "Bad credentials", httpStatus: 401 });
  });

  it("unwraps a file-content envelope and passes other JSON through", () => {
    const envelope = JSON.stringify({ file_path: "src/a.ts", branch: "main", content: "line1\nline2" });
    expect(shapeCallResult({ content: [{ type: "text", text: envelope }] }, opts).content).toBe("File: src/a.ts (branch: main)\n\nline1\nline2");
    const other = JSON.stringify({ content: "ticket created" });
    expect(shapeCallResult({ content: [{ type: "text", text: other }] }, opts).content).toBe(other);
  });

  it("stringifies a result without a content array", () => {
    expect(shapeCallResult({ toolResult: 3 }, opts).content).toBe('{"toolResult":3}');
  });
});

describe("withExtraCitations", () => {
  it("adds citations and the prefix on the first line only", () => {
    const shaped = withExtraCitations({ content: "x\ny", citations: [{ a: 1 }] }, [{ b: 2 }], "[clf-__TOOL_CALL_ID__#1]");
    expect(shaped).toEqual({ content: "[clf-__TOOL_CALL_ID__#1] x\ny", citations: [{ a: 1 }, { b: 2 }] });
    expect(withExtraCitations({ content: "x" }, [], "[p]")).toEqual({ content: "x" });
  });
});
