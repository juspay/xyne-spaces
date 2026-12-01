import { describe, expect, it, vi } from 'vitest';

vi.mock('electron-log/main', () => ({ default: { info: vi.fn(), warn: vi.fn() } }));

import { buildClaudeCodeArgs, claudePermissionMode } from './claudeCode';
import { codexSandboxMode } from './codexCli';

describe('claude code permission mode', () => {
  it('keeps the old behaviour when no mode is sent', () => {
    expect(claudePermissionMode(undefined, true)).toBe('acceptEdits');
    expect(claudePermissionMode(undefined, false)).toBe('default');
  });

  it('maps each picker mode on a writable run', () => {
    expect(claudePermissionMode('approval-required', true)).toBe('default');
    expect(claudePermissionMode('auto-accept-edits', true)).toBe('acceptEdits');
    expect(claudePermissionMode('auto', true)).toBe('auto');
    expect(claudePermissionMode('full-access', true)).toBe('bypassPermissions');
    expect(claudePermissionMode('plan', true)).toBe('plan');
  });

  it('never loosens a run that cannot write', () => {
    expect(claudePermissionMode('full-access', false)).toBe('default');
    expect(claudePermissionMode('auto', false)).toBe('default');
  });

  it('ignores unknown values', () => {
    expect(claudePermissionMode('bypassPermissions', true)).toBe('acceptEdits');
    expect(claudePermissionMode(7, true)).toBe('acceptEdits');
  });

  it('passes the mode to the CLI', () => {
    const args = buildClaudeCodeArgs({
      systemPrompt: 'sys',
      mcpConfigPath: '/tmp/mcp.json',
      mcpServerName: 'xyne',
      tools: 'Read',
      permissionMode: 'auto',
    });
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('auto');
  });
});

describe('codex sandbox mode', () => {
  it('keeps the old behaviour when no mode is sent', () => {
    expect(codexSandboxMode(undefined, true)).toBe('workspace-write');
    expect(codexSandboxMode(undefined, false)).toBe('read-only');
  });

  it('maps each picker mode on a writable run', () => {
    expect(codexSandboxMode('approval-required', true)).toBe('read-only');
    expect(codexSandboxMode('auto-accept-edits', true)).toBe('workspace-write');
    expect(codexSandboxMode('auto', true)).toBe('workspace-write');
    expect(codexSandboxMode('full-access', true)).toBe('danger-full-access');
    expect(codexSandboxMode('plan', true)).toBe('read-only');
  });

  it('never loosens a run that cannot write', () => {
    expect(codexSandboxMode('full-access', false)).toBe('read-only');
  });
});

describe('claude code allow rules', () => {
  it('keeps exact tool rules and drops anything malformed', async () => {
    const { safeAllowRules } = await import('./claudeCode');
    expect(
      safeAllowRules([
        'Bash(git status --short)',
        'Edit(//Users/me/repo/a.ts)',
        'Read',
        'Bash(rm -rf /\nsecond)',
        'Bash(rm -rf build:*)',
        'Bash(ls *.ts)',
        'Edit(//Users/me/repo/**)',
        'not a rule',
        42,
      ]),
    ).toEqual(['Bash(git status --short)', 'Edit(//Users/me/repo/a.ts)', 'Read']);
    expect(safeAllowRules(undefined)).toEqual([]);
  });

  it('adds the rules and the prompt tool to the CLI flags, except in bypass', () => {
    const args = buildClaudeCodeArgs({
      systemPrompt: 'sys',
      mcpConfigPath: '/tmp/mcp.json',
      mcpServerName: 'xyne',
      tools: 'Bash',
      permissionMode: 'acceptEdits',
      allowRules: ['Bash(git status)'],
      permissionPromptTool: 'mcp__xyne__xyne_permission_prompt',
    });
    const allowed = args.indexOf('--allowedTools');
    expect(args.slice(allowed + 1, allowed + 3)).toEqual(['mcp__xyne', 'Bash(git status)']);
    expect(args[args.indexOf('--permission-prompt-tool') + 1]).toBe('mcp__xyne__xyne_permission_prompt');
    const bypass = buildClaudeCodeArgs({
      systemPrompt: 'sys',
      mcpConfigPath: '/tmp/mcp.json',
      mcpServerName: 'xyne',
      tools: 'Bash',
      permissionMode: 'bypassPermissions',
      permissionPromptTool: 'mcp__xyne__xyne_permission_prompt',
    });
    expect(bypass).not.toContain('--permission-prompt-tool');
  });
});

describe('plan mode', () => {
  it('asks for a plan only in plan mode', async () => {
    const { planModeNote } = await import('../contract');
    expect(planModeNote('plan')).toMatch(/numbered plan/);
    expect(planModeNote('auto-accept-edits')).toBe('');
    expect(planModeNote(undefined)).toBe('');
  });

  it('runs Claude Code in its own plan mode', () => {
    const args = buildClaudeCodeArgs({
      systemPrompt: 'sys',
      mcpConfigPath: '/tmp/mcp.json',
      mcpServerName: 'xyne',
      tools: 'Read',
      permissionMode: claudePermissionMode('plan', true),
      permissionPromptTool: 'mcp__xyne__xyne_permission_prompt',
    });
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('plan');
    expect(args).toContain('--permission-prompt-tool');
  });
});
