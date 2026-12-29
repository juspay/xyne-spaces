import type {
  ParsedRepository,
  PullRequestInput,
  PullRequestInspection,
  PullRequestResult,
  RepositoryInspection,
  RepositoryReach,
  RepositoryVisibility,
  ValidatedCredential,
  VcsProviderAdapter,
} from './types';
import type { FieldFacts, GatewayAnswerName } from '@xyne/spec';
import { VcsProviderError } from './types';
import type { UnreadableString } from '@xyne/spec';
import { sendExternal, unreadableText } from '@/services/encryption/egress';
import { gatewayAnswerFacts } from '@/services/callAi/gatewayLlm';
import { runWithScopeParent } from '@/services/scopeContext';
// import { defaultGitRunner, listFirstParentHistoryWithGit, type GitRunner } from './gitHistory';

const API_URL = 'https://api.github.com';
const REPOSITORY_LIST_TTL_MS = 60_000;
const REPOSITORY_LIST_MAX_PAGES = 5;
const API_VERSION = '2026-03-10';

/** The answer's numbers and booleans, read as they are (the egress gateway encrypts strings only). */
interface GitHubRepositoryFlags {
  private?: boolean;
  permissions?: { push?: boolean };
}

/** One fact of a GitHub answer (GATEWAY_ANSWERS.github*), by its field path. */
function fact(facts: Record<string, FieldFacts>, path: string, name: 'resourceName' | 'externalId' | 'httpsUrl'): string | undefined {
  const value = (facts[path] as Record<string, unknown> | undefined)?.[name];
  return typeof value === 'string' ? value : undefined;
}

/** A list answer as the githubRepos contract names it. */
const asRepos = (body: unknown) => ({ repos: Array.isArray(body) ? body : [] });

export class GitHubVcsAdapter implements VcsProviderAdapter {
  readonly provider = 'GITHUB' as const;

  // GitHub has no name search scoped to a token, so search filters a cached listing.
  private readonly repositoryLists: Map<string, { at: number; repositories: ParsedRepository[] }>;

  // constructor(private readonly git: GitRunner = defaultGitRunner) {}

  /**
   * GitHub is called through the egress gateway when there is one: names and ids come back as facts
   * (GATEWAY_ANSWERS.github*), read under `workspaceId`'s keys; numbers, booleans and the safe
   * answer headers as they are.
   */
  constructor(
    private readonly workspaceId?: string,
    repositoryLists?: Map<string, { at: number; repositories: ParsedRepository[] }>,
    /** The stored credential (its ExternalSource row) whose token the calls send, if any. */
    private readonly sourceId?: string
  ) {
    this.repositoryLists = repositoryLists ?? new Map();
  }

  /** This adapter for one workspace's calls, and the stored credential sent; the listing cache is shared. */
  forWorkspace(workspaceId: string, sourceId?: string): GitHubVcsAdapter {
    return new GitHubVcsAdapter(workspaceId, this.repositoryLists, sourceId);
  }

  parseRepositoryUrl(raw: string): ParsedRepository {
    let value = raw.trim();
    const ssh = value.match(/^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/i);
    if (ssh) value = `https://github.com/${ssh[1]}/${ssh[2]}`;
    // Older SDLC workspaces store their canonical repository identity without
    // a scheme (github.com/owner/repo). Accept that internal representation at
    // this boundary and normalize it to the same HTTPS identity as new records.
    if (/^github\.com\//i.test(value)) value = `https://${value}`;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new VcsProviderError(
        'INVALID_REPOSITORY_URL',
        'Enter a valid GitHub.com repository URL',
        400
      );
    }
    if (
      url.protocol !== 'https:' ||
      url.hostname.toLowerCase() !== 'github.com' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new VcsProviderError(
        'UNSUPPORTED_REPOSITORY_HOST',
        'v1 supports GitHub.com HTTPS URLs only',
        400
      );
    }
    const segments = url.pathname
      .replace(/\/+$/, '')
      .replace(/\.git$/i, '')
      .split('/')
      .filter(Boolean);
    if (segments.length !== 2 || segments.some((part) => !/^[A-Za-z0-9_.-]+$/.test(part))) {
      throw new VcsProviderError(
        'INVALID_REPOSITORY_URL',
        'Enter a GitHub.com owner/repository URL',
        400
      );
    }
    const [owner, name] = segments as [string, string];
    return {
      provider: 'GITHUB',
      host: 'github.com',
      owner,
      name,
      canonicalUrl: `https://github.com/${owner.toLowerCase()}/${name.toLowerCase()}`,
      cloneUrl: `https://github.com/${owner}/${name}.git`,
    };
  }

  async validateCredential(token: UnreadableString): Promise<ValidatedCredential> {
    const { body, facts } = await this.call('/user', token, { answer: 'githubUser' });
    const id = (body as { id?: unknown } | null)?.id;
    const login = fact(facts, 'login', 'resourceName') ?? '';
    if (!/^[A-Za-z0-9-]+$/.test(login) || !Number.isSafeInteger(id) || (id as number) <= 0) {
      throw new VcsProviderError(
        'GITHUB_IDENTITY_INVALID',
        'GitHub did not return an authenticated identity',
        502
      );
    }
    return {
      identityLogin: login,
      // The login, not the display name: free text never comes back through the egress gateway.
      accountName: login,
      // The noreply form links commits to the account without exposing a private email.
      accountEmail: `${id as number}+${login}@users.noreply.github.com`,
    };
  }

  // Display only, never a gate. With per_page=1 the Link header's last page is the total.
  async repositoryReach(token: UnreadableString): Promise<RepositoryReach> {
    try {
      const { body, headers, facts } = await this.call('/user/repos?per_page=1', token, { answer: 'githubRepos', wrap: asRepos });
      const lastPage = /[?&]page=(\d+)>; rel="last"/.exec(headers.link || '');
      return {
        repositoryOwner: fact(facts, 'repos[0].owner.login', 'resourceName')?.toLowerCase() ?? null,
        repositoryCount: lastPage ? Number(lastPage[1]) : Array.isArray(body) ? body.length : 0,
      };
    } catch {
      // Display data must not block saving a valid key.
      return { repositoryOwner: null, repositoryCount: null };
    }
  }

  async searchRepositories(token: UnreadableString, query: string, limit: number, cacheKey: string): Promise<ParsedRepository[]> {
    let cached = this.repositoryLists.get(cacheKey);
    if (!cached || Date.now() - cached.at > REPOSITORY_LIST_TTL_MS) {
      const repositories: ParsedRepository[] = [];
      // Capped at the first 500 repositories by recent push.
      for (let page = 1; page <= REPOSITORY_LIST_MAX_PAGES; page += 1) {
        const { body, facts } = await this.call(`/user/repos?per_page=100&page=${page}&sort=pushed`, token, {
          answer: 'githubRepos',
          wrap: asRepos,
        });
        const count = Array.isArray(body) ? body.length : 0;
        for (let index = 0; index < count; index += 1) {
          const name = fact(facts, `repos[${index}].name`, 'resourceName');
          const owner = fact(facts, `repos[${index}].owner.login`, 'resourceName');
          if (name && owner) {
            repositories.push(this.parseRepositoryUrl(`https://github.com/${owner}/${name}`));
          }
        }
        if (count < 100) break;
      }
      cached = { at: Date.now(), repositories };
      this.repositoryLists.set(cacheKey, cached);
    }
    const needle = query.trim().toLowerCase();
    return cached.repositories
      .filter((repository) => `${repository.owner}/${repository.name}`.toLowerCase().includes(needle))
      .slice(0, limit);
  }

  async inspectRepository(input: {
    repository: ParsedRepository;
    baseBranch?: string;
    token?: UnreadableString;
  }): Promise<RepositoryInspection> {
    const { repository, token } = input;
    const { body: repoBody, facts } = await this.call(
      `/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}`,
      token,
      { answer: 'githubRepo' }
    );
    const repo = (repoBody ?? {}) as GitHubRepositoryFlags;
    const baseBranch = input.baseBranch || fact(facts, 'default_branch', 'resourceName');
    if (!baseBranch) {
      throw new VcsProviderError(
        'GITHUB_DEFAULT_BRANCH_MISSING',
        'Repository has no default branch',
        409
      );
    }
    await this.call(
      `/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/branches/${encodeURIComponent(baseBranch)}`,
      token
    );
    const canPush = token ? repo.permissions?.push === true : false;
    const visibility: RepositoryVisibility =
      fact(facts, 'visibility', 'externalId') === 'internal' ? 'INTERNAL' : repo.private === true ? 'PRIVATE' : 'PUBLIC';
    return {
      repository: {
        ...repository,
        owner: fact(facts, 'owner.login', 'resourceName') || repository.owner,
        name: fact(facts, 'name', 'resourceName') || repository.name,
      },
      visibility,
      defaultBranch: baseBranch,
      identityLogin: token ? 'credential' : null,
      capabilities: [
        {
          capability: 'READ_REPOSITORY',
          state: 'PROVEN',
          source: token ? 'github-api-authenticated' : 'github-api-anonymous',
          // GET /branches/{branch} needs Contents:read, the same grant a clone needs,
          // which is why no git ls-remote probe is required here.
          detail: `Read and branch ${baseBranch} verified without remote mutation`,
          visibility,
        },
        {
          capability: 'PUSH_BRANCH',
          state: canPush ? 'INFERRED' : 'UNAVAILABLE',
          source: token ? 'github-repository-permissions' : 'anonymous',
          detail: canPush
            ? 'GitHub reports push permission; no write was attempted'
            : 'No direct push permission reported',
        },
        {
          capability: 'CREATE_PULL_REQUEST',
          state: canPush ? 'INFERRED' : 'UNAVAILABLE',
          source: 'github-required-permission',
          detail: canPush
            ? 'Pull requests: write is required and will be proven only at runtime'
            : 'Draft pull request creation needs an authenticated writable branch',
        },
      ],
      evidence: {
        apiRead: true,
        configuredBaseBranch: baseBranch,
        githubPushPermission: repo.permissions?.push === true,
        pullRequestPermissionProof: 'INFERRED_REQUIRED',
      },
    };
  }

  async createPullRequest(token: UnreadableString, input: PullRequestInput): Promise<PullRequestResult> {
    const { body, facts } = await this.call(
      `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repository)}/pulls`,
      token,
      {
        method: 'POST',
        body: {
          title: input.title,
          body: input.body,
          head: input.head,
          base: input.base,
          draft: input.draft,
        },
        answer: 'githubPullRequest',
      }
    );
    const result = (body ?? {}) as { number?: number; draft?: boolean };
    const url = fact(facts, 'html_url', 'httpsUrl');
    if (!url || typeof result.number !== 'number') {
      throw new VcsProviderError(
        'GITHUB_PULL_REQUEST_INVALID_RESPONSE',
        'GitHub returned an invalid pull request response',
        502
      );
    }
    return {
      url,
      number: result.number,
      draft: result.draft === true,
      head: fact(facts, 'head.ref', 'resourceName') || input.head,
      base: fact(facts, 'base.ref', 'resourceName') || input.base,
    };
  }

  async inspectPullRequest(
    token: UnreadableString,
    repository: ParsedRepository,
    number: number
  ): Promise<PullRequestInspection> {
    const { body, facts } = await this.call(
      `/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/pulls/${number}`,
      token,
      { answer: 'githubPullRequest' }
    );
    const result = (body ?? {}) as { number?: number; draft?: boolean; comments?: number; review_comments?: number };
    const url = fact(facts, 'html_url', 'httpsUrl');
    if (!url || result.number !== number) {
      throw new VcsProviderError(
        'GITHUB_PULL_REQUEST_INVALID_RESPONSE',
        'GitHub returned an invalid pull request response',
        502
      );
    }
    return {
      url,
      number,
      state: fact(facts, 'merged_at', 'externalId') ? 'MERGED' : fact(facts, 'state', 'externalId') === 'open' ? 'OPEN' : 'CLOSED',
      draft: result.draft === true,
      head: fact(facts, 'head.ref', 'resourceName') || '',
      base: fact(facts, 'base.ref', 'resourceName') || '',
      numberOfComments: (result.comments || 0) + (result.review_comments || 0),
    };
  }

  async resolveBranchHead(
    token: UnreadableString | undefined,
    repository: ParsedRepository,
    branch: string
  ): Promise<string> {
    const { facts } = await this.call(
      `/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`,
      token,
      { answer: 'githubBranchRef' }
    );
    const sha = fact(facts, 'object.sha', 'externalId');
    if (!sha || !/^[0-9a-f]{40}$/i.test(sha)) {
      throw new VcsProviderError(
        'GITHUB_BRANCH_HEAD_INVALID',
        'GitHub did not return a valid branch head',
        502
      );
    }
    return sha;
  }

  // Unused: first-parent history was read for the SDLC wiki (#1781), whose caller is gone. Kept commented out.
  // async listFirstParentHistory(
  //   token: string | undefined,
  //   repository: ParsedRepository,
  //   branch: string
  // ): Promise<FirstParentHistory> {
  //   return listFirstParentHistoryWithGit(this.git, {
  //     cloneUrl: repository.cloneUrl,
  //     branch,
  //     ...(token
  //       ? {
  //           authorization: {
  //             url: 'https://github.com/',
  //             header: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
  //           },
  //         }
  //       : {}),
  //     errorPrefix: 'GITHUB',
  //   });
  // }

  validatePullRequestUrl(repository: ParsedRepository, raw: string): boolean {
    try {
      const url = new URL(raw);
      const parts = url.pathname.split('/').filter(Boolean);
      return (
        url.protocol === 'https:' &&
        url.hostname.toLowerCase() === 'github.com' &&
        parts[0]?.toLowerCase() === repository.owner.toLowerCase() &&
        parts[1]?.toLowerCase() === repository.name.toLowerCase() &&
        parts[2] === 'pull' &&
        /^\d+$/.test(parts[3] || '')
      );
    } catch {
      return false;
    }
  }

  /**
   * One GitHub call through sendExternal (the egress gateway when there is one): the answer's
   * numbers and booleans as they are, its safe headers, and `answer`'s facts of its names and ids.
   */
  private async call(
    path: string,
    token: UnreadableString | undefined,
    options: { method?: 'GET' | 'POST'; body?: unknown; answer?: GatewayAnswerName; wrap?: (body: unknown) => unknown } = {}
  ): Promise<{ body: unknown; headers: Record<string, string>; facts: Record<string, FieldFacts> }> {
    let response;
    try {
      response = await this.asSource(() => sendExternal({
        direct: {
          url: `${API_URL}${path}`,
          method: options.method ?? 'GET',
          headers: {
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': API_VERSION,
            'User-Agent': 'xyne-spaces-sdlc',
            ...(token ? { Authorization: unreadableText`Bearer ${token}` } : {}),
          },
        },
        // A GET sends none; the seal takes JSON.
        body: options.body ?? {},
        // Whose keys open the sealed token.
        ...(this.workspaceId ? { workspaceId: this.workspaceId } : {}),
        timeoutMs: 20_000,
        operation: 'github-sdlc',
      }));
    } catch {
      throw new VcsProviderError(
        'GITHUB_UNAVAILABLE',
        'GitHub is temporarily unavailable',
        503,
        true
      );
    }
    const headers = response.headers ?? {};
    if (response.status < 200 || response.status >= 300) throw this.responseError(response.status, headers);
    if (!options.answer) return { body: response.body, headers, facts: {} };
    if (response.viaGateway && !this.workspaceId) {
      throw new Error('GitHub through the egress gateway: the adapter needs its workspace (forWorkspace)');
    }
    const body = options.wrap ? options.wrap(response.body) : response.body;
    const facts = await gatewayAnswerFacts(options.answer, { ...response, body }, this.workspaceId ?? '');
    return { body: response.body, headers, facts };
  }

  /** Runs `fn` with the stored credential's source as the record its call is for. */
  private asSource<T>(fn: () => Promise<T>): Promise<T> {
    return this.sourceId ? runWithScopeParent({ kind: 'source', id: this.sourceId }, fn) : fn();
  }

  private responseError(status: number, headers: Record<string, string>): VcsProviderError {
    if (status === 401) {
      return new VcsProviderError(
        'GITHUB_CREDENTIAL_INVALID',
        'GitHub rejected the credential',
        401
      );
    }
    if (status === 403) {
      const exhausted = headers['x-ratelimit-remaining'] === '0';
      return exhausted
        ? new VcsProviderError(
            'GITHUB_RATE_LIMITED',
            'GitHub rate limit reached; retry later',
            429,
            true
          )
        : new VcsProviderError(
            'GITHUB_ORG_APPROVAL_OR_PERMISSION_REQUIRED',
            'GitHub access is forbidden; check organization approval and fine-grained permissions',
            403
          );
    }
    if (status === 404) {
      return new VcsProviderError(
        'GITHUB_REPOSITORY_NOT_FOUND',
        'Repository or branch was not found for this credential',
        404
      );
    }
    if (status === 422) {
      return new VcsProviderError(
        'GITHUB_VALIDATION_FAILED',
        'GitHub rejected the repository operation',
        422
      );
    }
    return new VcsProviderError(
      'GITHUB_REQUEST_FAILED',
      `GitHub request failed with status ${status}`,
      status >= 500 ? 503 : 502,
      status >= 500
    );
  }
}
