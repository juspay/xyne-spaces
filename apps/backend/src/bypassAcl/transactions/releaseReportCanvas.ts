import { transaction } from '../base';
import type { ReleaseReport } from '@xyne/shared';
import type { Canvas } from '@prisma/client';
import { writeCanvasRowContent, type CanvasContentWrite } from '@/bypassAcl/ysweetServices';
import { Prisma } from '@prisma/client';
import { db } from '@/database/client';
import { newConnectId, createConnectGroupForEntity, resolveCanvasConnectId, ConnectEntityType } from '@/database/connectGroup';
import { CanvasVisibility, CanvasRole } from '@xyne/shared';
import { v4 as uuidv4 } from 'uuid';
import type { DbUser } from '@/database/db';

export function createOrUpdateTx(existingCanvas: Pick<Canvas, 'id'> | null, title: string, report: ReleaseReport, owner: DbUser, now: Date, metadata: Prisma.InputJsonObject, canvasId: any, content: CanvasContentWrite, baseRev: number) {
  return transaction(['Canvas', 'CanvasParticipant', 'ConnectGroup'], 'createOrUpdate: report canvas and owner participant row must commit atomically; tx is not ACL-wrapped', db, async (tx) => {
    if (existingCanvas) {
      await writeCanvasRowContent(existingCanvas.id, content, baseRev, tx);
      await tx.canvas.update({
        where: { id: existingCanvas.id },
        data: {
          title,
          channelId: report.release.channelId,
          projectId: report.release.projectId,
          createdBy: owner.id,
          lastEditedBy: owner.id,
          lastEditedAt: now,
          visibility: CanvasVisibility.PUBLIC,
          isCollaborative: true,
          metadata,
        },
      });
      const existingConnectId = await resolveCanvasConnectId(tx, existingCanvas.id);
      await tx.canvasParticipant.upsert({
        where: {
          canvasId_userId: {
            canvasId: existingCanvas.id,
            userId: owner.id,
          },
        },
        create: {
          id: uuidv4(),
          canvasId: existingCanvas.id,
          userId: owner.id,
          workspaceId: report.release.workspaceId,
          role: CanvasRole.VIEWER,
          joinedAt: now,
          updatedAt: now,
          ...(existingConnectId ? { canvasConnectId: existingConnectId } : {}),
        },
        update: {
          role: CanvasRole.VIEWER,
          updatedAt: now,
        },
      });

      return {
        canvasId: existingCanvas.id,
        action: 'updated' as const,
      };
    }

    // Slack Connect: a canvas is a shareable entity → its own connectId + a private connect_group row.
    const connectId = newConnectId();
    await tx.canvas.create({
      data: {
        id: canvasId,
        title,
        content: content as Prisma.InputJsonValue,
        channelId: report.release.channelId,
        projectId: report.release.projectId,
        workspaceId: report.release.workspaceId,
        createdBy: owner.id,
        visibility: CanvasVisibility.PUBLIC,
        isTemplate: false,
        isCollaborative: true,
        lastEditedBy: owner.id,
        lastEditedAt: now,
        connectId,
        metadata,
      },
    });
    await createConnectGroupForEntity(tx, {
      entityType: ConnectEntityType.CANVAS,
      entityId: canvasId,
      hostWorkspaceId: report.release.workspaceId,
      connectId,
    });
    await tx.canvasParticipant.create({
      data: {
        id: uuidv4(),
        canvasId,
        userId: owner.id,
        workspaceId: report.release.workspaceId,
        role: CanvasRole.VIEWER,
        joinedAt: now,
        updatedAt: now,
        canvasConnectId: connectId,
      },
    });

    return { canvasId, action: 'created' as const };
  });
}
