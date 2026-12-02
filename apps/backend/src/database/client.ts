import { PrismaClient } from '@prisma/client';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { retryForever } from '@/utils/retry';
import { installPrismaRetryMiddleware } from './retryMiddleware';
import { setupUserSessionLogging } from './middleware/userSessionLogging';
import { encryptionExtension } from '@/database/prisma-encryption-extension';
import { auditExtension } from '@/database/audit-extension';
import { getEncryptionProvider } from '@/services/encryption/provider';
import { setupMessageMetadataSync } from './middleware/messageMetadataSync';
import { withAclExtension } from './tenant/acl-extension';
import { readOnlyExtension } from './readOnlyExtension';
import { withWorkspaceStamp } from './tenant/stamp';
import { setupTicketActivityChannelSync } from './middleware/ticketActivityChannelSync';
import { setupTicketCreatedActivity } from './middleware/ticketCreatedActivity';
import { setupUserVespaSync } from './middleware/userVespaSync';
import { setupEnumTextValidation } from './middleware/enumTextValidation';
import { pingDatabase } from '@/bypassAcl/healthServices';
import type { Db } from './db';
import { sealedColumnsProblems } from './sealedColumns';
import { installUnreadableWrites, unreadableReads } from './unreadableLayer';

/** Connections the analytics query client may hold per server: its load cannot take the app's connections. */
const ANALYTICS_QUERY_CONNECTION_LIMIT = 5;

/** `url` with Prisma's pool size set, unless the URL already sets one. */
function withConnectionLimit(url: string, limit: number): string {
  const parsed = new URL(url);
  if (!parsed.searchParams.has('connection_limit')) parsed.searchParams.set('connection_limit', String(limit));
  return parsed.toString();
}

export class DatabaseClient {
  private static instance: PrismaClient | null = null;
  private static wrappedInstance: PrismaClient | null = null;
  private static readReplicaInstance: PrismaClient | null = null;
  private static wrappedReplicaInstance: PrismaClient | null = null;
  private static isConnected = false;
  private static analyticsQueryBase: PrismaClient | null = null;
  private static analyticsQueryInstance: PrismaClient | null = null;

  /**
   * The analytics query API's own client: reads only (readOnlyExtension refuses writes and raw
   * SQL), on the read replica when one is configured and the main database otherwise, with its
   * own small pool. Reads are ACL-scoped like every other client. No encryption extension: the
   * analytics query reads plaintext columns only.
   */
  static getAnalyticsQueryInstance(): PrismaClient {
    if (!DatabaseClient.analyticsQueryInstance) {
      const url = config.database.readReplicaPoolUrl || config.database.url;
      const base = new PrismaClient({
        errorFormat: 'pretty',
        datasources: { db: { url: withConnectionLimit(url, ANALYTICS_QUERY_CONNECTION_LIMIT) } },
      });
      installPrismaRetryMiddleware(base, 'prisma.analytics-query');
      DatabaseClient.analyticsQueryBase = base;
      DatabaseClient.analyticsQueryInstance = withAclExtension(base.$extends(readOnlyExtension) as unknown as PrismaClient);
    }
    return DatabaseClient.analyticsQueryInstance;
  }

  static getReadReplicaInstance(): Db | null {
    if (!DatabaseClient.readReplicaInstance) {
      if (!config.database.readReplicaPoolUrl) {
        logger.warn('Read replica not configured. Set DATABASE_READ_REPLICA_POOL_URL environment variable.');
        return null;
      }
      DatabaseClient.readReplicaInstance = new PrismaClient({
        errorFormat: 'pretty',
        datasources: {
          db: {
            url: config.database.readReplicaPoolUrl,
          },
        },
      });

      // Sealed columns: written as the text a box holds, read as UnreadableString (unreadableLayer.ts).
      installUnreadableWrites(DatabaseClient.readReplicaInstance);
      installPrismaRetryMiddleware(DatabaseClient.readReplicaInstance, 'prisma.replica');
      const replicaWithReads = DatabaseClient.readReplicaInstance.$extends(unreadableReads) as unknown as PrismaClient;

      // ACL-scope reads and authorize writes per the current tenant context.
      // Stamp workspaceId onto INSERT + nested creates from tenant context.
      DatabaseClient.wrappedReplicaInstance = withWorkspaceStamp(withAclExtension(replicaWithReads));
    }
    return DatabaseClient.wrappedReplicaInstance as unknown as Db;
  }

  static getInstance(): Db {
    if (!DatabaseClient.instance) {
      DatabaseClient.instance = new PrismaClient({
        log: [
          { emit: 'event' as const, level: 'query' as const },
          { emit: 'event' as const, level: 'error' as const },
          { emit: 'event' as const, level: 'info' as const },
          { emit: 'event' as const, level: 'warn' as const },
        ],
        errorFormat: 'pretty',
        datasources: {
          db: {
            url: config.database.url,
          },
        },
      });

      // Sealed columns: first, so every middleware and extension after it sees the text a box
      // holds (unreadableLayer.ts).
      installUnreadableWrites(DatabaseClient.instance);

      // TEMPORARY: UserSession change logging for debugging - remove after issue resolved
      if (config.logging.logUserSessionChanges) {
        setupUserSessionLogging(DatabaseClient.instance, true);
      }

      setupEnumTextValidation(DatabaseClient.instance);
      setupMessageMetadataSync(DatabaseClient.instance);
      setupTicketActivityChannelSync(DatabaseClient.instance);
      setupTicketCreatedActivity(DatabaseClient.instance);
      setupUserVespaSync(DatabaseClient.instance);

      // Registered last on purpose — see installPrismaRetryMiddleware.
      installPrismaRetryMiddleware(DatabaseClient.instance);

      (DatabaseClient.instance as any).$on('error', (e: any) => {
        logger.error('Database error:', e);
      });

      (DatabaseClient.instance as any).$on('info', (e: any) => {
        logger.info('Database info:', e.message);
      });

      (DatabaseClient.instance as any).$on('warn', (e: any) => {
        logger.warn('Database warning:', e.message);
      });

      // Sealed columns read as UnreadableString. Before the encryption extension, so every client
      // made from here (the ACL layer's transaction clients too) has it; Prisma applies it after
      // the encryption extension has decrypted.
      DatabaseClient.instance = DatabaseClient.instance.$extends(unreadableReads) as unknown as PrismaClient;
      // Apply zero field encryption extension (public build: pass-through)
      DatabaseClient.instance = DatabaseClient.instance.$extends(encryptionExtension) as unknown as PrismaClient;
      DatabaseClient.instance = DatabaseClient.instance.$extends(auditExtension) as unknown as PrismaClient;
      DatabaseClient.wrappedInstance = withWorkspaceStamp(withAclExtension(DatabaseClient.instance));
    }

    return (DatabaseClient.wrappedInstance ?? DatabaseClient.instance) as unknown as Db;
  }

  static async connect(): Promise<void> {
    if (DatabaseClient.isConnected) {
      return;
    }

    const client = DatabaseClient.getInstance();
    await retryForever(() => client.$connect(), 'prisma.connect');

    DatabaseClient.isConnected = true;
    logger.info('Database connected successfully');

    // Warm the encrypted-fields snapshot so the first query never blocks on, or
    // fails because of, the encryption service. Fails boot loudly if it is unreachable.
    const encryptedFields = await getEncryptionProvider().getEncryptedFieldsConfig();

    // Every column the encryption service encrypts, and every one the Zero mutators treat as
    // unreadable, must be sealed for `db` too, or it would be read as plain text.
    // TEMPORARY: form_entity_values.textValue is unreadable for Zero but not yet sealed for Prisma
    // (@xyne/spec core/columns.ts, SEALED_COLUMNS.FormEntityValues). Remove with that fix.
    const problems = sealedColumnsProblems(encryptedFields).filter((problem) => !problem.includes('form_entity_values.textValue'));
    if (problems.length > 0) {
      throw new Error(`SEALED_COLUMNS (src/database/sealedColumns.ts) is missing columns:\n${problems.join('\n')}`);
    }
  }

  static async disconnect(): Promise<void> {
    if (DatabaseClient.instance && DatabaseClient.isConnected) {
      try {
        await DatabaseClient.instance.$disconnect();
        DatabaseClient.instance = null;
        DatabaseClient.wrappedInstance = null;
        DatabaseClient.isConnected = false;
        logger.info('Database disconnected successfully');
      } catch (error) {
        logger.error('Error disconnecting from database:', error);
        throw error;
      }
    }

    if (DatabaseClient.readReplicaInstance) {
      try {
        await DatabaseClient.readReplicaInstance.$disconnect();
        DatabaseClient.readReplicaInstance = null;
        DatabaseClient.wrappedReplicaInstance = null;
        logger.info('Read replica disconnected successfully');
      } catch (error) {
        logger.error('Error disconnecting from read replica:', error);
        throw error;
      }
    }

    if (DatabaseClient.analyticsQueryBase) {
      try {
        await DatabaseClient.analyticsQueryBase.$disconnect();
        DatabaseClient.analyticsQueryBase = null;
        DatabaseClient.analyticsQueryInstance = null;
        logger.info('Analytics query client disconnected successfully');
      } catch (error) {
        logger.error('Error disconnecting the analytics query client:', error);
        throw error;
      }
    }
  }

  static async healthCheck(): Promise<boolean> {
    try {
      const client = DatabaseClient.getInstance();
      await pingDatabase(client);
      return true;
    } catch (error) {
      logger.error('Database health check failed:', error);
      return false;
    }
  }

  static isConnectionReady(): boolean {
    return DatabaseClient.isConnected;
  }

}

export const db = DatabaseClient.getInstance();
export const readReplicaDb = DatabaseClient.getReadReplicaInstance();
