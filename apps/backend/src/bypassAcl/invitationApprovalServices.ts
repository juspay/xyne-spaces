import { asSystem } from './base';
import { DatabaseClient } from '@/database/client';

/** Temp-password decision must see users across every workspace, not just the caller's. */
export function countActiveUsersByEmail(email: string) {
  return asSystem(
    ['User'],
    'invitation approval: temp-password decision must see users across every workspace',
    // Awaited inside the scope: a Prisma query runs when awaited, and outside it would count only the caller's workspace.
    async () => await DatabaseClient.getInstance().user.count({ where: { email, leftAt: null } }),
  );
}
