import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Auto-draft runs in xyne-generic-worker. `runClawAgent` posts to the agent's installed-app
// webhook on the public domain, which from that worker goes out through Squid and is refused
// (502), and it runs as the desk owner (refused without a passkey approval). Auto-draft must
// dispatch with `runScopedClawAgent`: in-cluster claw-auth, as the agent's own run.
// Read from source: EmailService's import graph (Zero's ESM client) does not load under jest.
const source = readFileSync(join(__dirname, 'emailService.ts'), 'utf8');
const triggerAutoDraft = source.slice(
  source.indexOf('private async triggerAutoDraft('),
  source.indexOf('async discardOpeningAutoDraft('),
);

describe('AI auto-draft dispatch', () => {
  it('finds the triggerAutoDraft body', () => {
    expect(triggerAutoDraft.length).toBeGreaterThan(0);
  });

  it('dispatches through runScopedClawAgent, never the public installed-app webhook (runClawAgent)', () => {
    expect(triggerAutoDraft).toContain('runScopedClawAgent(');
    expect(triggerAutoDraft).not.toMatch(/\brunClawAgent\(/);
  });

  it('scopes the dispatch to the desk’s org and returns the result to the auto-draft callback', () => {
    expect(triggerAutoDraft).toMatch(/identity:\s*\{\s*userId: personaUserId, orgId:/);
    expect(triggerAutoDraft).toContain('/api/internal/email/autodraft-callback/');
  });
});
