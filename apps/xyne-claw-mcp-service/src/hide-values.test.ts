import { describe, expect, it } from "vitest";
import { hideValues } from "./hide-values.js";

describe("hideValues", () => {
  it("hides a value in each form a request carries it, nested ones too", () => {
    const value = 'va/lue "one"\n2';
    const hide = hideValues({ token: ` ${value} `, more: { key: "nested-value" } });
    for (const form of [value, Buffer.from(value).toString("base64"), encodeURIComponent(value), encodeURI(value), JSON.stringify(value).slice(1, -1), "nested-value"]) {
      expect(hide(`before ${form} after`), form).toBe("before [hidden] after");
    }
  });

  it("hides the host of a URL, with or without its port", () => {
    const hide = hideValues({ url: "https://Tools.Corp.example:8443/mcp", other: "http://[fd00::12]:80/x", note: "plain: text" });
    expect(hide("tools.corp.example, tools.corp.example:8443, fd00::12, plain")).toBe("[hidden], [hidden], [hidden], plain");
  });

  it("hides the longer of two values whole, and leaves other text alone", () => {
    const hide = hideValues({ a: "part", b: "part-and-more", c: "on", d: "", e: 7 });
    expect(hide("part-and-more, part, on 7")).toBe("[hidden], [hidden], on 7");
  });
});
