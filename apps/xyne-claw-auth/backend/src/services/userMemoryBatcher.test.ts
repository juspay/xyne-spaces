import { describe, expect, test } from "vitest";
import type { UserMemoryRecord } from "xyne-claw-shared";
import { BATCH_TOKEN_BUDGET, packRecordsIntoBatches } from "./userMemoryBatcher.js";

function records(count: number, chars = 1): UserMemoryRecord[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `message-${i}`,
    type: "message" as const,
    ts: "2026-08-14T00:00:00.000Z",
    text: "x".repeat(chars),
  }));
}

describe("packRecordsIntoBatches", () => {
  test("packs up to 200 short records into one curator call", () => {
    const batches = packRecordsIntoBatches(records(200));
    expect(batches.map((batch) => batch.length)).toEqual([200]);
  });

  test("starts a new batch after the 200-record backstop", () => {
    const batches = packRecordsIntoBatches(records(201));
    expect(batches.map((batch) => batch.length)).toEqual([200, 1]);
  });

  test("the 80k-token text budget wins before the record backstop", () => {
    const batches = packRecordsIntoBatches(records(200, 2_000));
    const maxChars = BATCH_TOKEN_BUDGET * 4;
    expect(batches.length).toBe(2);
    expect(batches.flat()).toHaveLength(200);
    for (const batch of batches) {
      expect(batch.reduce((sum, record) => sum + record.text.length, 0)).toBeLessThanOrEqual(maxChars);
    }
  });

  test("the pieces of a long record keep which lines are the user's", () => {
    const maxChars = BATCH_TOKEN_BUDGET * 4;
    const lines = ["o1", "u1", "o".repeat(maxChars - 10), "u2", "u".repeat(maxChars + 5), "o2"];
    const [record] = records(1);
    const pieces = packRecordsIntoBatches([{ ...record!, text: lines.join("\n"), ownLines: [1, 3, 4] }]).flat();

    expect(pieces.map((p) => p.id)).toEqual(["message-0#p1", "message-0#p2", "message-0#p3"]);
    const seen = pieces.flatMap((p) => p.text.split("\n").map((l, i) => [l.slice(0, 2), p.ownLines!.includes(i)]));
    expect(seen.filter(([l]) => l !== "(p")).toEqual([
      ["o1", false], ["u1", true], ["oo", false], ["u2", true], ["uu", true], ["uu", true], ["o2", false],
    ]);
  });
});
