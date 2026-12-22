import { PrismaClient } from '@prisma/client';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { retryForever } from '@/utils/retry';
import { installPrismaRetryMiddleware } from './retryMiddleware';
import { setupUserSessionLogging } from './middleware/userSessionLogging';
import { encryptionExtension } from '@/database/prisma-encryption-extension';
import { auditExtension } from '@/database/audit-extension';
import { getEncryptionProvider } from '@/services/encryption/provider';
import { scopeSigningKey } from '@/services/encryption/scopeToken';
import { setupMessageMetadataSync } from './middleware/messageMetadataSync';
import { withAclExtension } from './tenant/acl-extension';
import { withWorkspaceStamp } from './tenant/stamp';
import { withQueryMetrics } from './tenant/queryMetrics';
import { setupTicketActivityChannelSync } from './middleware/ticketActivityChannelSync';
import { setupTicketCreatedActivity } from './middleware/ticketCreatedActivity';
import { setupUserVespaSync } from './middleware/userVespaSync';
import { setupEnumTextValidation } from './middleware/enumTextValidation';
import { pingDatabase } from '@/bypassAcl/healthServices';
import type { Db } from './db';
import { installUnreadableWrites, unreadableReads } from './unreadableLayer';

export class DatabaseClient {
  private static instance: PrismaClient | null = null;
  private static wrappedInstance: PrismaClient | null = null;
  private static readReplicaInstance: PrismaClient | null = null;
  private static wrappedReplicaInstance: PrismaClient | null = null;
  private static isConnected = false;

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
      DatabaseClient.wrappedReplicaInstance = withWorkspaceStamp(withAclExtension(withQueryMetrics(replicaWithReads)));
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
      DatabaseClient.wrappedInstance = withWorkspaceStamp(withAclExtension(withQueryMetrics(DatabaseClient.instance)));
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
    await getEncryptionProvider().getEncryptedFieldsConfig();
    // Same for the client manifests' REQUEST rules, which gate every typed route (framework/api.ts):
    // with encryption on, boot fails loudly if the encryption service is unreachable.
    await getEncryptionProvider().getRequestRules();
    // Encrypted at rest means clients read through their transit keys: an encryption service that
    // does not hand them out (no transit keys, or ENABLE_DB_ENCRYPTION off there) stops boot.
    // Every call to the encryption service carries a scope token this key signs (services/encryption/scopeToken.ts).
    if (config.enc.enableDbEncryption && !scopeSigningKey()) {
      throw new Error('ENABLE_DB_ENCRYPTION is on, but ENC_SCOPE_SIGNING_KEY is not set');
    }
    if (config.enc.enableDbEncryption && !(await getEncryptionProvider().getClientConfig()).apiClientEncryptionEnabled) {
      throw new Error('ENABLE_DB_ENCRYPTION is on, but the encryption service gives clients no transit keys (TRANSIT_SERVER_KEYS, or its ENABLE_DB_ENCRYPTION)');
    }

    // DISABLED for now: the boot check that every column the encryption service encrypts, and
    // every one the Zero mutators treat as unreadable, is sealed for `db` too
    // (unreadableColumnsProblems in ./sealedColumns). Re-enable by restoring:
    //   const problems = unreadableColumnsProblems(encryptedFields).filter((problem) => !problem.includes('form_entity_values.textValue'));
    //   if (problems.length > 0) {
    //     throw new Error(`SEALED_COLUMNS (src/database/sealedColumns.ts) is missing columns:\n${problems.join('\n')}`);
    //   }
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
