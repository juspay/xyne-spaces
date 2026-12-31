import { z } from 'zod';
import { NotificationType } from '@xyne/shared';
import { BaseActionStep } from './base-step';
import { runAsAutomationsApp } from './automations-app';
import { StepCategory } from '../types/categories';
import { variableRef } from '../engine/variable-ref';
import { repositories } from '@/database/repositories';
import { notificationService } from '@/services/notificationService';
import { logger } from '@/utils/logger';
import type { AutomationContext } from '../types/context';
import { extractPlainTextFromHtml } from '@/utils/contentUtils';
import { buildNotifyActionUrl, NOTIFY_LINK_TYPES, type NotifyLinkType } from './notify-action-url';

const NotifyGroupConfigSchema = z.object({
  groupId: variableRef(z.string().min(1)),
  title: variableRef(z.string().min(1)),
  message: variableRef(z.string().min(1)),
  linkType: z.enum(NOTIFY_LINK_TYPES).default('NONE'),
  linkId: variableRef(z.string()).optional(),
});

const NotifyGroupOutputSchema = z.object({
  groupId: z.string(),
  recipientCount: z.number(),
  deliveredCount: z.number(),
});

interface NotifyGroupOutput extends Record<string, unknown> {
  groupId: string;
  recipientCount: number;
  deliveredCount: number;
}

export class NotifyGroupStep extends BaseActionStep<
  typeof NotifyGroupConfigSchema,
  NotifyGroupOutput
> {
  readonly type = 'NOTIFY_GROUP';
  readonly configSchema = NotifyGroupConfigSchema;
  readonly outputSchema = NotifyGroupOutputSchema;
  readonly name = 'Notify a user group';
  readonly description = 'Sends an in-app notification to every active member of the chosen group.';
  readonly category = StepCategory.USER;
  readonly icon = 'Users';
  // Opens the automations app's run itself, around its own writes.
  override readonly appRun = 'step' as const;

  async execute(
    config: z.infer<typeof NotifyGroupConfigSchema>,
    context: AutomationContext,
  ): Promise<NotifyGroupOutput> {
    const groupId = config.groupId as string;
    const title = extractPlainTextFromHtml(config.title as string);
    const message = extractPlainTextFromHtml(config.message as string);
    // Looked up as the automations app, within the author's reach. The notifications are the
    // members' rows, so they are written after, in the engine's context.
    const { actionUrl, memberIds } = await runAsAutomationsApp(context, async () => {
      const group = await repositories.userGroups.findWithMappings(groupId);
      if (!group || group.workspaceId !== context.automation.workspaceId) {
        throw new Error(`[NOTIFY_GROUP] User group not found: ${groupId}`);
      }
      return {
        actionUrl: await buildNotifyActionUrl(
          context.automation.workspaceId,
          config.linkType as NotifyLinkType | undefined,
          config.linkId as string | undefined,
        ),
        memberIds: (group.userGroupMappings ?? [])
          .map(m => m.user?.id)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      };
    });

    if (memberIds.length === 0) {
      logger.info(`[automations] NOTIFY_GROUP group=${groupId} has no members — skipping`);
      return { groupId, recipientCount: 0, deliveredCount: 0 };
    }

    let delivered = 0;
    for (const userId of memberIds) {
      try {
        const result = await notificationService.createNotification(userId, {
          type: NotificationType.MENTION,
          title,
          message,
          ...(actionUrl ? { actionUrl } : {}),
        });
        if (result.deliveredViaApp) delivered += 1;
      } catch (err) {
        logger.warn(
          `[automations] NOTIFY_GROUP individual notification failed (group=${groupId}, user=${userId}):`,
          err,
        );
      }
    }

    logger.info(
      `[automations] NOTIFY_GROUP group=${groupId} delivered=${delivered}/${memberIds.length}`,
    );

    return {
      groupId,
      recipientCount: memberIds.length,
      deliveredCount: delivered,
    };
  }
}

export const notifyGroupStep = new NotifyGroupStep();
