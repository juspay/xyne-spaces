import { parseCallMetadata } from './call-card';
import { parseJsonRecord } from './json-record';

type SystemRowFacts = {
  rowKind: string;
  hasRecordingPreview: boolean;
  /** A ticket's activity notice, which keeps the classic activity line. */
  isTicketActivity: boolean;
  /** Whether the message is a classic flow card; only its conversation knows. */
  isFlowJson: boolean;
  /** The message's raw metadata JSON. */
  metadata: string | null | undefined;
};

/**
 * How the flat layout draws a system row: a call as
 * its card, any other notice as a centred event line (Figma Widgets "Calls"
 * and "System messages"). Null keeps the classic row, for a recording, a flow
 * card, ticket activity, and the "not in this channel" notice, whose Add /
 * Do nothing actions only the classic row has.
 */
export function systemRowKind(facts: SystemRowFacts): 'call' | 'event' | null {
  if (
    facts.rowKind !== 'SYSTEM' ||
    facts.hasRecordingPreview ||
    facts.isTicketActivity ||
    facts.isFlowJson
  ) {
    return null;
  }
  if (parseCallMetadata(facts.metadata)) return 'call';
  if (hasSubtype(facts.metadata, 'user_not_in_channel')) return null;
  return 'event';
}

function hasSubtype(metadata: string | null | undefined, subtype: string): boolean {
  return parseJsonRecord(metadata)?.['messageSubtype'] === subtype;
}
