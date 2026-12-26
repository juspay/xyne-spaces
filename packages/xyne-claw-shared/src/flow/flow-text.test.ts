import { expect, it } from "vitest";
import { extractCleanTextFromFlowJson } from "./flow-text.js";

const clean = (content: string): string => {
  const json = JSON.stringify({ components: [{ id: "t", type: "text", props: { content } }] });
  return extractCleanTextFromFlowJson(`<div data-flow-json="${json.replace(/"/g, "&quot;")}">Flow JSON</div>`);
};

it("takes the message marks out of a card's text", () => {
  expect(clean("a <userid:u1> <channelid:c1> <broadcast:HERE> <broadcast:team>")).toBe("a #channel @here @team");
  expect(clean("see <https://x.test|the page>, <https://y.test> and <a <b|c>")).toBe("see the page, https://y.test and c");
  expect(clean("kept: <|x> <x|> 1 < 2 | 3, <|<u|v>")).toBe("kept: <|x> <x|> 1 3, <|<u|v");
});

it("takes time that grows with the text's length", () => {
  const start = performance.now();
  clean(`${"<".repeat(100_000)}>`);
  clean("<x|".repeat(100_000));
  expect(performance.now() - start).toBeLessThan(3000);
}, 60_000);
