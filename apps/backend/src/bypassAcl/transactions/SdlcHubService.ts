import { transaction } from '../base';
import type { SdlcActor } from '@/sdlc/types';
import { AppError } from '@/middleware/errorHandler';
import { sdlcCanvasParticipants } from '@/sdlc/sdlcCanvasAccess';
import { newConnectId, createConnectGroupForEntity, ConnectEntityType } from '@/database/connectGroup';
import { ensureHubKnowledgeFolder, placeHubItem } from '@/sdlc/hubFolders';
import { ensureLink, refileFolderEdges } from '@/sdlc/entityLinkService';
import { SdlcHubService, linkRelatedCanvases } from '@/sdlc/SdlcHubService';
import { type ParsedRepository, sdlcVcs } from '@/sdlc/vcs';
import { CanvasVisibility, isSdlcTreeItemType, SDLC_CONTAINMENT_RELATION, SDLC_TRACK_FLAT_RELATION, SDLC_HUB_KNOWLEDGE_ARTIFACT_TYPE, SDLC_ARTIFACT_REPOSITORY_RELATION, SDLC_TRACK_MEMBERSHIP_RELATION } from '@xyne/shared';
import { Prisma } from '@prisma/client';
import { BlockNoteBlock } from '@/types/blockNoteTypes';
import { randomUUID } from 'crypto';
import type { TransactionClient } from '@/sdlc/SdlcHubService';

export function createRepositoryTx(self: SdlcHubService, input: { projectId: string; url: string; name?: string | undefined; baseBranch?: string | undefined; credentialId?: string | undefined; }, actor: SdlcActor, parsedRepository: ParsedRepository, canonicalUrl: string, name: string) {
  return transaction(['ChannelParticipant', 'Project', 'Repo', 'ResourceAccess', 'User'], 'createRepository: project check, duplicate check and repo create must commit atomically; tx is not ACL-wrapped', self.prisma, async (tx) => {
    const project = await tx.project.findFirst({
      where: { id: input.projectId, workspaceId: actor.workspaceId },
      select: { id: true },
    });
    if (!project) {
      throw new AppError('Project not found', 404);
    }
    await self.requireProjectBoardAccess(tx, actor, project.id);
    const vcsCredentialId = await self.chooseCredential(actor, parsedRepository, input.credentialId);
    const baseBranch =
      input.baseBranch ??
      (await sdlcVcs.defaultBranch(actor.workspaceId, parsedRepository, vcsCredentialId)) ??
      'main';

    const duplicate = await tx.repo.findFirst({
      where: { workspaceId: actor.workspaceId, canonicalUrl },
      select: { id: true },
    });
    if (duplicate) {
      throw new AppError('This repository is already registered in this workspace', 409);
    }

    const repo = await tx.repo.create({
      data: {
        id: randomUUID(),
        workspaceId: actor.workspaceId,
        name,
        url: input.url.trim(),
        canonicalUrl,
        baseBranch: [baseBranch],
        // Legacy required column. SDLC branch naming comes from approved
        // repository conventions, never this compatibility placeholder.
        prefix: '',
        createdBy: actor.userId,
        projectId: project.id,
        vcsCredentialId,
      },
    });

    return {
      id: repo.id,
      name: repo.name,
      url: repo.url,
      canonicalUrl,
      projectId: project.id,
    };
  });
}
export function createArtifactFromClawTx(self: SdlcHubService, actor: SdlcActor, input: { title: string; folderId: string; markdown: string; channelId?: string | undefined; trackId?: string | undefined; trackFolderId?: string | undefined; repoId?: string | undefined; repoIds?: string[] | undefined; relatedCanvasIds?: string[] | undefined; }, content: BlockNoteBlock[], channelId: string, folder: { id: string; name: string }, projectId: string, repo: { id: string } | null, hubKnowledge: boolean, trackFolderId: string | undefined, repoIds: string[]) {
  return transaction(['Canvas', 'CanvasParticipant', 'SdlcArtifact', 'SdlcEntityLink', 'SdlcFolder', 'ConnectGroup'], 'createArtifactFromClaw: canvas, artifact, track/repo links and hub placement must commit atomically; tx is not ACL-wrapped', self.prisma, async (tx) => {
    const viewAccessId = randomUUID();
    // Slack Connect: a canvas is a shareable entity → its own connectId + a private connect_group row.
    const connectId = newConnectId();
    const canvas = await tx.canvas.create({
      data: {
        workspaceId: actor.workspaceId,
        title: input.title,
        content: content as unknown as Prisma.InputJsonValue,
        channelId,
        folderId: folder.id,
        projectId,
        createdBy: actor.userId,
        lastEditedBy: actor.userId,
        lastEditedAt: new Date(),
        viewAccessId,
        visibility: CanvasVisibility.PRIVATE,
        isCollaborative: true,
        connectId,
        metadata: {} as Prisma.InputJsonValue,
        participants: {
          create: sdlcCanvasParticipants(actor.workspaceId, channelId, actor.userId, connectId),
        },
      },
    });
    await createConnectGroupForEntity(tx, {
      entityType: ConnectEntityType.CANVAS,
      entityId: canvas.id,
      hostWorkspaceId: actor.workspaceId,
      connectId,
    });
    await fileArtifactTx(tx, actor, channelId, canvas.id, { ...input, trackFolderId, hubKnowledge, repoId: repo?.id, repoIds });
    return {
      artifact: {
        canvasId: canvas.id,
        viewAccessId,
        url: `/chat/canvas/${canvas.id}`,
      },
      canvasId: canvas.id,
      content,
    };
  });
}

export function adoptCanvasAsArtifactTx(self: SdlcHubService, actor: SdlcActor, canvas: { id: string; connectId: string | null }, channelId: string, folderId: string, projectId: string, trackId: string | undefined, trackFolderId: string | undefined) {
  return transaction(['Canvas', 'CanvasParticipant', 'SdlcArtifact', 'SdlcEntityLink', 'SdlcFolder', 'ConnectGroup'], 'adoptCanvasAsArtifact: hub placement, hub access and artifact links must commit atomically; tx is not ACL-wrapped', self.prisma, async (tx) => {
    const connectId = canvas.connectId ?? newConnectId();
    if (!canvas.connectId) {
      await createConnectGroupForEntity(tx, {
        entityType: ConnectEntityType.CANVAS,
        entityId: canvas.id,
        hostWorkspaceId: actor.workspaceId,
        connectId,
      });
    }
    await tx.canvas.update({
      where: { id: canvas.id },
      data: { channelId, folderId, projectId, connectId },
    });
    // Existing shares stay; the hub gets the same read access a created artifact gives it.
    const [hubParticipant] = sdlcCanvasParticipants(actor.workspaceId, channelId, actor.userId, connectId);
    await tx.canvasParticipant.upsert({
      where: { canvasId_channelId: { canvasId: canvas.id, channelId } },
      create: { ...hubParticipant, canvasId: canvas.id },
      update: {},
    });
    await fileArtifactTx(tx, actor, channelId, canvas.id, { trackId, trackFolderId, hubKnowledge: !trackId, repoIds: [] });
  });
}

export async function placeHubKnowledge(tx: TransactionClient, actor: SdlcActor, channelId: string, canvasId: string) {
  const actorRef = { workspaceId: actor.workspaceId, userId: actor.userId };
  const knowledgeFolderId = await ensureHubKnowledgeFolder(tx, actorRef, channelId);
  await placeHubItem(tx, actorRef, {
    channelId,
    scopeFolderId: knowledgeFolderId,
    parentId: knowledgeFolderId,
    targetType: 'CANVAS',
    targetId: canvasId,
  });
}

/** Track edges, artifact row, Hub Knowledge placement and repo/related links that make a canvas an SDLC artifact. */
async function fileArtifactTx(tx: TransactionClient, actor: SdlcActor, channelId: string, canvasId: string, opts: { trackId?: string | undefined; trackFolderId?: string | undefined; hubKnowledge: boolean; repoId?: string | undefined; repoIds: string[]; relatedCanvasIds?: string[] | undefined }) {
  if (opts.trackId) {
    await tx.sdlcEntityLink.create({
      data: {
        workspaceId: actor.workspaceId,
        channelId,
        sourceType: opts.trackFolderId ? 'FOLDER' : 'TRACK',
        sourceId: opts.trackFolderId ?? opts.trackId,
        targetType: 'CANVAS',
        targetId: canvasId,
        relationType: SDLC_CONTAINMENT_RELATION,
        createdBy: actor.userId,
      },
    });
    await tx.sdlcEntityLink.create({
      data: {
        workspaceId: actor.workspaceId,
        channelId,
        sourceType: 'TRACK',
        sourceId: opts.trackId,
        targetType: 'CANVAS',
        targetId: canvasId,
        relationType: SDLC_TRACK_FLAT_RELATION,
        createdBy: actor.userId,
      },
    });
    await refileFolderEdges(
      tx,
      {
        channelId,
        item: { type: 'CANVAS', id: canvasId },
        parent: opts.trackFolderId
          ? { type: 'FOLDER', id: opts.trackFolderId }
          : { type: 'TRACK', id: opts.trackId },
      },
      { workspaceId: actor.workspaceId, userId: actor.userId }
    );
  }
  await tx.sdlcArtifact.create({
    data: {
      workspaceId: actor.workspaceId,
      ...(opts.repoId ? { repoId: opts.repoId } : {}),
      artifactId: canvasId,
      artifactType: opts.hubKnowledge ? SDLC_HUB_KNOWLEDGE_ARTIFACT_TYPE : 'DEFAULT',
      artifactStatus: 'ACTIVE',
      createdBy: actor.userId,
    },
  });

  if (opts.hubKnowledge) await placeHubKnowledge(tx, actor, channelId, canvasId);

  for (const artifactRepoId of opts.repoIds) {
    await ensureLink(
      tx,
      {
        channelId,
        sourceType: 'CANVAS',
        sourceId: canvasId,
        targetType: 'REPOSITORY',
        targetId: artifactRepoId,
        relationType: SDLC_ARTIFACT_REPOSITORY_RELATION,
      },
      { workspaceId: actor.workspaceId, userId: actor.userId }
    );
  }

  await linkRelatedCanvases(tx, actor, channelId, canvasId, opts.relatedCanvasIds);
}

export function writeArtifactContentTx(self: SdlcHubService, actor: SdlcActor, channelId: string, canvasId: string, content: BlockNoteBlock[], extra: { title?: string | undefined; repoId?: string | undefined; relatedCanvasIds?: string[] | undefined }) {
  return transaction(['Canvas', 'SdlcArtifact', 'SdlcEntityLink'], 'writeArtifactContent: canvas content, artifact upsert and related-canvas links must commit atomically; tx is not ACL-wrapped', self.prisma, async (tx) => {
    const canvas = await tx.canvas.update({
      where: { id: canvasId },
      data: {
        ...(extra.title ? { title: extra.title } : {}),
        content: content as unknown as Prisma.InputJsonValue,
        lastEditedBy: actor.userId,
        lastEditedAt: new Date(),
      },
      select: { id: true, viewAccessId: true },
    });
    await tx.sdlcArtifact.upsert({
      where: { artifactId: canvasId },
      create: {
        workspaceId: actor.workspaceId,
        ...(extra.repoId ? { repoId: extra.repoId } : {}),
        artifactId: canvasId,
        artifactType: 'DEFAULT',
        createdBy: actor.userId,
      },
      update: {},
    });
    await linkRelatedCanvases(tx, actor, channelId, canvasId, extra.relatedCanvasIds);
    return {
      artifact: {
        canvasId: canvas.id,
        viewAccessId: canvas.viewAccessId ?? undefined,
        url: `/chat/canvas/${canvas.viewAccessId ?? canvas.id}`,
      },
      canvasId: canvas.id,
      content,
    };
  });
}

export function createTrackTx(self: SdlcHubService, actor: SdlcActor, input: { name: string; channelId: string; description?: string | undefined; repoId?: string | undefined; }, channelId: string) {
  return transaction(['SdlcEntityLink', 'SdlcTrack'], 'createTrack: track create and hub membership edge must commit atomically; tx is not ACL-wrapped', self.prisma, async (tx) => {
    const track = await tx.sdlcTrack.create({
      data: {
        workspaceId: actor.workspaceId,
        name: input.name,
        ...(input.description ? { description: input.description } : {}),
        status: 'ACTIVE',
        createdBy: actor.userId,
      },
      select: { id: true, name: true, description: true, status: true },
    });
    // The track carries no scope column; this edge is what places it in the hub.
    await tx.sdlcEntityLink.create({
      data: {
        workspaceId: actor.workspaceId,
        channelId,
        sourceType: 'CHANNEL',
        sourceId: channelId,
        targetType: 'TRACK',
        targetId: track.id,
        relationType: SDLC_TRACK_MEMBERSHIP_RELATION,
        createdBy: actor.userId,
      },
    });
    return track;
  });
}

/**
 * Removes a content link. When it filed an item into a folder, the item leaves the
 * folders it was under, taking everything beneath it along.
 */
export function unlinkContextTx(self: SdlcHubService, actor: SdlcActor, channelId: string, link: { id: string; relationType: string; targetType: string; targetId: string }): Promise<number> {
  return transaction(['SdlcEntityLink'], 'unlinkContext: the link and the folder edges that follow an unfiled item must commit atomically; tx is not ACL-wrapped', self.prisma, async tx => {
    const removed = await tx.sdlcEntityLink.deleteMany({
      where: { id: link.id, channelId, workspaceId: actor.workspaceId },
    });
    if (removed.count > 0 && link.relationType === SDLC_CONTAINMENT_RELATION && isSdlcTreeItemType(link.targetType)) {
      await refileFolderEdges(
        tx,
        { channelId, item: { type: link.targetType, id: link.targetId }, parent: null },
        { workspaceId: actor.workspaceId, userId: actor.userId }
      );
    }
    return removed.count;
  });
}
