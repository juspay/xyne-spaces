import { describe, expect, it } from "vitest";
import { textPlaces, type StoredTexts } from "./stored-texts.js";

const marker = (c: string) => `⟦text:t_${c.repeat(24)}⟧`;
const T = marker("a");
const OTHER = marker("b");
/** `value`'s markers opened, each as "opened". */
const opened = (value: unknown, kind: StoredTexts) => {
  const out = structuredClone({ value });
  for (const place of textPlaces(out.value, kind)) place.set("opened");
  return out.value;
};
/** A copy of `value` with its own texts in place, and the markers elsewhere as they are. */
const asShown = (value: unknown) => JSON.parse(JSON.stringify(value).replaceAll(T, "opened")) as unknown;

const config = {
  planModePrompt: T,
  designSystem: T,
  verifyResponseCriteria: T,
  outputFormat: { type: "markdown", template: T },
  skillTriggers: [{ id: "one", toolName: OTHER, prompt: T }],
  promptInjections: [{ id: "two", content: T, label: T }],
  model: OTHER,
  proactivity: { description: OTHER },
};
const skill = { slug: "s", name: OTHER, description: OTHER, content: T, files: [{ relativePath: OTHER, content: T }] };
const job = { id: "j", task: T, context: T, label: T, agentSlug: OTHER };

/** What claw-auth sends of each kind: `T` where a stored text belongs, `OTHER` where none does. */
const REPLIES: Record<StoredTexts, unknown> = {
  agent: { name: OTHER, description: OTHER, systemPrompt: T, config, knowledgeBase: [{ label: OTHER }], skills: [{ skillId: OTHER, skill }] },
  promptVersions: { activeVersion: 2, versions: [{ version: 2, systemPrompt: T, note: T, createdByUserId: OTHER }] },
  draftPrompt: { systemPrompt: T },
  agentRequest: [{ agentName: OTHER, reviewNote: T, proposedContent: T, baseContent: T }],
  skill: [skill],
  skillFile: { relativePath: OTHER, content: T },
  skillRequest: { status: OTHER, note: T },
  importedSkills: { imported: [skill], failed: [{ error: OTHER }] },
  subagent: { name: OTHER, description: OTHER, systemPrompt: T, samples: T, evalReport: T, progressLabels: [OTHER] },
  job: [job],
  jobRows: { rows: [job], total: 1 },
  run: [{ agentSlug: OTHER, task: OTHER, ratingComment: T, scheduledJob: job }],
  runDetail: { run: { error: OTHER, ratingComment: T }, source: OTHER },
  ratings: { "message-1": { rating: OTHER, comment: T } },
  sentiment: { agentSlug: OTHER, sentiment: { recentComments: [{ sessionId: OTHER, comment: T }] } },
  connector: [{ name: OTHER, description: OTHER, url: OTHER, connectorMeta: { publishStatus: OTHER, publishReviewNote: T } }],
  delegation: [{ status: OTHER, requestReason: T, caller: { name: OTHER, description: OTHER } }],
  loop: { name: OTHER, description: OTHER, instruction: T, judgeQuestion: T, steps: [{ args: OTHER }] },
  designSystem: [{ name: OTHER, description: OTHER, designMd: T, tokensCss: T }],
  instructions: [{ name: OTHER, instructions: T }],
  memoryFiles: { files: [{ name: OTHER, content: T }], file: { name: OTHER, content: T }, content: T },
};

describe("textPlaces", () => {
  it.each(Object.entries(REPLIES) as Array<[StoredTexts, unknown]>)("opens the texts of a reply holding %s, and no marker elsewhere", (kind, reply) => {
    expect(opened(reply, kind)).toEqual(asShown(reply));
  });

  it("opens the prompt inside a drafted agent's proposal, which stays JSON", () => {
    const proposal = (systemPrompt: string) => ({ proposedContent: JSON.stringify({ name: OTHER, systemPrompt }) });
    const places = textPlaces([proposal(T)], "agentRequest");
    expect(places.map((p) => p.marker)).toEqual([T]);
    const [request] = [proposal(T)];
    textPlaces(request, "agentRequest")[0]!.set('Say "hi".\nThen stop.');
    expect(request).toEqual(proposal('Say "hi".\nThen stop.'));
  });

  it("finds none beside other words, in a json format's template, or in a reply without its fields", () => {
    expect(textPlaces({ systemPrompt: `${T} and more` }, "agent")).toEqual([]);
    expect(textPlaces({ config: { outputFormat: { type: "json", template: T } } }, "agent")).toEqual([]);
    for (const none of [null, undefined, "x", T, [], {}, { config: null, skills: null }, { proposedContent: "plain" }]) {
      expect(textPlaces(none, "agent")).toEqual([]);
      expect(textPlaces(none, "agentRequest")).toEqual([]);
    }
  });
});
