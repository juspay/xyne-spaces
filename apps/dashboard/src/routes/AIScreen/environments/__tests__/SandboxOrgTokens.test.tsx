import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React, { type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// the test run turns JSX into React.createElement, and the component has no React of its own in scope
vi.stubGlobal('React', React);

vi.mock('@/components/ui/Button', () => ({
  Button: ({ id, children }: { id?: string; children?: ReactNode }) => (
    <button id={id}>{children}</button>
  ),
}));
vi.mock('@/components/ui/Badge', () => ({
  Badge: ({ children }: { children?: ReactNode }) => children ?? null,
}));
// a token box: its id is what the form focuses
vi.mock('@/components/ui/Input', () => ({
  default: ({ id }: { id: string }) => (
    <input id={id} data-track-category='TEST-ONLY' data-track-name='TEST-ONLY' />
  ),
}));
vi.mock('@/utils/classNames', () => ({ cn: (...names: unknown[]) => names.join(' ') }));
// the unit run has no '@' alias (vitest.config.ts): the real service and hook, by their paths
vi.mock(
  '@/services/claw/sandboxEnvironmentRequestsService',
  () => import('../../../../services/claw/sandboxEnvironmentRequestsService'),
);
vi.mock('@/hooks/useDebouncedValue', () => import('../../../../hooks/useDebouncedValue'));
// nothing is sent here: the passkey prompt and the calls to claw-auth are never reached
vi.mock('../../../../services/claw/clawDevice', () => ({
  clawAdminPasskeyHeaders: vi.fn(),
  clawOrgTokenBox: vi.fn(),
  clawOrgTokensPasskeyHeaders: vi.fn(),
  clawProofErrorText: () => null,
  clawSandboxAsk: vi.fn(),
}));
vi.mock('../../../../services/claw/clawRequest', () => ({
  CLAW_API_BASE: '/claw',
  ClawApiError: class ClawApiError extends Error {},
  clawApiRequest: vi.fn(() => Promise.reject(new Error('TEST-ONLY: nothing is sent here'))),
  clawErrorText: () => null,
}));
// this build has the gateway's key, so a token can be typed (TEST ONLY: no real key)
vi.mock('../../../../services/claw/gitOrgTokenKey', () => ({
  GIT_ORG_TOKEN_KEY: { kid: 'test-only' },
}));

import type { CheckedSandboxOrgs } from '../../../../services/claw/sandboxEnvironmentRequestsService';
import { sandboxAddressRefusalsKey } from '../../library/admin/hooks/adminQueryKeys';
import {
  OrgTokenFields,
  orgTokenFieldId,
  useSandboxOrgs,
  type SandboxOrgsCheck,
} from '../SandboxOrgTokens';

const ORG = 'github.com/acme';
const URL_WITH_ORG = 'https://github.com/acme/web.git';
const PERSONAL = 'https://git.example.net/scm/~someone/own.git';
const CHECKED: CheckedSandboxOrgs = {
  requestId: 'req-test-only-1',
  clawOrg: 'org-1',
  orgs: [{ org: ORG, state: 'missing' }],
  refused: [],
  offDisk: [],
  emptyDisk: null,
  repos: [URL_WITH_ORG],
};
const checkOf = (change: Partial<SandboxOrgsCheck>): SandboxOrgsCheck => ({
  orgs: CHECKED.orgs,
  refusalOf: () => undefined,
  warningOf: () => undefined,
  diskWarning: undefined,
  checked: CHECKED,
  needsCheck: false,
  check: () => undefined,
  isPending: false,
  error: null,
  ...change,
});
const drawn = (gitOrgs: SandboxOrgsCheck): string =>
  renderToStaticMarkup(
    <OrgTokenFields gitOrgs={gitOrgs} tokens={{ [ORG]: '' }} onChange={() => undefined} />,
  );
const CANCELLED = 'Passkey prompt cancelled, so the repositories were not checked';

describe('the token boxes of the request form', () => {
  it('keeps them on screen when a check again of the same addresses fails, with the error above them', () => {
    const html = drawn(checkOf({ error: new Error('passkey-cancelled') }));
    const box = `id="${orgTokenFieldId(ORG)}"`;
    expect([html.includes(CANCELLED), html.includes(box)]).toEqual([true, true]);
    expect(html.indexOf(CANCELLED)).toBeLessThan(html.indexOf(box));
  });

  it('shows no box before a check, and the error when the first check fails', () => {
    const html = drawn(
      checkOf({ checked: null, orgs: [], needsCheck: true, error: new Error('passkey-cancelled') }),
    );
    expect([html.includes(CANCELLED), html.includes(orgTokenFieldId(ORG))]).toEqual([true, false]);
  });
});

describe('the addresses typed into the request form', () => {
  /** What useSandboxOrgs says of each address typed. */
  function Seen({ urls }: { urls: string[] }): ReactNode {
    const gitOrgs = useSandboxOrgs('person-1', urls);
    return (
      <ul data-needs-check={String(gitOrgs.needsCheck)}>
        {urls.map(url => (
          <li key={url}>{`${url} -> ${gitOrgs.refusalOf(url) ?? 'none'}`}</li>
        ))}
      </ul>
    );
  }

  it('says why one that names no git org cannot be used, from claw-auth, before any check', () => {
    const client = new QueryClient();
    // what claw-auth said of the one address that names no git org (it reads no list for it)
    client.setQueryData(sandboxAddressRefusalsKey(PERSONAL, false), [
      { url: PERSONAL, problem: 'the git gateway doesn’t serve git.example.net' },
    ]);
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <Seen urls={[URL_WITH_ORG, ` ${PERSONAL} `]} />
      </QueryClientProvider>,
    );
    expect(html).toContain(`${PERSONAL}  -&gt; the git gateway doesn’t serve git.example.net`);
    expect(html).toContain(`${URL_WITH_ORG} -&gt; none`);
    // the address with a git org still waits for "Check repositories"
    expect(html).toContain('data-needs-check="true"');
  });
});
