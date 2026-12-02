import { describe, expect, it, vi } from 'vitest';

vi.mock('../ui/Popover', () => ({ Popover: () => null }));
vi.mock('./ComposerControls', () => ({
  MENU_SURFACE: '',
  searchAgentOptions: () => [],
  useAgentOptions: () => ({ options: [], current: null, fallback: null }),
}));
vi.mock('../../hooks/useSelectedAgent', () => ({ DEFAULT_AGENT_SLUG: 'xyne' }));
vi.mock('../../hooks/useUsers', () => ({ useUser: () => undefined }));
vi.mock('../ui/Avatar/Avatar', () => ({
  getAvatarColorHex: (key: string) =>
    ({ 'Repo Reviewer': '#f87171', 'bot-reviewer': '#2dd4bf' })[key] ?? null,
}));

const { agentTint } = await import('./ComposerAgentLip');

const control = (selectedSlug: string | null, agent: Record<string, string>) => ({
  agents: [
    { slug: 'xyne', name: 'Xyne', color: '#ef4444' },
    { slug: 'reviewer', ...agent },
  ],
  selectedSlug,
  isAuto: false,
  canAuto: true,
  onSelect: () => undefined,
  onSelectAuto: () => undefined,
});

describe('agentTint', () => {
  it('matches the avatar colour drawn from the agent name', () => {
    expect(agentTint(control('reviewer', { name: 'Repo Reviewer', color: '#3b82f6' }), false)).toBe(
      '#f87171',
    );
  });

  it('matches the avatar colour drawn from the bot user once it is loaded', () => {
    const picked = control('reviewer', {
      name: 'Repo Reviewer',
      color: '#3b82f6',
      botUserId: 'bot-reviewer',
    });
    expect(agentTint(picked, true)).toBe('#2dd4bf');
    expect(agentTint(picked, false)).toBe('#f87171');
  });

  it("falls back to the agent's own colour when the avatar has none", () => {
    expect(agentTint(control('reviewer', { name: 'Unknown', color: '#3b82f6' }), false)).toBe(
      '#3b82f6',
    );
    expect(agentTint(control('reviewer', { name: 'Unknown', color: 'red; x' }), false)).toBeNull();
  });

  it('leaves the default agent, Ask AI and Auto untinted', () => {
    expect(
      agentTint(control('xyne', { name: 'Repo Reviewer', color: '#3b82f6' }), false),
    ).toBeNull();
    expect(agentTint(control(null, { name: 'Repo Reviewer', color: '#3b82f6' }), false)).toBeNull();
    expect(agentTint(null, false)).toBeNull();
  });
});
