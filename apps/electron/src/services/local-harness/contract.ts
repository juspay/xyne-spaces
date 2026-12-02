
export type LocalHarnessProvider = 'claude-code' | 'codex-cli';

export const LOCAL_HARNESS_PROVIDERS: readonly LocalHarnessProvider[] = ['claude-code', 'codex-cli'];

export const LOCAL_HARNESS_PROTOCOL_VERSION = 1;

export type LocalHarnessPermissionMode = 'plan' | 'approval-required' | 'auto-accept-edits' | 'auto' | 'full-access';

export function isLocalHarnessPermissionMode(v: unknown): v is LocalHarnessPermissionMode {
  return v === 'plan' || v === 'approval-required' || v === 'auto-accept-edits' || v === 'auto' || v === 'full-access';
}

export const PLAN_MODE_NOTE =
  'Plan mode is on. Research the code you need, then reply with a short, numbered plan of the changes you would make: ' +
  'the files, what changes in each, and how you will check it works. Do not edit, create or delete files, and run only ' +
  'commands that change nothing. End by asking the user to approve the plan; the build happens in the next turn.';

export function planModeNote(mode: unknown): string {
  return mode === 'plan' ? PLAN_MODE_NOTE : '';
}

export const LOCAL_HARNESS_SAFE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

export interface LocalHarnessInstallation {
  provider: LocalHarnessProvider;
  binaryPath: string;
  version: string;
  authenticated: boolean;
  // Whether the user connected THIS harness on THIS device. Each harness pairs
  // independently, so Claude Code can be on while Codex CLI stays off.
  enabled?: boolean;
  // Models the CLI offers the signed-in account, read from its own model cache.
  models?: LocalHarnessModel[];
  features?: string[];
}

export const LOCAL_HARNESS_FEATURES = ['permission-mode', 'cli-approvals', 'worktree', 'branch-switch', 'plan-mode'];

export interface LocalHarnessModel {
  id: string;
  name: string;
  description?: string;
  legacy?: boolean;
}

export const LOCAL_HARNESS_MAX_MODELS = 50;

export interface LocalHarnessDeviceRegistration {
  protocolVersion: number;
  deviceName: string;
  platform: string;
  installations: LocalHarnessInstallation[];
}

export interface LocalHarnessRunEnvelope {
  protocolVersion: number;
  runId: string;
  sessionId: string;
  conversationId: string;
  provider: LocalHarnessProvider;
  model: string | null;
  agentSlug: string;
  agentName: string;
  systemPrompt: string;
  task: string;
  context: string | null;
  timeoutMs: number;
  resumeSessionId?: string | null;
  permissionMode?: LocalHarnessPermissionMode;
  allowedTools?: string[];
  attachments?: Array<{
    id: string;
    fileName: string;
    mimeType: string;
  }>;
  localSandbox?: LocalHarnessSandboxSpec | null;
  workspace?: LocalHarnessWorkspaceSpec | null;
}

export interface LocalHarnessWorkspaceSpec {
  path: string;
  name: string;
  branch?: string;
  mode?: 'checkout' | 'worktree';
  baseBranch?: string;
  worktreeBranch?: string;
  startFromRemote?: boolean;
}

export interface LocalHarnessWorkspaceDiff {
  branch: string;
  changedFiles: number;
  stat: string;
  patch: string;
}

export interface LocalHarnessSandboxSkill {
  name: string;
  content: string;
}

export interface LocalHarnessSandboxSpec {
  command: string;
  instruction: string;
  skills: LocalHarnessSandboxSkill[];
  container?: boolean;
}

export type LocalHarnessPollResult =
  | { status: 'idle' }
  | { status: 'run'; run: LocalHarnessRunEnvelope };

export interface LocalHarnessToolSpec {
  name: string;
  serverType: string;
  toolName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  write: boolean;
  local?: boolean;
}

export interface LocalHarnessToolCallResponse {
  ok: boolean;
  content: string;
}

export type LocalHarnessProgressEvent =
  | { kind: 'text'; delta: string }
  | {
      kind: 'tool';
      toolName: string;
      toolCallId?: string;
      args?: Record<string, unknown>;
      result?: string;
      status?: 'running' | 'completed' | 'error';
      durationMs?: number;
    }
  | { kind: 'status'; label: string }
  | { kind: 'reasoning'; delta: string };

export type LocalHarnessRunStatus = 'done' | 'failed' | 'cancelled';

export interface LocalHarnessRunResult {
  status: LocalHarnessRunStatus;
  text: string;
  toolsUsed?: string[];
  tokenUsage?: { input?: number; output?: number };
  effectiveModel?: string;
  error?: string;
  harnessSessionId?: string;
  interrupted?: boolean;
  workspaceDiff?: LocalHarnessWorkspaceDiff;
}

export interface LocalHarnessStatus {
  supported: boolean;
  connected: boolean;
  deviceId: string | null;
  deviceName: string;
  platform: string;
  installations: LocalHarnessInstallation[];
  lastError: string | null;
  activeRuns?: number;
  containerRuntime?: { available: boolean; reason?: string };
  computerConnected?: boolean;
}
