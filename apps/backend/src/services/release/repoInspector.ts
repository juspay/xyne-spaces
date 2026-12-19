// Pre-flight repo connection check for the release-config wizard's "Test"
// button — verifies the repo URL parses, the token has access, and the VCS
// provider matches, before the user fills out the Applications form.

import { config } from '@/config/env';
import { sendExternalForFacts } from '@/services/callAi/gatewayLlm';
import { resolveSecret } from '@/config/secretResolver';
import { parseGitHubRepoUrl, parseBitbucketRepoUrl } from '@/utils/repoUrlParser';
// import { GitHubService } from '@/services/githubService';
// import { BitbucketService } from '@/services/bitbucketService';
import { VCSProviderType } from '@xyne/shared';

// Bound outbound VCS calls.
const API_TIMEOUT_MS = 30_000;

// Bitbucket REST base, tolerating a bare host or a full .../rest/api/latest.
function normalizeBitbucketApiBaseUrl(baseUrl: string | undefined): string {
  if (!baseUrl) {
    throw new Error('BITBUCKET_BASE_URL is not configured');
  }
  return baseUrl.endsWith('/rest/api/latest') ? baseUrl : `${baseUrl}/rest/api/latest`;
}

export interface ConnectionTestResult {
  ok: boolean;
  message: string;
  /** Set on success — useful for the UI to display "Connected: owner/repo (main)". */
  repoFullName?: string;
  defaultBranch?: string;
}

/**
 * Cheap pre-flight check for the wizard: verify the repo URL parses, the
 * token has access, and the VCS provider matches. One round-trip per provider.
 * Distinguishes 401 (bad token), 404 (wrong URL / wrong provider), and 5xx
 * (transient) so the UI can show actionable error text.
 */
export async function testRepoConnection(opts: {
  repoUrl: string;
  vcsProvider: VCSProviderType;
  /** Whose keys the provider's answer is read under through the egress gateway. */
  workspaceId: string;
}): Promise<ConnectionTestResult> {
  const { repoUrl, vcsProvider, workspaceId } = opts;

  if (vcsProvider === VCSProviderType.GITHUB) {
    const parsed = parseGitHubRepoUrl(repoUrl);
    if (!parsed) {
      return { ok: false, message: `URL doesn't look like a GitHub repo URL` };
    }
    const token = await resolveSecret('github-token', config.github?.token);
    const apiUrl = config.github?.apiUrl ?? 'https://api.github.com';
    const headers: Record<string, string> = { Accept: 'application/vnd.github+json' };
    if (token) headers.Authorization = `Bearer ${token}`;

    // Through the egress gateway when there is one: the names come back as facts.
    const { response: resp, facts } = await sendExternalForFacts(
      {
        direct: { url: `${apiUrl}/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`, method: 'GET', headers },
        body: {},
        timeoutMs: API_TIMEOUT_MS,
        operation: 'github-repo-test',
      },
      'githubRepo',
      workspaceId,
    );
    if (resp.status >= 200 && resp.status < 300) {
      const fullName = facts.full_name?.resourceName ?? `${parsed.owner}/${parsed.repo}`;
      return {
        ok: true,
        message: `Connected to ${fullName}`,
        repoFullName: fullName,
        defaultBranch: facts.default_branch?.resourceName ?? '',
      };
    }
    if (resp.status === 401) {
      return { ok: false, message: 'GitHub rejected the auth token — check GITHUB_TOKEN' };
    }
    if (resp.status === 403) {
      return { ok: false, message: 'GitHub access forbidden — token may be missing repo scope or hitting rate limits' };
    }
    if (resp.status === 404) {
      return {
        ok: false,
        message: `Repo not found at ${parsed.owner}/${parsed.repo}. Check the URL or — if it's private — that the token has access.`,
      };
    }
    return { ok: false, message: `GitHub returned HTTP ${resp.status}` };
  }

  if (vcsProvider === VCSProviderType.BITBUCKET_SERVER) {
    const parsed = parseBitbucketRepoUrl(repoUrl);
    if (!parsed) {
      return { ok: false, message: `URL doesn't look like a Bitbucket Server repo URL` };
    }
    const baseUrl = normalizeBitbucketApiBaseUrl(config.bitbucket.baseUrl);
    const headers: Record<string, string> = {};
    if (config.bitbucket.apiToken) {
      headers.Authorization = `Bearer ${config.bitbucket.apiToken}`;
    } else if (config.bitbucket.apiUsername && config.bitbucket.password) {
      const basic = Buffer.from(
        `${config.bitbucket.apiUsername}:${config.bitbucket.password}`,
      ).toString('base64');
      headers.Authorization = `Basic ${basic}`;
    }
    // Through the egress gateway when there is one: the slug comes back as a fact.
    const { response: resp, facts } = await sendExternalForFacts(
      {
        direct: { url: `${baseUrl}/projects/${encodeURIComponent(parsed.projectKey)}/repos/${encodeURIComponent(parsed.repoSlug)}`, method: 'GET', headers },
        body: {},
        timeoutMs: API_TIMEOUT_MS,
        operation: 'bitbucket-repo-test',
      },
      'bitbucketRepo',
      workspaceId,
    );
    if (resp.status >= 200 && resp.status < 300) {
      const slug = facts.slug?.resourceName ?? parsed.repoSlug;
      return {
        ok: true,
        message: `Connected to ${parsed.projectKey}/${slug}`,
        repoFullName: `${parsed.projectKey}/${slug}`,
      };
    }
    if (resp.status === 401) {
      return { ok: false, message: 'Bitbucket rejected the auth — check credentials' };
    }
    if (resp.status === 404) {
      return {
        ok: false,
        message: `Repo not found at ${parsed.projectKey}/${parsed.repoSlug}. Check the URL or — if it's restricted — that your credentials have access.`,
      };
    }
    return { ok: false, message: `Bitbucket returned HTTP ${resp.status}` };
  }

  return { ok: false, message: `Provider not supported: ${vcsProvider}` };
}

// Unused: the repo file listing for release-service suggestions (its caller in commits.controller is
// commented out as "Disabled (LLM)"). Kept commented out.
// export async function listGitHubRepoFilePaths(repoUrl: string): Promise<string[]> {
//   const parsed = parseGitHubRepoUrl(repoUrl);
//   if (!parsed) {
//     throw new Error(`URL doesn't look like a GitHub repo URL`);
//   }
//   const conn = await testRepoConnection({ repoUrl, vcsProvider: VCSProviderType.GITHUB });
//   if (!conn.ok || !conn.defaultBranch) {
//     throw new Error(conn.message);
//   }
//   const github = new GitHubService({
//     token: await resolveSecret('github-token', config.github?.token),
//     apiUrl: config.github?.apiUrl,
//   });
//   return github.listRepoTree(parsed.owner, parsed.repo, conn.defaultBranch);
// }
//
// export async function listBitbucketRepoFilePaths(repoUrl: string): Promise<string[]> {
//   const parsed = parseBitbucketRepoUrl(repoUrl);
//   if (!parsed) {
//     throw new Error(`URL doesn't look like a Bitbucket Server repo URL`);
//   }
//   const conn = await testRepoConnection({ repoUrl, vcsProvider: VCSProviderType.BITBUCKET_SERVER });
//   if (!conn.ok) {
//     throw new Error(conn.message);
//   }
//   const bitbucket = new BitbucketService({
//     baseUrl: normalizeBitbucketApiBaseUrl(config.bitbucket.baseUrl),
//     token: config.bitbucket.apiToken,
//     username: config.bitbucket.apiUsername ?? '',
//     password: config.bitbucket.password ?? '',
//     projectKey: parsed.projectKey,
//     repositorySlug: parsed.repoSlug,
//   });
//   return bitbucket.listFilePaths();
// }
