import { describe, expect, it } from "vitest";
import { collectRefMarkers, collectTextMarkers, fillRefMarkers, fillTextMarkers, hasAnyMarker, isRefId, isTextKey, refIdOf, isTextMarker, parseTextMarker, sliceOutsideMarkers, textMarker } from "./text-refs.js";

const A = `t_${"a".repeat(24)}`;
const B = `t_${"0123456789ab".repeat(2)}`;
const R = `r_${"a".repeat(24)}`;
const S = `r_${"0123456789ab".repeat(2)}`;

describe("text markers", () => {
  it.each<[unknown, boolean]>([
    [`⟦text:${A}⟧`, true],
    [`⟦text:${A}@1⟧`, true],
    [`⟦text:${A}@999999999⟧`, true],
    ["", false],
    [null, false],
    [`⟦text:${A}@0⟧`, false],
    [`⟦text:${A}@01⟧`, false],
    [`⟦text:${A}@1000000000⟧`, false],
    [` ⟦text:${A}⟧`, false],
    [`⟦text:${A}⟧⟦text:${B}⟧`, false],
    [`plain ⟦text:${A}⟧`, false],
    [`⟦text:t_${"A".repeat(24)}⟧`, false],
    [`⟦ref:r_${"a".repeat(24)}⟧`, false],
    [`⟦text:r_${"a".repeat(24)}⟧`, false],
  ])("isTextMarker(%j) is %s", (v, ok) => {
    expect(isTextMarker(v)).toBe(ok);
  });

  it("builds and parses markers, refusing bad ids and versions", () => {
    expect(textMarker(A)).toBe(`⟦text:${A}⟧`);
    expect(textMarker(A, 4)).toBe(`⟦text:${A}@4⟧`);
    expect(parseTextMarker(textMarker(A, 4))).toEqual({ id: A, version: 4 });
    expect(parseTextMarker(textMarker(A))).toEqual({ id: A });
    expect(parseTextMarker("x")).toBeUndefined();
    for (const [id, v] of [["t_x", undefined], [A, 0], [A, 1.5], [A, 1e9]] as const) expect(() => textMarker(id, v)).toThrow();
  });

  it("collects distinct keys from nested values and fills only known ones", () => {
    const value = { prompt: `⟦text:${A}⟧`, skills: [{ content: `x ⟦text:${B}@2⟧ y ⟦text:${A}⟧` }], ref: `⟦ref:r_${"a".repeat(24)}⟧`, n: 3 };
    expect(collectTextMarkers(value)).toEqual([A, `${B}@2`]);
    const filled = fillTextMarkers(value, new Map([[A, "the $& prompt"]]));
    expect(filled).toEqual({ ...value, prompt: "the $& prompt", skills: [{ content: `x ⟦text:${B}@2⟧ y the $& prompt` }] });
    expect(value.prompt).toBe(`⟦text:${A}⟧`);
  });
});

describe("reference markers", () => {
  it("tells ids, keys and whole markers apart", () => {
    expect([isRefId(R), isRefId(A), isRefId(`${R}0`), isRefId(1)]).toEqual([true, false, false, false]);
    expect([refIdOf(`⟦ref:${R}⟧`), refIdOf(` ⟦ref:${R}⟧`), refIdOf(`⟦text:${A}⟧`)]).toEqual([R, undefined, undefined]);
    expect([isTextKey(A), isTextKey(`${A}@3`), isTextKey(`${A}@0`), isTextKey(R)]).toEqual([true, true, false, false]);
  });

  it("collects distinct ids from nested values and fills only known ones", () => {
    const value = { result: `⟦ref:${R}⟧`, parts: [{ text: `a ⟦ref:${S}⟧ b ⟦ref:${R}⟧` }], prompt: `⟦text:${A}⟧` };
    expect(collectRefMarkers(value)).toEqual([R, S]);
    expect(fillRefMarkers(value, new Map([[R, "$& answer"]]))).toEqual({ ...value, result: "$& answer", parts: [{ text: `a ⟦ref:${S}⟧ b $& answer` }] });
  });

  it("finds the start of either kind anywhere inside a value", () => {
    expect(hasAnyMarker({ a: [1, `x ⟦ref:${R}⟧`] })).toBe(true);
    expect(hasAnyMarker([`⟦text:${A}⟧`])).toBe(true);
    expect(hasAnyMarker({ a: "plain", n: 2 })).toBe(false);
  });

  it("slices without splitting a marker of either kind", () => {
    const ref = `⟦ref:${R}⟧`;
    const text = `ab${ref}cd⟦text:${A}@2⟧ef`;
    expect(sliceOutsideMarkers(text, 0, 10)).toBe("ab");
    expect(sliceOutsideMarkers(text, 3)).toBe(text.slice(2 + ref.length));
    expect(sliceOutsideMarkers(text, 0, text.length - 4)).toBe(`ab${ref}cd`);
    expect(sliceOutsideMarkers(text, -4)).toBe("ef");
    expect(sliceOutsideMarkers(text, 0)).toBe(text);
  });
});
