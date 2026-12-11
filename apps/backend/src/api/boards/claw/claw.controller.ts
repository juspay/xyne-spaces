import { api } from '@xyne/spec';
import { clawReader } from '@/api/clawReader';
import { controller } from '@/framework/api';

// ─── Boards for Claw (/boards/claw) ────────────────────────────────────────────
// Read through the caller's ACL (clawReader). Nothing sealed is read, so the answer is not encrypted.

/** GET /boards/claw: the caller's boards, with their project's name (read with the project ACL). */
export const clawListBoards = controller(api.boards.claw.list, async ({ query, user }) => {
  const reader = clawReader(user);
  const boards = await reader.db.board.findMany({
    where: await reader.scope('board', {
      ...(query.search ? { name: { contains: query.search, mode: 'insensitive' as const } } : {}),
      ...(query.projectId ? { projectId: query.projectId } : {}),
    }),
    orderBy: [{ updatedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
    take: query.limit,
    skip: query.offset,
    select: { id: true, name: true, description: true, projectId: true, createdAt: true, updatedAt: true },
  });
  const projectIds = [...new Set(boards.map((board) => board.projectId))];
  const projects = projectIds.length
    ? await reader.db.project.findMany({ where: await reader.scope('project', { id: { in: projectIds } }), select: { id: true, name: true } })
    : [];
  const projectName = new Map(projects.map((project) => [project.id, project.name]));
  return { boards: boards.map((board) => ({ ...board, projectName: projectName.get(board.projectId) ?? null })) };
});
