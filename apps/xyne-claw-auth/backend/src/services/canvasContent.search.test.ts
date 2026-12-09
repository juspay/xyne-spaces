import { describe, expect, it } from "vitest";
import { openCanvasContentKeys } from "@xyne/shared/crypto/canvasKeys";
import { CANVAS_CHUNK_PREFIX } from "@xyne/shared/crypto/canvasBlob";
import { openCanvasChunks } from "./canvasContent.js";

// The chunk case of encryption-rust tests/fixtures/canvas_vectors.json (the gateway seals chunks_enc this way).
const KEY = Buffer.from("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", "hex").toString("base64");
const CANVAS = "canvas-fixture-1";
const CHUNK = CANVAS_CHUNK_PREFIX + "YGFiY2RlZmdoaWpryfvJOtok7g4MNgm06A3LSXUd4PmkEFq8g9LlDQ6RnyjU8EArT6BHDDT9sF3jHNgQD8H6";
const TEXT = "# Roadmap 🚀\n\nShip the search fix";

const keysFor = (id: string) => openCanvasContentKeys(JSON.stringify({ canvasId: id, key: KEY }), id);

describe("openCanvasChunks", () => {
  it("opens keyed canvas chunks with one key per canvas and drops what does not open", async () => {
    const res = {
      root: {
        children: [
          { fields: { docId: CANVAS, subApp: "CANVAS", chunks: [CHUNK, CHUNK + "x"], claw_chunks: [CHUNK] } },
          { id: "group:x", children: [{ fields: { docId: CANVAS, chunks_summary: [CHUNK] } }] },
          { fields: { docId: "kb-1", chunks: ["plain kb text"] } },
          { fields: { docId: "canvas-other", chunks: [CHUNK] } },
        ],
      },
    };
    const asked: string[] = [];
    await openCanvasChunks(res, "ws-1", async (ws, id) => {
      asked.push(`${ws}/${id}`);
      return id === "canvas-other" ? null : keysFor(id);
    });
    const [canvas, group, kb, other] = res.root.children as Array<{ fields?: Record<string, unknown>; children?: Array<{ fields: Record<string, unknown> }> }>;
    expect(canvas!.fields).toMatchObject({ chunks: [TEXT], claw_chunks: [TEXT] });
    expect(group!.children![0]!.fields["chunks_summary"]).toEqual([TEXT]);
    expect(kb!.fields!["chunks"]).toEqual(["plain kb text"]);
    expect(other!.fields!["chunks"]).toEqual([]);
    expect(asked.sort()).toEqual(["ws-1/canvas-fixture-1", "ws-1/canvas-other"]);
  });

  it("drops canvas chunks when no workspace is known or the key fetch fails", async () => {
    const res = { root: { children: [{ fields: { docId: CANVAS, chunks: [CHUNK] } }] } };
    await openCanvasChunks(res, undefined, async () => { throw new Error("not called"); });
    expect(res.root.children[0]!.fields.chunks).toEqual([]);

    const res2 = { root: { children: [{ fields: { docId: CANVAS, chunks: [CHUNK] } }] } };
    await openCanvasChunks(res2, "ws-1", async () => { throw new Error("502"); });
    expect(res2.root.children[0]!.fields.chunks).toEqual([]);
  });
});
