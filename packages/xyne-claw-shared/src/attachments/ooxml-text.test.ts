import { describe, expect, it } from "vitest";
import { decodeXmlEntities, elements, textOfTag } from "./ooxml-text.js";

describe("textOfTag", () => {
  it("joins the text of the tag and of no longer name", () => {
    expect(textOfTag(`<a:tbl><a:tc><a:t>one</a:t></a:tc></a:tbl><a:t xml:space="preserve"> two</a:t><a:t\n>3</a:t>`, "a:t")).toBe("one two3");
  });
  it("takes nothing from a self-closing tag", () => {
    expect(textOfTag(`<t/><b>x</b><t xml:space="preserve"/><b>y</b><t>z</t>`, "t")).toBe("z");
  });
  it("ends at a tag that is never closed", () => {
    expect(textOfTag("<t>a</t><t>b", "t")).toBe("a");
    expect(textOfTag("<t>a</t><t b", "t")).toBe("a");
  });
  it.each(["<t", "<t ", "<t>", "<t/", "<tx>", "</t>"])("reads 1 MB of %s in one pass", (piece) => {
    const start = performance.now();
    textOfTag(piece.repeat(2 ** 20 / piece.length), "t");
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

it("gives attributes and content", () => {
  expect([...elements(`<c r="A1"/><c r="B1" t="s"><v>0</v></c><cols/>`, "c")]).toEqual([
    { attrs: ` r="A1"`, inner: "" },
    { attrs: ` r="B1" t="s"`, inner: "<v>0</v>" },
  ]);
});

it("decodes entities once, and leaves invalid ones as they are", () => {
  expect(decodeXmlEntities("&lt;a&gt; &amp;lt; &quot;&apos; &#8364;&#x20AC;")).toBe(`<a> &lt; "' €€`);
  expect(decodeXmlEntities("&#1114112; &#x110000; &#99999999999999999999; &#abc; &#65abc; &nbsp;")).toBe("&#1114112; &#x110000; &#99999999999999999999; &#abc; &#65abc; &nbsp;");
});
