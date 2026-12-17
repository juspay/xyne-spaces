import { prisma } from "../db.js";

const ID = "default";

export interface XyneColleaguePrompts {
  voicePrompt: string | null;
  routerPrompt: string | null;
}

export const xyneColleagueConfigRepository = {
  get: () => prisma.xyneColleagueConfig.findUnique({ where: { id: ID } }),

  save: (prompts: XyneColleaguePrompts, updatedByUserId: string | null) =>
    prisma.xyneColleagueConfig.upsert({
      where: { id: ID },
      create: { id: ID, ...prompts, updatedByUserId },
      update: { ...prompts, updatedByUserId },
    }),
};
