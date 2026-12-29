import type { UnreadableString } from '@xyne/spec';

/** Which side of a two-sided recording the agent is on. */
export const AGENT_SIDES = ['left', 'right'] as const;
export type AgentSide = (typeof AGENT_SIDES)[number];

/** What a recording can be, by the extension of its file. */
export const RECORDING_TYPES = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  webm: 'audio/webm',
  mp4: 'video/mp4',
} as const;
export type RecordingExtension = keyof typeof RECORDING_TYPES;
export const RECORDING_EXTENSIONS = Object.keys(RECORDING_TYPES) as RecordingExtension[];
export const MAX_RECORDING_BYTES = 40 * 1024 * 1024;

/** What "Run audit" sends to the workflows (the event `CALL_AUDIT_REQUESTED`). */
export type CallAuditRequest = {
  deskId: string;
  ruleBookId: string;
  /** What was picked: a desk call by its id, a recording uploaded for the desk as `recording:<id>` (recordings.ts). */
  callIds: string[];
  requestedBy: string;
};

/** The part of the call a rule is about: its start, its end, or anywhere. */
export const RULE_PARTS = ['any', 'start', 'end'] as const;
export type RulePart = (typeof RULE_PARTS)[number];

/** What shows that a rule was broken: the words, how they sound, or both. */
export const RULE_CHECKS = ['transcript', 'audio', 'both'] as const;
export type RuleCheck = (typeof RULE_CHECKS)[number];

/** Whose voice is listened to when a rule is checked in the audio. */
export const RULE_VOICES = ['agent', 'customer', 'both'] as const;
export type RuleVoice = (typeof RULE_VOICES)[number];

/** How a rule is checked. Sorted from its text when its rule book is saved (sortRules.ts). */
export interface RuleTags {
  part: RulePart;
  checkedIn: RuleCheck;
  voice: RuleVoice;
}

/** A rule as a method gets it. Its text is sealed: it only leaves through sendExternal. */
export interface AuditRule extends RuleTags {
  id: string;
  name: string;
  content: UnreadableString;
}

/** The statuses of an audit that is not `done` or `failed` yet. */
export const UNFINISHED = ['pending', 'running'];

/** One call to check. */
export interface AuditInput {
  workspaceId: string;
  /** The recording as it was uploaded. */
  audio: Buffer;
  agentSide: AgentSide;
  rules: readonly AuditRule[];
}

/** `unchecked`: the method could not tell. */
export type RuleResult = 'broken' | 'not_broken' | 'unchecked';

/** A place in the call that shows a rule was broken, in seconds from its start. */
export interface AuditMoment {
  startSeconds: number;
  endSeconds: number;
  /** Null for a silence, or when it isn't known who speaks. */
  speaker: 'agent' | 'customer' | null;
  /** What was said there; null when it was only heard in the audio. */
  quote: string | null;
}

export interface RuleFinding {
  ruleId: string;
  result: RuleResult;
  /** That the rule was broken, 0 to 1; null when it wasn't. */
  probability: number | null;
  moments: AuditMoment[];
}

/**
 * One way to check a call against rules. To add one: write it in `methods/`, then list it in
 * `methods/index.ts`. The workflow step then offers it, and nothing else changes.
 */
export interface AuditMethod {
  /** Saved in workflows and audits: never change it once used. */
  id: string;
  name: string;
  description: string;
  /** Why it can't be used now (a setting is missing), or null when it can. */
  unavailable(): string | null;
  /** The recordings it can take. */
  recordings: { extensions: readonly string[]; maxBytes: number };
  /** One finding per rule at most; a rule without one counts as unchecked. Throws when it failed for all of them. */
  check(input: AuditInput): Promise<RuleFinding[]>;
}

/** A failure that trying again won't fix. Its message is shown to the user. */
export class PermanentAuditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentAuditError';
  }
}
