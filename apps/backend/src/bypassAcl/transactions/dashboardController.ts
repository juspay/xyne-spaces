import { transaction } from '../base';
import { notFound, forbidden } from '@/controllers/dashboardController';
import { db } from '@/database/client';
import { resolveDashboardAccess } from '@/services/dynamicDashboard/componentWrites';
import { DashboardRole } from '@xyne/shared';
export function removeParticipantTx(dashboardId: string, ctx: { userId: string; workspaceId: string; }, targetUserId: string) {
  return transaction(['DashboardParticipant', 'DynamicDashboard'], 'removeParticipant: dashboard access check plus participant delete must commit atomically; tx is not ACL-wrapped', db, async (tx) => {
    const dashboard = await tx.dynamicDashboard.findUnique({ where: { id: dashboardId } });
    if (!dashboard || dashboard.workspaceId !== ctx.workspaceId) {
      throw notFound("Dashboard doesn't exist");
    }
    const { isOwner, isEditor } = await resolveDashboardAccess(tx, dashboard, ctx.userId);
    if (!isOwner && !isEditor) {
      throw forbidden('Only dashboard owners or editors can remove participants');
    }
    const target = await tx.dashboardParticipant.findUnique({
      where: { dashboardId_userId: { dashboardId, userId: targetUserId } },
    });
    if (!target) throw notFound('User is not a participant');
    if (targetUserId === ctx.userId && dashboard.createdBy === ctx.userId) {
      throw forbidden('Dashboard creator cannot be removed');
    }
    if (isEditor && target.role === DashboardRole.OWNER) {
      throw forbidden('Editors cannot remove owners');
    }
    await tx.dashboardParticipant.delete({ where: { id: target.id } });
  });
}
