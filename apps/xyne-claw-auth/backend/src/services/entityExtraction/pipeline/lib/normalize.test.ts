import { expect, it } from "vitest";
import { cleanMessageText } from "./normalize.js";

it("drops links, addresses, references and stack frames, and keeps the words", () => {
  const raw = [
    "Refund for <https://a.example/x?y=1> asked by jo.doe+x@mail.example.com",
    "  at Refund.run (app.js:10:2)",
    "  at Refund.run(app.js:10:2)",
    "caused by java.lang.Error(timeout)",
    "in <#C123|payments> by <@U42> :tada:",
  ].join("\n");
  expect(cleanMessageText(raw, 5).text).toBe("Refund for asked by at Refund.run (app.js 2) in by");
});

it("cleans a very long message in time", () => {
  for (const part of ["a.", "\n", "\r", "A", "<http://a", "<#CA", "at a(\n"]) cleanMessageText(`x <#C${part.repeat(200_000 / part.length)} x`, 5);
}, 2_000);
