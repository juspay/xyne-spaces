import { expect, it } from "vitest";
import { htmlToPlainText } from "./html-to-text.js";

it("words around a style or script element stay apart", () => {
  expect(htmlToPlainText("Total<style>p{}</style>USD<script>x</script>50")).toBe("Total USD 50");
});
