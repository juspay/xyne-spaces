import type { AuditMethod } from '../types';
import { auditCall } from './auditCall';

/** The ways to audit a call. The "Audit calls" step lists them in this order, and uses the first unless told otherwise. */
export const AUDIT_METHODS: readonly AuditMethod[] = [auditCall];

export const auditMethod = (id: string): AuditMethod | undefined => AUDIT_METHODS.find((method) => method.id === id);
