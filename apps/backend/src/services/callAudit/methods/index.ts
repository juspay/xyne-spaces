import type { AuditMethod } from '../types';
import { auditCall } from './auditCall';
import { transcriptAudio } from './transcriptAudio';

/** The ways to audit a call. The workflow steps list them in this order, and use the first unless told otherwise. */
export const AUDIT_METHODS: readonly AuditMethod[] = [auditCall, transcriptAudio];

export const auditMethod = (id: string): AuditMethod | undefined => AUDIT_METHODS.find((method) => method.id === id);
