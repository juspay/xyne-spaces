import { describe, expect, it, vi } from 'vitest';

vi.mock('../ui/Popover', () => ({ Popover: () => null }));
vi.mock('./ComposerControls', () => ({
  MENU_SURFACE: '',
  searchAgentOptions: () => [],
  useAgentOptions: () => ({ options: [], current: null, fallback: null }),
}));
vi.mock('../../hooks/useSelectedAgent', () => ({ DEFAULT_AGENT_SLUG: 'xyne' }));

const { agentTint } = await import('./ComposerAgentLip');

const control = (selectedSlug: string | null, color: string) => ({
  agents: [
    { slug: 'xyne', name: 'Xyne', color: '#ef4444' },
    { slug: 'reviewer', name: 'Repo Reviewer', color },
  ],
  selectedSlug,
  isAuto: false,
  canAuto: true,
  onSelect: () => undefined,
  onSelectAuto: () => undefined,
});

describe('agentTint', () => {
  it("uses the picked agent's colour", () => {
    expect(agentTint(control('reviewer', '#3b82f6'))).toBe('#3b82f6');
  });

  it('leaves the default agent, Ask AI and Auto untinted', () => {
    expect(agentTint(control('xyne', '#3b82f6'))).toBeNull();
    expect(agentTint(control(null, '#3b82f6'))).toBeNull();
    expect(agentTint(null)).toBeNull();
  });

  it('ignores a colour that is not a hex value', () => {
    expect(agentTint(control('reviewer', 'red; background: url(x)'))).toBeNull();
    expect(agentTint(control('reviewer', ''))).toBeNull();
  });
});
