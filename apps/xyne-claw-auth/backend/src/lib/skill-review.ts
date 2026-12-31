import { z } from "zod";

/** The skill version an admin looked at before approving it: its row's `updatedAt` and its files' ids (each save of the files gives them new ones). */
export const SkillReviewed = z.object({ updatedAt: z.string(), fileIds: z.array(z.string()) });

/** The agent an admin looked at: its row's `updatedAt` and the ids of what is attached to it (tools, skills, collections, connections). */
export const AgentReviewed = z.object({ updatedAt: z.string(), partIds: z.array(z.string()) });

const sameSave = (sent: string, saved: Date, sentIds: readonly string[], ids: readonly string[]): boolean => {
  const listed = (list: readonly string[]) => [...list].sort().join();
  return new Date(sent).getTime() === saved.getTime() && listed(sentIds) === listed(ids);
};

/** Whether the skill is still the version `reviewed`. */
export function isReviewedVersion(reviewed: z.infer<typeof SkillReviewed>, skill: { updatedAt: Date }, fileIds: readonly string[]): boolean {
  return sameSave(reviewed.updatedAt, skill.updatedAt, reviewed.fileIds, fileIds);
}

/** Whether the agent is still the one `reviewed`. */
export function isReviewedAgent(reviewed: z.infer<typeof AgentReviewed>, agent: { updatedAt: Date }, partIds: readonly string[]): boolean {
  return sameSave(reviewed.updatedAt, agent.updatedAt, reviewed.partIds, partIds);
}
