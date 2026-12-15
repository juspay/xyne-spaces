import { metrics } from '@opentelemetry/api';
import type { Counter, MeterProvider } from '@opentelemetry/api';
import { config } from '@/config/env';

/** Why a query ran with no ACL filter or check. */
export type AclNotAttachedReason =
  | 'system'
  | 'no_context'
  | 'no_workspace'
  | 'no_workspace_column'
  | 'table_opted_out'
  | 'unchecked_operation'
  | 'raw_sql';

let _aclNotAttached: { provider: MeterProvider; counter: Counter } | null = null;

/** Made again if the provider changes: a counter made before telemetry starts would never record. */
export function getAclNotAttached(): Counter {
  const provider = metrics.getMeterProvider();
  if (_aclNotAttached?.provider !== provider) {
    _aclNotAttached = {
      provider,
      counter: provider.getMeter(config.otel.serviceName).createCounter('acl_not_attached_total', {
        description: 'Database queries that ran with no ACL filter or check',
        unit: '1',
      }),
    };
  }
  return _aclNotAttached.counter;
}

/** `transaction` is the name of the one the query ran in, `none` outside one. Never throws. */
export function recordAclNotAttached(labels: {
  table: string;
  operation: string;
  reason: AclNotAttachedReason;
  transaction: string;
}): void {
  try {
    getAclNotAttached().add(1, labels);
  } catch {
    // A metric must not fail the query it counts.
  }
}

let _dbQuery: { provider: MeterProvider; counter: Counter } | null = null;

/** db_query_total{site, category}: every query, by where it is written and the ACL scoping applied. */
export function getDbQueryCounter(): Counter {
  const provider = metrics.getMeterProvider();
  if (_dbQuery?.provider !== provider) {
    _dbQuery = {
      provider,
      counter: provider.getMeter(config.otel.serviceName).createCounter('db_query_total', {
        description: 'Database queries, by call site and the ACL scoping applied',
        unit: '1',
      }),
    };
  }
  return _dbQuery.counter;
}

/** Never throws. */
export function recordDbQuery(labels: { site: string; category: string }): void {
  try {
    getDbQueryCounter().add(1, labels);
  } catch {
    // A metric must not fail the query it counts.
  }
}
