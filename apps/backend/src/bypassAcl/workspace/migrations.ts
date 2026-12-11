// DISABLED: route removed (/api/migration, /migrate/api/migration); kept for reference. Re-enable by uncommenting.
export {};
// import { inWorkspace } from '../base';
// import { db } from '@/database/client';
// import { currentWorkspaceScope, type WorkspaceScope } from '@/database/tenant/context';
// import type { ConfluenceImportConfig, ConfluenceImportService } from '@/services/confluence/confluenceImportService';
// import type { JiraMigrationExecuteInput } from '@/services/jiraMigrationImportService';
// import type { ConfluenceMigrationController } from '@/controllers/confluenceMigrationController';
// import type { JiraMigrationController } from '@/controllers/jiraMigrationController';
//
// /** Relocated from whatsappMigrationService.ts's buildPurgePreview. */
// export function findWhatsAppImportedMessages(messageIds: string[]) {
//   return inWorkspace(
//     ['Message'],
//     'WhatsApp purge finds every imported message in the workspace, not just those the admin can see',
//     currentWorkspaceScope(),
//     () => db.message.findMany({
//       where: {
//         messageId: { in: messageIds },
//       },
//       select: {
//         messageId: true,
//         conversationId: true,
//         createdAt: true,
//       },
//     }),
//   );
// }
//
// /** Relocated from whatsappMigrationService.ts's purgeImport. */
// export function findWhatsAppPurgeConversations(conversationIds: string[]) {
//   return inWorkspace(
//     ['Conversation'],
//     'WhatsApp purge reads every imported conversation in the workspace, not just those the admin can see',
//     currentWorkspaceScope(),
//     () => db.conversation.findMany({
//       where: { conversationId: { in: conversationIds } },
//       select: {
//         conversationId: true,
//         initialMessageId: true,
//         replyCount: true,
//       },
//     }),
//   );
// }
//
// /** Relocated from whatsappMigrationService.ts's purgeImport. */
// export function findWhatsAppPurgeConversationMessages(conversationIds: string[]) {
//   return inWorkspace(
//     ['Message'],
//     'WhatsApp purge reads every message in the imported conversations, not just those the admin can see',
//     currentWorkspaceScope(),
//     () => db.message.findMany({
//       where: { conversationId: { in: conversationIds } },
//       select: {
//         messageId: true,
//         conversationId: true,
//       },
//     }),
//   );
// }
//
// /** Relocated from whatsappMigrationService.ts's purgeImport. */
// export function findWhatsAppPurgeTickets(conversationIds: string[]) {
//   return inWorkspace(
//     ['Ticket'],
//     'WhatsApp purge finds every ticket on the imported conversations, so their roots are tombstoned instead of deleted',
//     currentWorkspaceScope(),
//     async () => await db.ticket.findMany({
//       where: { conversationId: { in: conversationIds } },
//       select: { conversationId: true },
//     }),
//   );
// }
//
// /**
//  * Relocated from confluenceMigrationController.ts's runMigrationJob. Fire-and-forget background job
//  * detached from the HTTP request (no req.user): scope it to the import's TARGET workspace so the
//  * workspaceId stamper fills the rows this job writes downstream.
//  */
// export function runConfluenceMigrationJobInWorkspace(
//   self: ConfluenceMigrationController,
//   scope: WorkspaceScope,
//   jobId: string,
//   input: ConfluenceImportConfig,
// ): Promise<void> {
//   return inWorkspace(
//     [],
//     'Confluence migration job runs detached from the request and writes rows for its target workspace',
//     scope,
//     async () => await self.executeMigrationJob(jobId, input),
//   );
// }
//
// /**
//  * Relocated from migration/scripts/importConfluence.ts. A CLI import has no request / req.user, so
//  * scope it to the import's TARGET workspace so the workspaceId stamper fills the rows it writes.
//  */
// export function importConfluenceSpaceInWorkspace(
//   service: ConfluenceImportService,
//   scope: WorkspaceScope,
//   config: ConfluenceImportConfig,
// ) {
//   return inWorkspace(
//     [],
//     'Confluence CLI import has no request context and writes rows for its target workspace',
//     scope,
//     () => service.importSpace(config),
//   );
// }
//
// /**
//  * Relocated from jiraMigrationController.ts's runMigrationJob. Fire-and-forget background job
//  * detached from the HTTP request (no req.user): scope it to the import's TARGET workspace so the
//  * workspaceId stamper fills the rows this job writes downstream.
//  */
// export function runJiraMigrationJobInWorkspace(
//   self: JiraMigrationController,
//   scope: WorkspaceScope,
//   jobId: string,
//   input: JiraMigrationExecuteInput,
//   actorUserId: string,
// ): Promise<void> {
//   return inWorkspace(
//     [],
//     'Jira migration job runs detached from the request and writes rows for its target workspace',
//     scope,
//     async () => await self.executeMigrationJob(jobId, input, actorUserId),
//   );
// }
