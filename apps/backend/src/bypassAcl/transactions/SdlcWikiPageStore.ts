import { transaction } from '../base';
import { placeHubItem } from '@/sdlc/hubFolders';
import { sdlcCanvasParticipants } from '@/sdlc/sdlcCanvasAccess';
import { newConnectId, createConnectGroupForEntity, resolveCanvasConnectId, ConnectEntityType } from '@/database/connectGroup';
import { PageAction, SdlcWikiPageStore, WikiScope, versionName } from '@/sdlc/wiki/SdlcWikiPageStore';
import { Prisma, type Canvas } from '@prisma/client';
import type { WrittenCanvas } from '@/utils/canvasContentWriter';
import { isEncryptedBlob } from '@xyne/shared/crypto/canvasBlob';
import { CanvasVisibility, SDLC_HUB_ITEM_RELATION } from '@xyne/shared';
import { randomUUID, createHash } from 'crypto';
import { advisoryXactLock } from '@/bypassAcl/lockServices';
import type { DbTx } from '@/database/db';
import { writeCanvasRowContent, type CanvasContentWrite } from '@/bypassAcl/ysweetServices';


export function ensureFolderPathTx(self: SdlcWikiPageStore, parent: string, name: string, scope: WikiScope, actor: { workspaceId: string; userId: string; }) {
  return transaction(['SdlcEntityLink', 'SdlcFolder'], 'ensureFolderPath: advisory-locked find-or-create of a wiki folder so parallel page writes into a new path create it once; tx is not ACL-wrapped', self.prisma, async (tx) => {
    // Parallel page writes into a new path would each create the folder.
    await advisoryXactLock(tx, ['SdlcEntityLink'],
      'sdlc wiki: serialize get-or-create of a folder node so parallel page writes do not duplicate it',
      `sdlc-wiki-folder:${parent}/${name}`);
    const children = await tx.sdlcEntityLink.findMany({
      where: {
        channelId: scope.channelId,
        sourceType: 'FOLDER',
        sourceId: parent,
        targetType: 'FOLDER',
        relationType: SDLC_HUB_ITEM_RELATION,
      },
      select: { targetId: true },
    });
    const existing = children.length
      ? await tx.sdlcFolder.findFirst({
          where: { id: { in: children.map((child) => child.targetId) }, name },
          select: { id: true },
        })
      : null;
    if (existing) return existing.id;
    const folderId = randomUUID();
    await tx.sdlcFolder.create({
      data: { id: folderId, workspaceId: scope.workspaceId, name, createdBy: scope.actorUserId },
    });
    await placeHubItem(tx, actor, {
      channelId: scope.channelId,
      scopeFolderId: scope.folderId,
      parentId: parent,
      targetType: 'FOLDER',
      targetId: folderId,
    });
    return folderId;
  });
}
export function createTx(self: SdlcWikiPageStore, scope: WikiScope, page: { title: string; action: "create"; markdown: string; folderPath?: string | undefined; }, typeFolderId: string, commitSha: string | undefined, actor: { workspaceId: string; userId: string; }, parentId: string) {
  return transaction(['Canvas', 'SdlcArtifact', 'ConnectGroup'], 'create wiki page: canvas, SDLC artifact and hub placement must commit together; tx is not ACL-wrapped', self.prisma, async (tx) => {
    // Slack Connect: a canvas is a shareable entity → its own connectId + a private connect_group row.
    const connectId = newConnectId();
    const canvas = await tx.canvas.create({
      data: {
        workspaceId: scope.workspaceId,
        title: page.title,
        content: [],
        channelId: scope.channelId,
        folderId: typeFolderId,
        projectId: scope.projectId,
        createdBy: scope.actorUserId,
        lastEditedBy: scope.actorUserId,
        lastEditedAt: new Date(),
        viewAccessId: randomUUID(),
        visibility: CanvasVisibility.PRIVATE,
        isCollaborative: true,
        connectId,
        metadata: {} as Prisma.InputJsonValue,
        participants: {
          create: sdlcCanvasParticipants(scope.workspaceId, scope.channelId, scope.actorUserId, connectId),
        },
      },
      select: { id: true },
    });
    await createConnectGroupForEntity(tx, {
      entityType: ConnectEntityType.CANVAS,
      entityId: canvas.id,
      hostWorkspaceId: scope.workspaceId,
      connectId,
    });
    await tx.sdlcArtifact.create({
      data: {
        workspaceId: scope.workspaceId,
        artifactId: canvas.id,
        artifactType: 'WIKI',
        artifactStatus: 'ACTIVE',
        ...(commitSha ? { generationCommit: commitSha } : {}),
        createdBy: scope.actorUserId,
      },
    });
    await placeHubItem(tx, actor, {
      channelId: scope.channelId,
      scopeFolderId: scope.folderId,
      parentId,
      targetType: 'CANVAS',
      targetId: canvas.id,
    });
    return { artifact: canvas.id, canvasId: canvas.id };
  });
}

/** The first version of a new page, once its content is written (the row had to exist first). */
export function recordVersionTx(self: SdlcWikiPageStore, scope: WikiScope, canvasId: string, markdown: string, written: WrittenCanvas, commitSha: string | undefined) {
  return transaction(['CanvasVersion'], 'create wiki page: its first version, after the content write', self.prisma, (tx) =>
    recordVersion(tx, scope, canvasId, markdown, written.content, 'created', commitSha));
}

export function editTx(self: SdlcWikiPageStore, existing: Pick<Canvas, 'id'>, page: PageAction<"update" | "replace_section" | "insert_section" | "remove_section">, content: CanvasContentWrite, baseRev: number, scope: WikiScope, markdown: string, commitSha: string | undefined) {
  return transaction(['Canvas', 'SdlcArtifact'], 'edit wiki page: canvas update, version record and artifact commit sha must commit together; tx is not ACL-wrapped', self.prisma, async (tx) => {
    await writeCanvasRowContent(existing.id, content, baseRev, tx);
    await tx.canvas.update({
      where: { id: existing.id },
      data: {
        ...(page.action === 'update' && page.title ? { title: page.title } : {}),
        lastEditedBy: scope.actorUserId,
        lastEditedAt: new Date(),
      },
    });
    await recordVersion(tx, scope, existing.id, markdown, content, page.action, commitSha);
    if (commitSha) {
      await tx.sdlcArtifact.update({
        where: { artifactId: existing.id },
        data: { generationCommit: commitSha },
      });
    }
    return existing.id as string;
  });
}
export function moveTx(self: SdlcWikiPageStore, scope: WikiScope, existing: any, parentId: string, page: { canvasId: string; action: "move"; folderPath: string; title?: string | undefined; }) {
  return transaction(['Canvas', 'SdlcEntityLink'], 'move wiki page: removing the old hub placement and adding the new one must commit together; tx is not ACL-wrapped', self.prisma, async (tx) => {
    await tx.sdlcEntityLink.deleteMany({
      where: {
        channelId: scope.channelId,
        relationType: SDLC_HUB_ITEM_RELATION,
        targetType: 'CANVAS',
        targetId: existing.id,
      },
    });
    await placeHubItem(
      tx,
      { workspaceId: scope.workspaceId, userId: scope.actorUserId },
      {
        channelId: scope.channelId,
        scopeFolderId: scope.folderId,
        parentId,
        targetType: 'CANVAS',
        targetId: existing.id,
      }
    );
    if (page.title) {
      await tx.canvas.update({ where: { id: existing.id }, data: { title: page.title } });
    }
  });
}

/** A keyed canvas's version is a copy of its content blob. */
export async function recordVersion(tx: DbTx, scope: WikiScope, canvasId: string, markdown: string, content: CanvasContentWrite, action: string, commitSha: string | undefined): Promise<void> {
    const blob = isEncryptedBlob(content) ? content : null;
    // a blob the backend wrote has no `contentHash` (Enc hashes no backend plaintext): a fresh id never dedupes.
    const contentHash = blob ? (blob.contentHash ?? randomUUID()) : createHash('sha256')
      .update(`${markdown}\0${commitSha ?? ''}`)
      .digest('hex');
    // Slack Connect: inherit the parent canvas's connectId (null until backfilled).
    const connectId = await resolveCanvasConnectId(tx, canvasId);
    await tx.canvasVersion.upsert({
      where: { canvasId_contentHash: { canvasId, contentHash } },
      create: {
        workspaceId: scope.workspaceId,
        canvasId,
        name: versionName(action, commitSha),
        content: content as unknown as Prisma.InputJsonValue,
        contentHash,
        createdBy: scope.actorUserId,
        ...(connectId ? { canvasConnectId: connectId } : {}),
      },
      update: { name: versionName(action, commitSha) },
    });
  }
