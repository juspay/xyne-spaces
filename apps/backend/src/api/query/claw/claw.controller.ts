import { api } from '@xyne/shared';
import type { Prisma } from '@prisma/client';
import { ACLFactory } from '@/database/acl';
import { readReplicaDb } from '@/database/client';
import { isWorkspaceScopedModel } from '@/database/tenant/acl-extension';
import { ContractError, controller } from '@/framework/api';
import { translateQueryAST, validateQueryAST } from '@/services/pythonQuery';
import { logger } from '@/utils/logger';

// ─── Read queries for Claw (/query/claw): claw's MCP and the dashboard's React artifacts ──
// The answer's rows hold stored content: a call through the transit proxy runs with DEK
// passthrough and gets the answer re-encrypted for the proxy (encryptAnswer).

/** POST /query/claw: a checked read query (QueryAST) on the read replica, with the caller's ACL and workspace. */
export const runClawQuery = controller(
  api.query.claw.run,
  {
    encryptAnswer: true,
    invalidRequest: () => new ContractError(400, { error: 'Invalid query format: expected an object' }),
  },
  async ({ body, user }) => {
    const startTime = Date.now();
    try {
      if (!readReplicaDb) throw new ContractError(503, { error: 'Read replica not available' });

      const userId = user?.id;
      const workspaceId = user?.workspaceId;
      if (!userId || !workspaceId) throw new ContractError(401, { error: 'Unauthorized' });

      const validationResult = validateQueryAST(body);
      if (!validationResult.valid || !validationResult.ast) {
        logger.warn('Invalid query AST received', { userId, error: validationResult.error, body });
        throw new ContractError(400, { error: validationResult.error ?? 'Invalid query' });
      }
      const ast = validationResult.ast;

      const translated = translateQueryAST(ast);

      // Apply ACLs. Include memberId/orgRole so the org / org_member / workspace ACLs (which
      // scope by org membership and fail closed when memberId is absent) resolve correctly —
      // matching the context built in acl-extension.ts.
      const aclContext = {
        userId,
        workspaceId,
        memberId: user?.memberId,
        orgRole: user?.orgRole,
        role: user?.role,
      };
      const acl = ACLFactory.getACL(
        translated.modelName as Uncapitalize<Prisma.ModelName>,
        aclContext,
        readReplicaDb,
      );
      const whereWithAcl = await acl.applyToWhere(translated.args.where as Record<string, unknown>);

      // Tenant backstop: scope reads to the caller's workspace (also enforced by the Prisma
      // ACL extension on readReplicaDb; explicit here so it doesn't depend on it).
      const scopedWhere =
        workspaceId && isWorkspaceScopedModel(translated.modelName)
          ? (whereWithAcl && Object.keys(whereWithAcl).length
              ? { AND: [whereWithAcl, { workspaceId }] }
              : { workspaceId })
          : whereWithAcl;

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const model = (readReplicaDb as any)[translated.modelName];

      if (!model || typeof model !== 'object') {
        logger.error(`Model not found in Prisma client: ${translated.modelName}`);
        throw new ContractError(400, { error: `Model "${ast.model}" not found` });
      }

      let result: unknown;

      if (translated.operation === 'count') {
        result = await model.count({
          where: scopedWhere,
        });
      } else {
        result = await model.findMany({
          ...translated.args,
          where: scopedWhere,
        });
      }

      logger.info('Python query executed', {
        userId,
        model: ast.model,
        operation: translated.operation,
        resultCount: Array.isArray(result) ? result.length : 1,
        duration: Date.now() - startTime,
      });

      return { data: result };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Python query failed', {
        error: error,
        stack: error instanceof Error ? error.stack : undefined,
        body,
        duration: Date.now() - startTime,
      });
      throw new ContractError(500, {
        error: 'Query execution failed',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  },
);
