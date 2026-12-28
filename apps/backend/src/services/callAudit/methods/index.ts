import type { AuditMethod } from '../types';
import { transcriptAudio } from './transcriptAudio';

/** The ways to audit a call. The "Audit call" workflow step lists them in this order. */
export const AUDIT_METHODS: readonly AuditMethod[] = [transcriptAudio];

export const auditMethod = (id: string): AuditMethod | undefined => AUDIT_METHODS.find((method) => method.id === id);
