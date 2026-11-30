// Sample data for the throwaway T3 Code composer copy. Nothing here is real.

export type ProviderId = 'claude' | 'codex' | 'cursor' | 'grok';

export interface EffortLevel {
  id: string;
  label: string;
  /** Named levels (Max, Ultrathink) show their word instead of the bars. */
  named?: boolean;
}

export interface ModelOption {
  id: string;
  name: string;
  /** Hidden behind "Show more". */
  older?: boolean;
  badge?: string;
}

export interface Provider {
  id: ProviderId;
  name: string;
  accent: string;
  /** Not configured: shown dimmed with a setup link. */
  needsSetup?: boolean;
  models: ModelOption[];
  effort: EffortLevel[];
  defaultEffort: string;
  hasFast: boolean;
}

export const PROVIDERS: Provider[] = [
  {
    id: 'claude',
    name: 'Claude',
    accent: '#D97757',
    models: [
      { id: 'claude-opus-4-7', name: 'Claude Opus 4.7' },
      { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
      { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5' },
      { id: 'claude-opus-4-1', name: 'Claude Opus 4.1', older: true },
      { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', older: true },
    ],
    effort: [
      { id: 'low', label: 'Low' },
      { id: 'medium', label: 'Medium' },
      { id: 'high', label: 'High' },
      { id: 'xhigh', label: 'Extra high' },
      { id: 'max', label: 'Max', named: true },
      { id: 'ultrathink', label: 'Ultrathink', named: true },
    ],
    defaultEffort: 'high',
    hasFast: true,
  },
  {
    id: 'codex',
    name: 'Codex',
    accent: '#10A37F',
    models: [
      { id: 'gpt-5.5-codex', name: 'GPT-5.5 Codex' },
      { id: 'gpt-5.5', name: 'GPT-5.5' },
      { id: 'gpt-5.4-mini', name: 'GPT-5.4 mini' },
      { id: 'gpt-5-codex', name: 'GPT-5 Codex', older: true },
    ],
    effort: [
      { id: 'minimal', label: 'Minimal' },
      { id: 'low', label: 'Low' },
      { id: 'medium', label: 'Medium' },
      { id: 'high', label: 'High' },
    ],
    defaultEffort: 'medium',
    hasFast: true,
  },
  {
    id: 'cursor',
    name: 'Cursor',
    accent: '#6E6E73',
    models: [
      { id: 'cursor-auto', name: 'Auto' },
      { id: 'composer-2', name: 'Composer 2', badge: 'New' },
    ],
    effort: [],
    defaultEffort: '',
    hasFast: false,
  },
  {
    id: 'grok',
    name: 'Grok',
    accent: '#111111',
    needsSetup: true,
    models: [{ id: 'grok-code-fast', name: 'Grok Code Fast' }],
    effort: [],
    defaultEffort: '',
    hasFast: false,
  },
];

export type PermissionId = 'supervised' | 'auto-edits' | 'auto' | 'full-access';

export const PERMISSIONS: Array<{ id: PermissionId; label: string; description: string }> = [
  { id: 'supervised', label: 'Supervised', description: 'Ask before commands and file changes.' },
  {
    id: 'auto-edits',
    label: 'Auto-accept edits',
    description: 'Auto-approve edits, ask before other actions.',
  },
  {
    id: 'auto',
    label: 'Auto',
    description: 'Supported providers approve routine actions; others still ask.',
  },
  {
    id: 'full-access',
    label: 'Full access',
    description: 'Allow commands and edits without prompts.',
  },
];

export const DEFAULT_PERMISSION: PermissionId = 'full-access';

export interface Project {
  name: string;
  path: string;
  branch?: string;
}

export const SAMPLE_PROJECTS: Project[] = [
  { name: 'xyne-spaces', path: '~/Documents/Git/Work/xyne-spaces', branch: 'main' },
  { name: 't3code', path: '~/Documents/Git/Work/t3code', branch: 'main' },
];

export interface Machine {
  id: string;
  name: string;
  kind: 'laptop' | 'server';
  online: boolean;
}

export const MACHINES: Machine[] = [
  { id: 'local', name: 'This Mac', kind: 'laptop', online: true },
  { id: 'devbox', name: 'devbox-01', kind: 'server', online: true },
  { id: 'gpu', name: 'gpu-runner', kind: 'server', online: false },
];

export interface GitRef {
  name: string;
  tags: Array<'current' | 'default' | 'worktree' | 'remote'>;
}

export const SAMPLE_REFS: GitRef[] = [
  { name: 'main', tags: ['current', 'default'] },
  { name: 'feat/t3-composer', tags: ['worktree'] },
  { name: 'fix/local-harness-folder', tags: [] },
  { name: 'chore/composer-playground', tags: [] },
  { name: 'origin/main', tags: ['remote'] },
  { name: 'origin/release-20261126', tags: ['remote'] },
];
