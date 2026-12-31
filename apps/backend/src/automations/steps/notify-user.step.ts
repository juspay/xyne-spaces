import { z } from 'zod';
import { NotificationType } from '@xyne/shared';
import { BaseActionStep } from './base-step';
import { runAsAutomationsApp } from './automations-app';
import { StepCategory } from '../types/categories';
import { variableRef } from '../engine/variable-ref';
import { notificationService } from '@/services/notificationService';
import type { AutomationContext } from '../types/context';
import { extractPlainTextFromHtml } from '@/utils/contentUtils';
import { db } from '@/database/client';
import { buildNotifyActionUrl, NOTIFY_LINK_TYPES, type NotifyLinkType } from './notify-action-url';

const NotifyUserConfigSchema = z.object({
  userId: variableRef(z.string().min(1)),
  title: variableRef(z.string().min(1)),
  message: variableRef(z.string().min(1)),
  linkType: z.enum(NOTIFY_LINK_TYPES).default('NONE'),
  linkId: variableRef(z.string()).optional(),
});

const NotifyUserOutputSchema = z.object({
  delivered: z.boolean(),
});

interface NotifyUserOutput extends Record<string, unknown> {
  delivered: boolean;
}

export class NotifyUserStep extends BaseActionStep<typeof NotifyUserConfigSchema, NotifyUserOutput> {
  readonly type = 'NOTIFY_USER';
  readonly configSchema = NotifyUserConfigSchema;
  readonly outputSchema = NotifyUserOutputSchema;
  readonly name = 'Notify a user';
  readonly description = 'Sends an in-app notification to the chosen user.';
  readonly category = StepCategory.USER;
  readonly icon = 'Bell';
  // Opens the automations app's run itself, around its own writes.
  override readonly appRun = 'step' as const;

  async execute(
    config: z.infer<typeof NotifyUserConfigSchema>,
    context: AutomationContext,
  ): Promise<NotifyUserOutput> {
    // Looked up as the automations app, within the author's reach. The notification is the
    // recipient's row, so it is written after, in the engine's context.
    const actionUrl = await runAsAutomationsApp(context, async () => {
      const recipient = await db.user.findFirst({
        where: { id: config.userId as string, workspaceId: context.automation.workspaceId },
        select: { id: true },
      });
      if (!recipient) {
        throw new Error(`[NOTIFY_USER] user ${String(config.userId)} is not in this workspace`);
      }
      return buildNotifyActionUrl(
        context.automation.workspaceId,
        config.linkType as NotifyLinkType | undefined,
        config.linkId as string | undefined,
      );
    });
    const result = await notificationService.createNotification(config.userId as string, {
      type: NotificationType.MENTION,
      title: extractPlainTextFromHtml(config.title as string),
      message: extractPlainTextFromHtml(config.message as string),
      ...(actionUrl ? { actionUrl } : {}),
    });
    return { delivered: result.deliveredViaApp };
  }
}

export const notifyUserStep = new NotifyUserStep();
