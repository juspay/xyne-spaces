import { isTwoSided, mixOf, round2, secondsOf, type Channels, type Region } from './audio';
import { speechIn } from './speech';
import { PermanentAuditError, type AgentSide, type RuleVoice } from './types';

/** One person speaking. `unknown` when both people are on one track. */
export interface Turn {
  start: number;
  end: number;
  speaker: 'agent' | 'customer' | 'unknown';
}

/** A call ready to be checked. */
export interface Call {
  seconds: number;
  /** In call order. */
  turns: Turn[];
  /** What is sent to hear each voice: their own channel when they have one, else both together. */
  tracks: Record<RuleVoice, Int16Array>;
}

const MIN_TURN = 0.6;
const MAX_TURN = 10;

/**
 * Speech regions as turns. They are split at pauses longer than usual in this call (1.4 times the
 * median, 0.2 to 0.5 seconds), and a turn that is still too long at its longest pause.
 */
export function turnsIn(regions: readonly Region[]): Region[] {
  const pauses = regions.slice(1).map(([start], i) => start - regions[i]![1]);
  const real = pauses.filter((pause) => pause >= 0.12).sort((a, b) => a - b);
  const median = real[Math.floor(real.length / 2)];
  const longest = median === undefined ? 0.5 : Math.min(0.5, Math.max(0.2, median * 1.4));

  const groups: Region[][] = [];
  regions.forEach((region, i) => {
    if (i === 0 || pauses[i - 1]! > longest) groups.push([region]);
    else groups.at(-1)!.push(region);
  });
  return groups
    .flatMap(cutLong)
    .map((group): Region => [round2(group[0]![0]), round2(group.at(-1)![1])])
    .filter(([start, end]) => end - start >= MIN_TURN);
}

function cutLong(group: Region[]): Region[][] {
  if (group.length < 2 || group.at(-1)![1] - group[0]![0] <= MAX_TURN) return [group];
  const pauses = group.slice(1).map(([start], i) => start - group[i]![1]);
  const widest = Math.max(...pauses);
  if (widest < 0.1) return [group];
  const at = pauses.indexOf(widest) + 1;
  return [...cutLong(group.slice(0, at)), ...cutLong(group.slice(at))];
}

/** Who speaks when. With a channel for each person that is known; on one track it isn't. */
export async function callIn(channels: Channels, agentSide: AgentSide): Promise<Call> {
  const seconds = secondsOf(channels);
  const both = mixOf(channels);
  const find = async (samples: Int16Array, speaker: Turn['speaker']): Promise<Turn[]> =>
    turnsIn(await speechIn(samples)).map(([start, end]) => ({ start, end, speaker }));

  if (!isTwoSided(channels)) {
    return { seconds, turns: await find(both, 'unknown'), tracks: { agent: both, customer: both, both } };
  }
  const who = agentSide === 'left' ? (['agent', 'customer'] as const) : (['customer', 'agent'] as const);
  const turns = [...(await find(channels[0]!, who[0])), ...(await find(channels[1]!, who[1]))].sort((a, b) => a.start - b.start);
  const trackOf = (speaker: 'agent' | 'customer') => (turns.some((turn) => turn.speaker === speaker) ? channels[who.indexOf(speaker)]! : both);
  return { seconds, turns, tracks: { agent: trackOf('agent'), customer: trackOf('customer'), both } };
}

/** Whether both people are on one track, so who speaks isn't known. */
export const isOnOneTrack = ({ turns }: Call): boolean => turns.some(({ speaker }) => speaker === 'unknown');

/** Refuses a call in which only the customer speaks. */
export function checkAgentSpeaks({ turns }: Call): void {
  if (turns.every(({ speaker }) => speaker === 'customer')) {
    throw new PermanentAuditError('No agent speech was found in this call. Check which side the agent is on.');
  }
}
