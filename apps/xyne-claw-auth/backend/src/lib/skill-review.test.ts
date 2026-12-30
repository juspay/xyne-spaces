import { expect, it } from "vitest";
import { isReviewedAgent, isReviewedVersion } from "./skill-review.js";

it("holds only for the same save of the skill and of its files", () => {
  const skill = { updatedAt: new Date(1000) };
  const reviewed = { updatedAt: skill.updatedAt.toISOString(), fileIds: ["f1", "f2"] };
  expect(isReviewedVersion(reviewed, skill, ["f2", "f1"])).toBe(true);
  expect(isReviewedVersion(reviewed, { updatedAt: new Date(1001) }, ["f1", "f2"])).toBe(false);
  for (const now of [["f1"], ["f1", "f3"], []]) expect(isReviewedVersion(reviewed, skill, now)).toBe(false);
  expect(isReviewedVersion({ ...reviewed, updatedAt: "not a date" }, skill, ["f1", "f2"])).toBe(false);
});

it("holds only for the same save of the agent and of what is attached to it", () => {
  const agent = { updatedAt: new Date(1000) };
  const reviewed = { updatedAt: agent.updatedAt.toISOString(), partIds: ["tool", "connection"] };
  expect(isReviewedAgent(reviewed, agent, ["connection", "tool"])).toBe(true);
  expect(isReviewedAgent(reviewed, { updatedAt: new Date(1001) }, ["tool", "connection"])).toBe(false);
  expect(isReviewedAgent(reviewed, agent, ["tool", "connection", "another"])).toBe(false);
});
