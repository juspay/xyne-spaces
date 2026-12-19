import type { UnreadableString } from '@xyne/spec';
import type { EmailMetadata } from '@/types/classification';

/**
 * What a question is about: text, a sealed value (a desk's prompt, a message), or a JSON object
 * whose string values may be sealed values (each a whole value: the egress gateway opens only
 * those). Sealed state leaves the backend only through sendExternal / chatCompletion.
 */
export type DecisionState = string | UnreadableString | Record<string, unknown>;

/** A question's instructions: plain, or a sealed prompt someone wrote (a desk's classification prompt). */
export type DecisionInstructions = string | UnreadableString;

/** A yes/no question. */
export interface YesNoQuestion {
  type: 'noul';
  instructions: DecisionInstructions;
  criteria?: { true?: string; false?: string };
}

/** Pick one of up to 255 options, each keyed by id and described in plain words. */
export interface ChoiceQuestion {
  type: 'choice';
  instructions: DecisionInstructions;
  criteria: Record<string, string>;
}

/** Where the state falls on ordered levels, lowest first (`criteria[0]` is the lowest). */
export interface ScoreQuestion {
  type: 'score';
  instructions: DecisionInstructions;
  criteria: string[];
}

/** A typed question any engine answers: yes/no, choice, or score. */
export type DecisionQuestion = YesNoQuestion | ChoiceQuestion | ScoreQuestion;

/** An engine's answer to a DecisionQuestion, in the same shape whichever engine gave it. */
export type DecisionAnswer =
  | { type: 'noul'; noul: number }
  | {
      type: 'choice';
      choice: string;
      /** Probability per option id. */
      probabilities: Record<string, number>;
      /** The engine's confidence in `choice`, when it gave one. */
      confidence?: number;
    }
  | {
      type: 'score';
      /** 0 at the lowest level, 1 at the highest. */
      score: number;
      /** Index into `criteria` of the most likely level. */
      level: number;
      /** The engine's confidence in `level`, when it gave one. */
      confidence?: number;
    };

/** Where a classifier request goes. */
export interface ClassifierTarget {
  url: string;
  apiKey: string;
  model: string;
}

/** Why an engine came back empty; a caller cancelling it is not a failure. */
export type AskFailure =
  | { kind: 'timeout' }
  | { kind: 'network' }
  | { kind: 'status'; status: number }
  | { kind: 'unusable' };

export const DECISION_ENGINES = ['xor', 'jev', 'llm'] as const;
export type DecisionEngine = (typeof DECISION_ENGINES)[number];
/** The engines that take typed questions over the Jev wire format. */
export type ClassifierEngine = Exclude<DecisionEngine, 'llm'>;

/** Decided through `decide()`: the feature's own LLM prompt, or the configured engine when its CAC switch is on. */
export type TaskFeature = 'email_category' | 'email_priority';

/** Typed questions answered by the configured engine through `askDecision()`. */
export type QuestionFeature =
  | 'search_intent'
  | 'related_context_gate'
  | 'related_context_verdict'
  | 'discussion_title'
  | 'assistant_route'
  | 'ticket_duplicate'
  | 'desk_tags'
  | 'radar_dedup'
  | 'automation_step'
  | 'summary_template'
  | 'ticket_fields'
  | 'agent_proactivity';

export type DecisionFeature = TaskFeature | QuestionFeature;

/**
 * answered: a usable answer. abstained: a reply without one. failed: no reply (timeout,
 * network, error status, LLM threw). unavailable: not configured, or the task can't be put to it.
 */
export type RunOutcome = 'answered' | 'abstained' | 'failed' | 'unavailable';

export interface EngineRun<T> {
  engine: DecisionEngine;
  outcome: RunOutcome;
  answer: T | null;
  latencyMs: number;
  model?: string;
  promptTokens?: number;
  completionTokens?: number;
  /** How sure a classifier engine was, 0.5 to 1; the LLM gives none. */
  confidence?: number;
  /** What the LLM threw; rethrown when it was the live answer. Never persisted. */
  error?: unknown;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
}

export interface LlmReply<T> {
  answer: T | null;
  model: string;
  usage?: TokenUsage;
}

/** One engine's answer as compared with the others'. */
export interface ComparedAnswer {
  engine: DecisionEngine;
  /** Null when the engine gave no answer. */
  label: string | null;
  confidence?: number;
  model?: string;
}

/** What XOR and Jev are asked: the same content the LLM gets, as typed questions. */
export interface TaskQuestion {
  state: string | UnreadableString;
  questions: Record<string, DecisionQuestion>;
  /** The workspace whose keys the sealed state or instructions are under (required when they hold one). */
  workspaceId?: string;
}

/**
 * What a task is built from. The evaluation worker rebuilds it from what goes through Redis,
 * plain data only: a sealed subject / body does not go, the worker reads them again by `emailId`.
 */
export interface TaskInput {
  channelId: string;
  /** The email classified; absent for a sample email (the preview). */
  emailId?: string;
  emailSubject: string | UnreadableString;
  emailBody: string | UnreadableString;
  emailMetadata?: EmailMetadata;
  modelName: string;
}

/** One decision, described once so every engine gets exactly the same input. */
export interface DecisionTask<T> {
  feature: TaskFeature;
  input: TaskInput;
  /** Null when the task can't be put as typed questions; the task's own LLM still answers live. */
  question: TaskQuestion | null;
  readAnswers(answers: Record<string, DecisionAnswer>, engine: DecisionEngine): T | null;
  /** May throw; the throw is the run's failure. */
  askLlm(): Promise<LlmReply<T>>;
  /** Stable form of an answer, compared across engines and with the human's. */
  toLabel(answer: T): string;
}
