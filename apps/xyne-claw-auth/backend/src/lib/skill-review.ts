import { z } from "zod";

/** The skill version an admin looked at before approving it: its row's `updatedAt` and its files' ids (each save of the files gives them new ones). */
export const SkillReviewed = z.object({ updatedAt: z.string(), fileIds: z.array(z.string()) });

/** Whether the skill is still the version `reviewed`. */
export function isReviewedVersion(reviewed: z.infer<typeof SkillReviewed>, skill: { updatedAt: Date }, fileIds: readonly string[]): boolean {
  const ids = (list: readonly string[]) => [...list].sort().join();
  return new Date(reviewed.updatedAt).getTime() === skill.updatedAt.getTime() && ids(reviewed.fileIds) === ids(fileIds);
}
