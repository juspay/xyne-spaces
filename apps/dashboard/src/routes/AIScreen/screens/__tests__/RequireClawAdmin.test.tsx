import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// the test run turns JSX into React.createElement, and the guards have no React of their own in scope
vi.stubGlobal('React', React);

const who = vi.hoisted(() => ({
  isAgentAdmin: false,
  isOrgAdmin: false,
  isLoading: false,
  isSdlcAdmin: false,
}));
vi.mock('../../../../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'person-1' } }) }));
vi.mock('../../../../hooks/useClawAdminAccess', () => ({
  useClawAdminAccessQuery: () => ({
    isAgentAdmin: who.isAgentAdmin,
    isOrgAdmin: who.isOrgAdmin,
    hasSearchEvalAccess: false,
    isLoading: who.isLoading,
  }),
}));
vi.mock('../../../../hooks/usePermissions', () => ({
  useHasResourceAccess: () => who.isSdlcAdmin,
}));
// where a guard sends someone, drawn so the test can read it
vi.mock('react-router-dom', () => ({
  Navigate: ({ to }: { to: string }) => <i data-sent-to={to} />,
}));

import { RequireClawAdmin, RequireClawOrgAdmin } from '../RequireClawAdmin';

const PAGE = <p>the page</p>;
const drawn = (guard: React.ReactElement): string => renderToStaticMarkup(guard);
const SENT_AWAY = '<i data-sent-to="../chat/new"></i>';

beforeEach(() => {
  Object.assign(who, {
    isAgentAdmin: false,
    isOrgAdmin: false,
    isLoading: false,
    isSdlcAdmin: false,
  });
});

describe('RequireClawOrgAdmin', () => {
  it('shows the page to an org admin of the Claw org', () => {
    Object.assign(who, { isAgentAdmin: true, isOrgAdmin: true });
    expect(drawn(<RequireClawOrgAdmin>{PAGE}</RequireClawOrgAdmin>)).toBe('<p>the page</p>');
  });

  it('sends an agent admin away: they may open the Admin Panel, not the sandbox pages', () => {
    Object.assign(who, { isAgentAdmin: true, isOrgAdmin: false });
    expect(drawn(<RequireClawOrgAdmin>{PAGE}</RequireClawOrgAdmin>)).toBe(SENT_AWAY);
  });

  it('sends away an agent owner and anyone else who is no admin', () => {
    expect(drawn(<RequireClawOrgAdmin>{PAGE}</RequireClawOrgAdmin>)).toBe(SENT_AWAY);
  });

  it('lets no SDLC admin in on that alone', () => {
    Object.assign(who, { isSdlcAdmin: true, isAgentAdmin: true });
    expect(drawn(<RequireClawOrgAdmin>{PAGE}</RequireClawOrgAdmin>)).toBe(SENT_AWAY);
  });

  it('shows nothing while it is still asking', () => {
    Object.assign(who, { isLoading: true });
    expect(drawn(<RequireClawOrgAdmin>{PAGE}</RequireClawOrgAdmin>)).toBe('');
  });
});

describe('RequireClawAdmin (the Admin Panel)', () => {
  it('still lets an agent admin in, as before', () => {
    Object.assign(who, { isAgentAdmin: true });
    expect(drawn(<RequireClawAdmin>{PAGE}</RequireClawAdmin>)).toBe('<p>the page</p>');
  });

  it('still sends someone who is no admin away', () => {
    expect(drawn(<RequireClawAdmin>{PAGE}</RequireClawAdmin>)).toBe(SENT_AWAY);
  });
});
