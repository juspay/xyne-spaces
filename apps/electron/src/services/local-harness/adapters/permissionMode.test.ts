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
  });

  it('never loosens a run that cannot write', () => {
    expect(codexSandboxMode('full-access', false)).toBe('read-only');
  });
});
