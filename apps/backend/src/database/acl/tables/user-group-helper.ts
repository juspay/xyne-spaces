import type { Db } from '@/database/db';

export async function getUserGroupIds(
  prisma: Db,
  userId: string
): Promise<string[]> {
  const mappings = await prisma.userGroupMapping.findMany({
    where: { userId },
    select: { userGroupId: true },
  })

  return mappings.map((m) => m.userGroupId)
}
