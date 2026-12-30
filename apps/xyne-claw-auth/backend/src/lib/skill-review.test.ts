import { expect, it } from "vitest";
import { isReviewedVersion } from "./skill-review.js";

it("holds only for the same save of the skill and of its files", () => {
  const skill = { updatedAt: new Date(1000) };
  const reviewed = { updatedAt: skill.updatedAt.toISOString(), fileIds: ["f1", "f2"] };
  expect(isReviewedVersion(reviewed, skill, ["f2", "f1"])).toBe(true);
  expect(isReviewedVersion(reviewed, { updatedAt: new Date(1001) }, ["f1", "f2"])).toBe(false);
  for (const now of [["f1"], ["f1", "f3"], []]) expect(isReviewedVersion(reviewed, skill, now)).toBe(false);
  expect(isReviewedVersion({ ...reviewed, updatedAt: "not a date" }, skill, ["f1", "f2"])).toBe(false);
});
