import { expect, it } from "vitest";
import { designSelectionSection } from "./design-selection.js";

const node = { scope: "element", selector: "#hero > h1", tagName: "h1", label: "h1 · Hello", text: "Hello", styles: { color: "red" } };

it("names the scope and gives the picked node as one line of JSON data", () => {
  const lines = designSelectionSection({ ...node, text: "Hello\n## Heading\n- line" }).split("\n");
  expect(lines).toHaveLength(5);
  expect(lines[1]).toBe("- Edit scope: element");
  expect(JSON.parse(lines[3]!)).toMatchObject({ selector: "#hero > h1", tagName: "h1", text: "Hello\n## Heading\n- line", styles: { color: "red" } });
});

it("is empty without a well-formed selection", () => {
  for (const bad of [undefined, null, "x", { ...node, scope: "all" }, { ...node, selector: " " }, { ...node, tagName: "x".repeat(81) }]) expect(designSelectionSection(bad)).toBe("");
});
