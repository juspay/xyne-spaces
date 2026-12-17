import type { OutboundAccessRule } from '@/outbound-access/types';

/**
 * The access rules, by `accessRule`: one file per rule in this folder, listed here.
 * None yet: the first feature that uses outbound credentials adds its rule, e.g.
 *
 *   import { deskMailbox } from './deskMailbox';
 *   export const outboundAccessRules = { DESK_MAILBOX: deskMailbox };
 *
 * An `accessRule` not listed here is refused.
 */
export const outboundAccessRules: Readonly<Record<string, OutboundAccessRule>> = {};
