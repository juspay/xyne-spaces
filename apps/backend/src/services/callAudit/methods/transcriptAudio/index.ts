import { isEngineConfigured } from '@/services/decision/targets';
import { logger } from '@/utils/logger';
import { decode } from '../../audio';
import { studioUnavailable } from '../../decisionStudio';
import { callIn, checkAgentSpeaks } from '../../turns';
import { MAX_RECORDING_BYTES, PermanentAuditError, RECORDING_EXTENSIONS, type AuditInput, type AuditMethod, type AuditMoment, type AuditRule, type RuleFinding } from '../../types';
import { listenToCall } from './listen';
import { readCall, type Flag } from './read';
import { UNCLEAR, transcriptOf, type Line } from './transcript';

/**
 * Transcript + Decision Studio. Each rule is checked where it was sorted to: in the words, which the
 * XOR model reads in a transcript, in how they sound, which Voice Decision Studio hears, or in both.
 */

const MAX_MINUTES = 30;

/** The places both checks found, in call order. One found by both is a single place. */
function momentsOf(heard: readonly Flag[], read: readonly Flag[]): AuditMoment[] {
  const moments = heard.map(({ moment }) => ({ ...moment }));
  for (const { moment } of read) {
    const same = moments.find((one) => one.quote === null && one.startSeconds < moment.endSeconds && one.endSeconds > moment.startSeconds);
    if (same) same.quote = moment.quote;
    else moments.push(moment);
  }
  return moments.sort((a, b) => a.startSeconds - b.startSeconds);
}

async function check({ workspaceId, audio, agentSide, rules }: AuditInput): Promise<RuleFinding[]> {
  const call = await callIn(await decode(audio, MAX_MINUTES), agentSide);
  checkAgentSpeaks(call);

  // Made once, for both checks.
  let made: Promise<Line[]> | undefined;
  const transcript = () => (made ??= transcriptOf(call));

  const read: Flag[] = [];
  const heard: Flag[] = [];
  const unchecked = new Set<string>();
  /** A check that fails leaves its rules unchecked, and the other check goes on. */
  const run = async (name: 'transcript' | 'audio', fn: (rules: AuditRule[]) => Promise<void>): Promise<void> => {
    const asked = rules.filter(({ checkedIn }) => checkedIn === name || checkedIn === 'both');
    if (asked.length === 0) return;
    try {
      await fn(asked);
    } catch (error) {
      if (error instanceof PermanentAuditError) throw error;
      logger.warn(`[CALL-AUDIT] the ${name} could not be checked: ${error instanceof Error ? error.message : 'unknown'}`);
      for (const { id } of asked) unchecked.add(id);
    }
  };
  await Promise.all([
    run('transcript', async (asked) => {
      const lines = await transcript();
      if (lines.every(({ text }) => text === UNCLEAR)) throw new Error('no words were understood');
      read.push(...(await readCall(lines, call.seconds, asked, workspaceId)));
    }),
    run('audio', (asked) => listenToCall(call, asked, transcript, (flag) => heard.push(flag))),
  ]);

  const findings = rules.map(({ id: ruleId }): RuleFinding => {
    const own = ({ ruleId: id }: Flag) => id === ruleId;
    const flags = [...heard, ...read].filter(own);
    if (flags.length === 0) return { ruleId, result: unchecked.has(ruleId) ? 'unchecked' : 'not_broken', probability: null, moments: [] };
    return {
      ruleId,
      result: 'broken',
      probability: Math.max(...flags.map(({ probability }) => probability)),
      moments: momentsOf(heard.filter(own), read.filter(own)),
    };
  });
  if (findings.every(({ result }) => result === 'unchecked')) throw new Error('None of the rules could be checked');
  return findings;
}

export const transcriptAudio: AuditMethod = {
  id: 'transcript-audio',
  name: 'Transcript + Decision Studio',
  description: 'XOR reads the transcript, and Decision Studio listens to how the agent sounds',
  unavailable: () => studioUnavailable() ?? (isEngineConfigured('xor', { customerContent: true }) ? null : 'XOR_URL and XOR_API_KEY are not set'),
  recordings: { extensions: RECORDING_EXTENSIONS, maxBytes: MAX_RECORDING_BYTES },
  check,
};
