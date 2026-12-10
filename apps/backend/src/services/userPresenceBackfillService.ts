// DISABLED: route removed (/api/migration, /migrate/api/migration); kept for reference. Re-enable by uncommenting.
export {};
// import { backfillPresenceToUsersInWorkspace } from '@/bypassAcl/workspace/services';
//
// export interface PresenceBackfillConfig {
//   batchSize: number;
//   sleepMs: number;
// }
//
// export interface PresenceBackfillResult {
//   total: number;
//   updated: number;
//   skipped: number;
//   startTime: string;
//   endTime: string;
// }
//
// /**
//  * Backfills the four presence display columns (statusEmoji, statusContent,
//  * statusExpiryAt, lastActiveAt) from user_presence into the users table.
//  *
//  * This is a one-time migration helper. After it runs, the mutator dual-write
//  * keeps both tables in sync going forward.
//  * NOTE: Run `prisma generate` before deploying so the User model includes
//  * the new columns (statusEmoji, statusContent, statusExpiryAt, lastActiveAt).
//  */
// export class UserPresenceBackfillService {
//   async backfillPresenceToUsers(
//     config: Partial<PresenceBackfillConfig> = {},
//   ): Promise<PresenceBackfillResult> {
//     return await backfillPresenceToUsersInWorkspace(config);
//   }
// }
//
// export const userPresenceBackfillService = new UserPresenceBackfillService();
