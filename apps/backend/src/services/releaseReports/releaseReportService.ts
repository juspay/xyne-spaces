import {
  type PublishReleaseReportResponse,
  type ReleaseReport,
  type ReleaseReportChange,
  type ReleaseReportDevTicket,
  ReleaseEventType,
  MessageType,
  UserType,
} from '@xyne/shared';
import { derive } from '@xyne/spec';
import { findFormEntityValues } from '@/database/repositories/formEntityValueRepository';
import { db } from '@/database/client';
import { TicketRepository } from '@/database/repositories/ticketRepository';
import { MessageRepository } from '@/database/repositories/messageRepository';
import { ReleaseRepository } from '@/database/repositories/releaseRepository';
import { conversationService } from '@/services/conversationService';
import { buildWorkspaceCanvasUrl } from '@/services/canvasService';
import { unifiedBotUserService } from '@/bots/unified';
import { userActivityTrackingService } from '@/services/userActivityTrackingService';
import { deriveFactsFor } from '@/services/encryption/facts';
import { resolveFieldDefinitionsByIds } from '@/utils/fieldDefinition';
import { sealedFieldText } from '@/utils/formEntityValueText';
import { logger } from '@/utils/logger';
import { ReleaseReportCanvasService } from './releaseReportCanvas';
import { publishTx } from '@/bypassAcl/transactions/releaseReportService';
import type { DbUser } from '@/database/db';

interface ReleaseReportTicketMetadata {
  releaseReportCanvasId?: string;
  releaseReportCanvasUrl?: string;
  releaseReportMessageId?: string;
  releaseReportVersion?: number;
}

interface PublishReleaseReportInput {
  ticketId: string;
  publisher: DbUser;
}

function formatChanges(envCount: number, migrationCount: number): string {
  const values: string[] = [];
  if (envCount > 0) values.push(`${envCount} env`);
  if (migrationCount > 0) values.push(`${migrationCount} mig`);
  return values.length > 0 ? values.join(', ') : '—';
}

export class ReleaseReportService {
  private readonly ticketRepository = new TicketRepository();
  private readonly messageRepository = new MessageRepository();
  private readonly releaseRepository = new ReleaseRepository();
  private readonly canvasService = new ReleaseReportCanvasService();

  async gatherReleaseReport(ticketId: string): Promise<ReleaseReport> {
    const ticket = await db.ticket.findUnique({
      where: { id: ticketId },
      include: {
        project: { select: { id: true, name: true, workspaceId: true } },
      },
    });
    if (!ticket) {
      throw new Error('Release ticket not found');
    }

    const [artRows, releaseChanges] = await Promise.all([
      db.applicationReleaseTicket.findMany({
        where: { releaseId: ticketId },
        orderBy: { createdAt: 'desc' },
      }),
      db.releaseChangeType.findMany({
        where: { releaseId: ticketId },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    const ticketIds = [...new Set(artRows.map((row) => row.ticketId))];
    const applicationIds = [...new Set(releaseChanges.map((change) => change.applicationId))];
    const changeIds = releaseChanges.map((change) => change.id);

    const [devTickets, applications, envFormValues] = await Promise.all([
      db.ticket.findMany({ where: { id: { in: ticketIds } } }),
      db.application.findMany({
        where: { id: { in: applicationIds } },
        include: { repo: { select: { url: true, canonicalUrl: true } } },
      }),
      findFormEntityValues(db, {
        where: {
          contextId: ticketId,
          entityId: { in: changeIds },
          entityType: 'RELEASE_ENV_FORM',
        },
      }),
    ]);

    const pullRequests = await db.pullRequests.findMany({
      where: { ticketId: { in: ticketIds } },
      orderBy: { date: 'desc' },
    });

    const prUrlByTicketId = new Map<string, string>();
    for (const pr of pullRequests) {
      if (pr.ticketId && !prUrlByTicketId.has(pr.ticketId)) {
        prUrlByTicketId.set(pr.ticketId, pr.prUrl);
      }
    }

    const envNamesByChangeId = await this.environmentVariableNames(
      envFormValues,
      ticket.project.workspaceId
    );
    const users = await db.user.findMany({
      where: {
        id: {
          in: [
            ...new Set([
              ...devTickets.map((devTicket) => devTicket.assignedTo).filter(Boolean),
              ...devTickets.map((devTicket) => devTicket.createdBy).filter(Boolean),
              ...artRows.map((row) => row.testedBy).filter(Boolean),
            ] as string[]),
          ],
        },
      },
      select: { id: true, name: true, email: true },
    });

    const applicationsById = new Map(
      applications.map((application) => [application.id, application])
    );
    const usersById = new Map(users.map((user) => [user.id, user.name ?? user.email ?? user.id]));
    /**
     * Resolve a user id to a display name, falling back to the raw id when the user row
     * isn't loaded. Returns null only when no id is set, so callers can chain fallbacks.
     */
    const resolveUser = (userId: string | null | undefined): string | null =>
      userId ? (usersById.get(userId) ?? userId) : null;
    const devTicketsById = new Map(devTickets.map((devTicket) => [devTicket.id, devTicket]));

    const mappedChanges: ReleaseReportChange[] = releaseChanges.map((change) => {
      const application = applicationsById.get(change.applicationId);
      // The service's repository (applications.repoId → repos), not applications.repoUrl.
      const repository = application?.repo ?? null;
      return {
        id: change.id,
        applicationName: application?.name ?? 'Unknown application',
        // A web URL: the registered URL when it is http(s), else the canonical URL, which
        // VCS adapters store with its scheme and the hub canonicaliser without one.
        repositoryUrl: repository
          ? /^https?:\/\//i.test(repository.url) || !repository.canonicalUrl
            ? repository.url
            : /^https?:\/\//i.test(repository.canonicalUrl)
              ? repository.canonicalUrl
              : `https://${repository.canonicalUrl}`
          : null,
        filePath: change.filePath ?? 'Unknown file',
        devTicketId: change.devTicketXyneId,
        commitId: change.commitId,
        createdAt: change.createdAt?.toISOString() ?? '',
      };
    });
    const changeTypesById = new Map(releaseChanges.map((change) => [change.id, change.changeType]));

    const countsByDevTicket = new Map<
      string,
      { environmentVariables: Set<string>; migrationFiles: Set<string> }
    >();
    const releaseEnvironmentVariables = new Set<string>();
    const releaseMigrationFiles = new Set<string>();

    for (const change of releaseChanges) {
      const ticketKey = change.devTicketXyneId;
      const ticketCounts = ticketKey
        ? (countsByDevTicket.get(ticketKey) ?? {
            environmentVariables: new Set<string>(),
            migrationFiles: new Set<string>(),
          })
        : null;

      if (change.changeType === 'ENV') {
        envNamesByChangeId.get(change.id)?.forEach((name) => {
          releaseEnvironmentVariables.add(name);
          ticketCounts?.environmentVariables.add(name);
        });
      } else if (change.changeType === 'MIGRATION') {
        releaseMigrationFiles.add(`${change.applicationId}:${change.filePath ?? ''}`);
        ticketCounts?.migrationFiles.add(change.filePath ?? '');
      }
      if (ticketKey && ticketCounts) countsByDevTicket.set(ticketKey, ticketCounts);
    }

    const seenDevTickets = new Set<string>();
    const reportDevTickets: ReleaseReportDevTicket[] = [];
    for (const artRow of artRows) {
      if (seenDevTickets.has(artRow.ticketId)) continue;
      seenDevTickets.add(artRow.ticketId);
      const devTicket = devTicketsById.get(artRow.ticketId);
      const ticketXyneId = devTicket?.xyneId ?? artRow.ticketId;
      const counts = countsByDevTicket.get(ticketXyneId);
      // Dev owner precedence: assignee -> creator (reporter) -> 'Unknown'.
      // Only 'Unknown' when neither the assignee nor the creator resolves to a user.
      const assignedOwner = resolveUser(devTicket?.assignedTo);
      const reportedOwner = resolveUser(devTicket?.createdBy);
      reportDevTickets.push({
        ticketId: ticketXyneId,
        // Ticket titles are sealed and the report canvas is built here as plain blocks: no title
        // (the ticket goes by its xyneId; the release page shows titles client-side).
        title: '',
        devOwner: assignedOwner ?? reportedOwner ?? 'Unknown',
        type: devTicket?.ticketType ?? '',
        status: devTicket?.stageName ?? 'Unknown',
        changes: formatChanges(
          counts?.environmentVariables.size ?? 0,
          counts?.migrationFiles.size ?? 0
        ),
        qaOwner: resolveUser(artRow.testedBy) ?? 'Unassigned',
        prUrl: prUrlByTicketId.get(artRow.ticketId) ?? null,
      });
    }

    const generatedAt = new Date().toISOString();
    return {
      release: {
        ticketId: ticket.id,
        xyneId: ticket.xyneId,
        // Sealed (see the dev tickets above).
        title: '',
        status: ticket.stageName,
        projectId: ticket.project.id,
        projectName: ticket.project.name,
        workspaceId: ticket.project.workspaceId,
        channelId: ticket.channelId,
        conversationId: ticket.conversationId,
        createdAt: ticket.createdAt.toISOString(),
        generatedAt,
      },
      summary: {
        devTicketCount: reportDevTickets.length,
        environmentVariableCount: releaseEnvironmentVariables.size,
        migrationFileCount: releaseMigrationFiles.size,
      },
      devTickets: reportDevTickets,
      environmentChanges: mappedChanges.filter(
        (change) => changeTypesById.get(change.id) === 'ENV'
      ),
      migrations: mappedChanges.filter((change) => changeTypesById.get(change.id) === 'MIGRATION'),
    };
  }

  /** Digests of the variable names each change's old and new value set, by change id: the values are encrypted at rest. */
  private async environmentVariableNames(
    formValues: Awaited<ReturnType<typeof findFormEntityValues>>,
    workspaceId: string
  ): Promise<Map<string, string[]>> {
    const fields = await resolveFieldDefinitionsByIds(
      db,
      formValues.map((value) => value.fieldId)
    );
    const values = formValues.filter((value) =>
      ['oldValue', 'newValue'].includes(fields.get(value.fieldId)?.fieldName ?? '')
    );
    const facts = await deriveFactsFor(
      'FormEntityValues',
      ['textValue'],
      values.map((value) => ({ textValue: sealedFieldText(value.value) })),
      { textValue: { envVarNameDigests: derive.envVarNameDigests } },
      workspaceId
    );
    const names = new Map<string, string[]>();
    values.forEach((value, index) => {
      const digests = facts[index]?.textValue?.envVarNameDigests ?? [];
      names.set(value.entityId, [...(names.get(value.entityId) ?? []), ...digests]);
    });
    return names;
  }

  async publish({
    ticketId,
    publisher,
  }: PublishReleaseReportInput): Promise<PublishReleaseReportResponse> {
    const report = await this.gatherReleaseReport(ticketId);

    return publishTx(ticketId, this, publisher, report);
  }

  async publishLocked(
    ticketId: string,
    publisher: DbUser,
    report: ReleaseReport
  ): Promise<PublishReleaseReportResponse> {
    const ticket = await db.ticket.findUnique({
      where: { id: ticketId },
      select: { metadata: true },
    });
    const existingMetadata = (ticket?.metadata as ReleaseReportTicketMetadata | null) ?? {};
    const version = (existingMetadata.releaseReportVersion ?? 0) + 1;
    const owner =
      (await unifiedBotUserService.getBotByBotId('xyne-release-bot', report.release.workspaceId)) ??
      publisher;

    const canvas = await this.canvasService.createOrUpdate(
      report,
      owner,
      version,
      existingMetadata.releaseReportCanvasId
    );
    const canvasUrl = buildWorkspaceCanvasUrl(report.release.workspaceId, canvas.canvasId);

    // Timeline event — best-effort, never blocks the publish path.
    void this.releaseRepository
      .createReleaseEvent({
        releaseId: ticketId,
        eventType: ReleaseEventType.CANVAS,
        eventName: canvas.action === 'created' ? 'REPORT_PUBLISHED' : 'REPORT_UPDATED',
        message:
          canvas.action === 'created'
            ? `Published release report (v${version})`
            : `Updated release report (now v${version})`,
        userId: publisher.id,
        userName: publisher.name ?? null,
        channelId: report.release.channelId ?? '',
        conversationId: report.release.conversationId,
        payload: { canvasUrl, canvasId: canvas.canvasId, version },
      })
      .catch(err =>
        logger.warn(
          `[ReleaseReport] failed to emit CANVAS event: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );

    const baseMetadata = {
      releaseReportCanvasId: canvas.canvasId,
      releaseReportCanvasUrl: canvasUrl,
      releaseReportVersion: version,
      releaseReportPublishedAt: report.release.generatedAt,
    };

    let messageId: string | undefined;
    let messageError: unknown;
    try {
      const messageContent = `## Release Report ${canvas.action === 'created' ? 'Published' : 'Updated'}

A full release report for **${report.release.xyneId}** is available.

[View Release Report](${canvasUrl})`;
      const existingMessage = await this.messageRepository.findExistingReleaseReportMessage(
        report.release.conversationId,
        ticketId
      );

      if (existingMessage) {
        await conversationService.updateMessageContent({
          messageId: existingMessage.messageId,
          content: messageContent,
          metadata: {
            messageSubtype: 'release_report',
            releaseTicketId: ticketId,
            releaseTicketXyneId: report.release.xyneId,
            canvasUrl,
            canvasId: canvas.canvasId,
            version,
            contentFormat: 'markdown',
            lastUpdatedAt: report.release.generatedAt,
          },
        });
        messageId = existingMessage.messageId;
      } else {
        const result = await conversationService.addMessageToConversation({
          conversationId: report.release.conversationId,
          userId: owner.id,
          content: messageContent,
          msgType: MessageType.SYSTEM,
          isBot: owner.userType === UserType.BOT,
          isMarkdown: true,
          metadata: {
            messageSubtype: 'release_report',
            releaseTicketId: ticketId,
            releaseTicketXyneId: report.release.xyneId,
            canvasUrl,
            canvasId: canvas.canvasId,
            version,
          },
        });
        messageId = result.message.messageId;
      }
    } catch (error) {
      messageError = error;
      logger.error('[ReleaseReport] Canvas published but thread message failed', error);
    }

    let metadataError: unknown;
    try {
      await this.ticketRepository.updateTicketMetadata(ticketId, {
        ...baseMetadata,
        ...(messageId ? { releaseReportMessageId: messageId } : {}),
        releaseReportPublicationStatus: messageError ? 'PARTIAL_FAILURE' : 'PUBLISHED',
        releaseReportLastError: messageError
          ? messageError instanceof Error
            ? messageError.message
            : 'Failed to post the report to the release thread'
          : null,
      });
    } catch (error) {
      metadataError = error;
      logger.error('[ReleaseReport] Failed to persist publication metadata', error);
    }

    const partialFailure = Boolean(messageError || metadataError);
    void userActivityTrackingService
      .trackReleaseReportPublished(publisher.id, {
        ticketId,
        canvasId: canvas.canvasId,
        action: canvas.action,
        version,
        devTicketCount: report.summary.devTicketCount,
        environmentVariableCount: report.summary.environmentVariableCount,
        migrationFileCount: report.summary.migrationFileCount,
        partialFailure,
      })
      .catch((trackingError) =>
        logger.debug('[ReleaseReport] Analytics tracking failed', trackingError)
      );

    const warningParts = [
      messageError
        ? messageError instanceof Error
          ? `Thread message: ${messageError.message}`
          : 'Thread message could not be posted'
        : null,
      metadataError
        ? metadataError instanceof Error
          ? `Ticket metadata: ${metadataError.message}`
          : 'Ticket publication metadata could not be saved'
        : null,
    ].filter((value): value is string => Boolean(value));

    return {
      success: !partialFailure,
      partialFailure,
      action: canvas.action,
      canvasUrl,
      version,
      ...(warningParts.length > 0 ? { warning: warningParts.join('. ') } : {}),
    };
  }
}

