import { BaseConnector } from '@xyne/workflow-sdk';
import type { AnyStep, AnyTrigger } from '@xyne/workflow-sdk';
import { TicketCreatedTrigger } from './triggers/ticket-created.trigger';
import { CallAuditRequestedTrigger } from './triggers/call-audit-requested.trigger';
import { ReplyOnMessageStep } from './steps/reply-on-message.step';
import { GetTicketStep } from './steps/get-ticket.step';
import { CreateTicketStep } from './steps/create-ticket.step';
import { CreateCanvasStep } from './steps/create-canvas.step';
import { AuditCallStep } from './steps/audit-call.step';
import { AuditCallsStep } from './steps/audit-calls.step';

export class XyneSpacesConnector extends BaseConnector {
  readonly id = 'xyne-spaces';
  readonly version = '1.0.0';
  readonly name = 'Xyne Spaces';
  readonly description = 'Triggers and actions for tickets, conversations, canvases and calls';
  readonly icon = 'workflow';
  readonly credentials = [];

  readonly triggers: readonly AnyTrigger[] = [new TicketCreatedTrigger(), new CallAuditRequestedTrigger()];

  readonly steps: readonly AnyStep[] = [
    new ReplyOnMessageStep(),
    new GetTicketStep(),
    new CreateTicketStep(),
    new CreateCanvasStep(),
    new AuditCallStep(),
    new AuditCallsStep(),
  ];
}
