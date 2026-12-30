import type { Audit, AuditedCallSummary, AuditMoment } from '@/services/clients/callAuditApi';
import { pluralize } from './callAudit.utils';

/** The list of audits: a desk's, or for null, those of the user's uploads. */
export const resultsPath = (deskId?: string | null): string => {
  if (deskId === null) return '/call-audit/results?source=uploads';
  return deskId ? `/call-audit/results?desk=${encodeURIComponent(deskId)}` : '/call-audit/results';
};

export const auditResultPath = (auditId: string): string =>
  `/call-audit/results/${encodeURIComponent(auditId)}`;

/** Which icon a finding gets, and its colour. */
export type Tone = 'waiting' | 'running' | 'broken' | 'clean' | 'failed';
export interface Finding {
  tone: Tone;
  text: string;
}

/** An audit in a few words: how far it is, then what was found. */
export function auditFindings(audit: Audit): Finding[] {
  const { status, callCount, checkedCount, failedCount, brokenCount } = audit;
  if (status === 'failed') return [{ tone: 'failed', text: 'Stopped before any call was checked' }];

  const findings: Finding[] = [];
  if (status === 'running') {
    const doneCount = checkedCount + failedCount;
    findings.push({
      tone: 'running',
      text: doneCount > 0 ? `${doneCount} of ${pluralize(callCount, 'call')} done` : 'Starting',
    });
  }
  if (brokenCount > 0) {
    findings.push({ tone: 'broken', text: `${pluralize(brokenCount, 'call')} with broken rules` });
  } else if (status === 'done' && checkedCount > 0) {
    findings.push({ tone: 'clean', text: 'No broken rules found' });
  }
  if (failedCount > 0) {
    findings.push({
      tone: 'failed',
      text: `${pluralize(failedCount, 'call')} could not be checked`,
    });
  }
  return findings;
}

/** A call in a few words. */
export function callFinding(call: AuditedCallSummary): Finding {
  const { status, brokenRules, uncheckedCount } = call;
  if (status === 'pending') return { tone: 'waiting', text: 'Waiting to be checked' };
  if (status === 'running') return { tone: 'running', text: 'Being checked' };
  if (status === 'failed') return { tone: 'failed', text: 'Could not be checked' };
  if (brokenRules.length > 0) return { tone: 'broken', text: brokenRules.join(', ') };
  // Not simply fine when some of the rules have no answer.
  const left = uncheckedCount > 0 ? `, ${pluralize(uncheckedCount, 'rule')} without an answer` : '';
  return { tone: 'clean', text: `No broken rules found${left}` };
}

/** Which calls the list shows. `key` is what the URL keeps; `tones` are the findings it is for. */
export const CALL_FILTERS = [
  { key: 'all', label: 'All', tones: null },
  { key: 'broken', label: 'Broken rules', tones: ['broken'] },
  { key: 'clean', label: 'No broken rules', tones: ['clean'] },
  { key: 'failed', label: 'Not checked', tones: ['failed'] },
] as const satisfies { key: string; label: string; tones: Tone[] | null }[];
export type CallFilter = (typeof CALL_FILTERS)[number]['key'];

export const callFilterOf = (key: string | null): CallFilter =>
  CALL_FILTERS.find(filter => filter.key === key)?.key ?? 'all';

export function filterCalls(calls: AuditedCallSummary[], key: CallFilter): AuditedCallSummary[] {
  const tones: readonly Tone[] | null | undefined = CALL_FILTERS.find(
    one => one.key === key,
  )?.tones;
  return tones ? calls.filter(call => tones.includes(callFinding(call).tone)) : calls;
}

/** A time in a recording as players show it: 0:07, 12:45, 1:02:03. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

const SPEAKERS = { agent: 'Agent', customer: 'Customer' } as const;

/** What a moment shows: who said what, or that it was only heard. */
export function momentText({ speaker, quote }: Pick<AuditMoment, 'speaker' | 'quote'>): string {
  if (quote) return speaker ? `${SPEAKERS[speaker]}: ${quote}` : quote;
  return speaker ? `Heard in the ${speaker}'s voice` : 'Heard in the recording';
}
