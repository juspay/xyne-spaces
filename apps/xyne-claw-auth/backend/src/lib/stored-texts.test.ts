/** Each column that holds a stored text is on the list the browsers open replies by. */
import { expect, it } from "vitest";
import { textPlaces, type StoredTexts } from "xyne-claw-shared/stored-texts";
import { COLUMNS } from "./data-plane.js";

const marker = `⟦text:t_${"a".repeat(24)}⟧`;
type Kind = keyof typeof COLUMNS;
/** The reply a kind's text comes in; `as` where its field isn't named after the column. */
const REPLY: Record<Kind, { of: StoredTexts; as?: (text: string) => unknown }> = {
  "subagent-prompt": { of: "subagent" },
  "subagent-samples": { of: "subagent" },
  "subagent-eval": { of: "subagent" },
  "skill-body": { of: "skill" },
  "skill-file": { of: "skillFile" },
  "user-instructions": { of: "instructions" },
  "project-instructions": { of: "instructions" },
  "memory-file": { of: "memoryFiles" },
  "request-note": { of: "agentRequest" },
  "schedule-task": { of: "job" },
  "schedule-context": { of: "job" },
  "schedule-label": { of: "job" },
  "rating-comment": { of: "run" },
  "design-system": { of: "designSystem" },
  "design-tokens": { of: "designSystem" },
  "connector-note": { of: "connector", as: (publishReviewNote) => ({ connectorMeta: { publishReviewNote } }) },
  "delegation-reason": { of: "delegation" },
};

it.each(Object.keys(COLUMNS) as Kind[])("%s opens in a browser", (kind) => {
  const { of, as } = REPLY[kind];
  const row = as ? as(marker) : { [COLUMNS[kind].column]: marker };
  expect(textPlaces([row], of).map((p) => p.marker)).toEqual([marker]);
});
