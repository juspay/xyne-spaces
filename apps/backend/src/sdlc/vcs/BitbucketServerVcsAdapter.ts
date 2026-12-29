import type {
  CapabilityEvidence,
  ParsedRepository,
  PullRequestInput,
  PullRequestInspection,
  PullRequestResult,
  RepositoryInspection,
  RepositoryReach,
  ValidatedCredential,
  VcsProviderAdapter,
} from './types';
import { VcsProviderError } from './types';
// import { defaultGitRunner, listFirstParentHistoryWithGit, type GitRunner } from './gitHistory';
import { repositoryHost } from './repositoryHost';
import { assertHostIsExternal, SsrfBlockedError } from '@/utils/ssrfGuard';
import type { FieldFacts, GatewayAnswerName } from '@xyne/spec';
import type { UnreadableString } from '@xyne/spec';
import { sendExternal, unreadableText } from '@/services/encryption/egress';
import { gatewayAnswerFacts } from '@/services/callAi/gatewayLlm';
import { runWithScopeParent } from '@/services/scopeContext';

const hostNotAllowedError = (): VcsProviderError =>
  new VcsProviderError('BITBUCKET_HOST_NOT_ALLOWED', 'This Bitbucket host is not reachable from Xyne Spaces', 400);

const SEGMENT = /^[A-Za-z0-9_.-]+$/;
// Draft pull requests arrived in Bitbucket Data Center 8.18.
const DRAFT_MIN_VERSION: [number, number] = [8, 18];
const REACH_TTL_MS = 10 * 60_000;

/** The answer's numbers and booleans, read as they are (the egress gateway encrypts strings only). */
interface BitbucketRepositoryFlags {
  public?: boolean;
  project?: { public?: boolean };
}

interface BitbucketPullRequestNumbers {
  id?: number;
  draft?: boolean;
  properties?: { commentCount?: number };
}

interface Paged {
  values?: unknown[];
  isLastPage?: boolean;
  nextPageStart?: number;
}

type Facts = Record<string, FieldFacts>;

/** One fact of a Bitbucket answer (GATEWAY_ANSWERS.bitbucket*), by its field path. */
function fact(facts: Facts, path: string, name: 'resourceName' | 'externalId' | 'httpsUrl' | 'emailAddress'): string | undefined {
  const value = (facts[path] as Record<string, unknown> | undefined)?.[name];
  return typeof value === 'string' ? value : undefined;
}

const countOf = (page: Paged) => (Array.isArray(page.values) ? page.values.length : 0);

/** What one host's adapters share: the server version and the counted reach. */
interface BitbucketHostCache {
  version: Promise<string | null> | null;
  // Keyed by credential and revision: counting pages through every repository the token reads.
  reach: Map<string, { at: number; value: RepositoryReach }>;
}

export class BitbucketServerVcsAdapter implements VcsProviderAdapter {
  readonly provider = 'BITBUCKET_SERVER' as const;
  private readonly cache: BitbucketHostCache;

  /**
   * Bitbucket is called through the egress gateway when there is one: names, ids and emails come
   * back as facts (GATEWAY_ANSWERS.bitbucket*), read under `workspaceId`'s keys; numbers, booleans
   * and the safe answer headers (`x-ausername`) as they are.
   */
  constructor(
    readonly host: string,
    // private readonly git: GitRunner = defaultGitRunner (the unused first-parent history's)
    private readonly workspaceId?: string,
    cache?: BitbucketHostCache,
    /** The stored credential (its ExternalSource row) whose token the calls send, if any. */
    private readonly sourceId?: string
  ) {
    this.cache = cache ?? { version: null, reach: new Map() };
  }

  /** This adapter for one workspace's calls, and the stored credential sent; the host's caches are shared. */
  forWorkspace(workspaceId: string, sourceId?: string): BitbucketServerVcsAdapter {
    return new BitbucketServerVcsAdapter(this.host, workspaceId, this.cache, sourceId);
  }

  parseRepositoryUrl(raw: string): ParsedRepository {
    const value = raw.trim();
    const invalid = () =>
      new VcsProviderError(
        'INVALID_REPOSITORY_URL',
        `Enter a ${this.host} repository link (browse, HTTPS or SSH clone link)`,
        400
      );
    if (repositoryHost(value) !== this.host) {
      throw new VcsProviderError(
        'UNSUPPORTED_REPOSITORY_HOST',
        `This credential serves ${this.host} only`,
        400
      );
    }
    let path: string;
    const scp = value.match(/^[^@\s/]+@[^:\s/]+:(.+)$/);
    if (scp && !value.includes('://')) {
      path = scp[1]!;
    } else if (value.includes('://')) {
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        throw invalid();
      }
      if (url.username && url.protocol !== 'ssh:') throw invalid();
      if (url.password || url.hash) throw invalid();
      path = url.pathname;
    } else {
      path = value.split('/').slice(1).join('/');
    }
    const segments = path
      .replace(/\/+$/, '')
      .split('/')
      .filter(Boolean)
      .map((segment) => decodeURIComponent(segment));

    let key: string | undefined;
    let slug: string | undefined;
    if (segments[0]?.toLowerCase() === 'projects' && segments[2]?.toLowerCase() === 'repos') {
      key = segments[1];
      slug = segments[3];
    } else if (segments[0]?.toLowerCase() === 'scm') {
      key = segments[1];
      slug = segments[2];
    } else if (segments.length === 2) {
      key = segments[0];
      slug = segments[1];
    }
    slug = slug?.replace(/\.git$/i, '');
    if (!key || !slug || !SEGMENT.test(key) || !SEGMENT.test(slug)) throw invalid();

    const projectKey = key.toUpperCase();
    const repositorySlug = slug.toLowerCase();
    return {
      provider: 'BITBUCKET_SERVER',
      host: this.host,
      owner: projectKey,
      name: repositorySlug,
      canonicalUrl: `https://${this.host}/scm/${projectKey.toLowerCase()}/${repositorySlug}`,
      cloneUrl: `https://${this.host}/scm/${projectKey.toLowerCase()}/${repositorySlug}.git`,
    };
  }

  /** Personal HTTP access tokens only: project and repository tokens act as a bot with no email. */
  async validateCredential(token: UnreadableString): Promise<ValidatedCredential> {
    const { headers } = await this.call('/rest/api/1.0/application-properties', token);
    // The login, URL-encoded (`jane%40example.com`); it is not the user slug.
    const header = headers['x-ausername']?.trim() ?? '';
    let login = header;
    try {
      login = decodeURIComponent(header);
    } catch {
      // Keep the raw header; the lookup below fails closed if it is not a login.
    }
    if (!login) {
      throw new VcsProviderError(
        'BITBUCKET_CREDENTIAL_INVALID',
        'Bitbucket did not accept the token as an authenticated user',
        401
      );
    }
    const { body, facts } = await this.call(`/rest/api/1.0/users?filter=${encodeURIComponent(login)}&limit=25`, token, {
      answer: 'bitbucketUsers',
    });
    let name: string | undefined;
    let email = '';
    for (let index = 0; index < countOf((body ?? {}) as Paged); index += 1) {
      const candidate = fact(facts, `values[${index}].name`, 'resourceName');
      if (candidate?.toLowerCase() === login.toLowerCase()) {
        name = candidate;
        email = fact(facts, `values[${index}].emailAddress`, 'emailAddress') ?? '';
        break;
      }
    }
    if (!name || !email.includes('@')) throw this.personalTokenRequired();
    // Git over HTTPS authenticates with the login, not the slug. The login is the commit author
    // name too: free text (the display name) never comes back through the egress gateway.
    return { identityLogin: name, accountName: name, accountEmail: email };
  }

  // Display only, never a gate. Bitbucket pages carry no totals, so count the pages.
  async repositoryReach(token: UnreadableString, cacheKey: string): Promise<RepositoryReach> {
    const cached = this.cache.reach.get(cacheKey);
    if (cached && Date.now() - cached.at < REACH_TTL_MS) return cached.value;
    try {
      let count = 0;
      let start = 0;
      // Capped at 10k repositories; past that the count is a floor.
      for (let pageNumber = 0; pageNumber < 10; pageNumber += 1) {
        const page = (await this.call(`/rest/api/1.0/repos?permission=REPO_READ&limit=1000&start=${start}`, token)).body as Paged;
        count += countOf(page);
        if (page.isLastPage !== false || page.nextPageStart === undefined) break;
        start = page.nextPageStart;
      }
      const value = { repositoryOwner: null, repositoryCount: count };
      this.cache.reach.set(cacheKey, { at: Date.now(), value });
      return value;
    } catch {
      return { repositoryOwner: null, repositoryCount: null };
    }
  }

  /** Bitbucket's `name` filter only matches prefixes; the search API matches inside names. */
  async searchRepositories(token: UnreadableString, query: string, limit: number): Promise<ParsedRepository[]> {
    if (!query.trim()) {
      const { body, facts } = await this.call(`/rest/api/1.0/repos?permission=REPO_READ&limit=${limit}`, token, {
        answer: 'bitbucketRepos',
      });
      return this.listedRepositories(facts, 'values', countOf((body ?? {}) as Paged));
    }
    const { body, facts } = await this.call('/rest/search/latest/search', token, {
      method: 'POST',
      body: { query: query.trim(), entities: { repositories: { start: 0, limit } } },
      answer: 'bitbucketRepoSearch',
    });
    const found = ((body ?? {}) as { repositories?: Paged }).repositories ?? {};
    return this.listedRepositories(facts, 'repositories.values', countOf(found));
  }

  async inspectRepository(input: {
    repository: ParsedRepository;
    baseBranch?: string;
    token?: UnreadableString;
  }): Promise<RepositoryInspection> {
    const { repository, token } = input;
    const { body: repoBody, facts } = await this.call(this.repoPath(repository), token, { answer: 'bitbucketRepo' });
    const repo = (repoBody ?? {}) as BitbucketRepositoryFlags;
    let baseBranch = input.baseBranch;
    if (!baseBranch) {
      const branch = await this.call(`${this.repoPath(repository)}/branches/default`, token, {
        answer: 'bitbucketDefaultBranch',
      });
      baseBranch = fact(branch.facts, 'displayId', 'resourceName');
    }
    if (!baseBranch) {
      throw new VcsProviderError(
        'BITBUCKET_DEFAULT_BRANCH_MISSING',
        'Repository has no default branch',
        409
      );
    }
    await this.resolveBranchHead(token, repository, baseBranch);
    const canPush = token ? await this.hasWritePermission(token, repository) : false;
    const visibility = repo.public === true || repo.project?.public === true ? 'PUBLIC' : 'PRIVATE';
    const capabilities: CapabilityEvidence[] = [
      {
        capability: 'READ_REPOSITORY',
        state: 'PROVEN',
        source: token ? 'bitbucket-api-authenticated' : 'bitbucket-api-anonymous',
        detail: `Read and branch ${baseBranch} verified without remote mutation`,
        visibility,
      },
      {
        capability: 'PUSH_BRANCH',
        state: canPush ? 'INFERRED' : 'UNAVAILABLE',
        source: token ? 'bitbucket-repository-permissions' : 'anonymous',
        detail: canPush
          ? 'Bitbucket reports write permission; no write was attempted'
          : 'No write permission reported',
      },
      {
        capability: 'CREATE_PULL_REQUEST',
        state: canPush ? 'INFERRED' : 'UNAVAILABLE',
        source: 'bitbucket-required-permission',
        detail: canPush
          ? 'Repository write permission is required and will be proven only at runtime'
          : 'Pull request creation needs an authenticated writable branch',
      },
    ];
    return {
      repository: {
        ...repository,
        owner: fact(facts, 'project.key', 'resourceName')?.toUpperCase() || repository.owner,
        name: fact(facts, 'slug', 'resourceName') || repository.name,
      },
      visibility,
      defaultBranch: baseBranch,
      identityLogin: token ? 'credential' : null,
      capabilities,
      evidence: {
        apiRead: true,
        configuredBaseBranch: baseBranch,
        bitbucketWritePermission: canPush,
      },
    };
  }

  async createPullRequest(token: UnreadableString, input: PullRequestInput): Promise<PullRequestResult> {
    const repository = { slug: input.repository, project: { key: input.owner } };
    const draft = input.draft && (await this.supportsDrafts(token));
    const { body, facts } = await this.call(
      `/rest/api/1.0/projects/${encodeURIComponent(input.owner)}/repos/${encodeURIComponent(input.repository)}/pull-requests`,
      token,
      {
        method: 'POST',
        body: {
          title: input.title,
          description: input.body,
          fromRef: { id: `refs/heads/${input.head}`, repository },
          toRef: { id: `refs/heads/${input.base}`, repository },
          reviewers: [],
          ...(draft ? { draft: true } : {}),
        },
        answer: 'bitbucketPullRequest',
      }
    );
    const result = (body ?? {}) as BitbucketPullRequestNumbers;
    const url = fact(facts, 'links.self[0].href', 'httpsUrl');
    if (!url || typeof result.id !== 'number') {
      throw new VcsProviderError(
        'BITBUCKET_PULL_REQUEST_INVALID_RESPONSE',
        'Bitbucket returned an invalid pull request response',
        502
      );
    }
    return {
      url,
      number: result.id,
      draft: result.draft === true,
      head: fact(facts, 'fromRef.displayId', 'resourceName') || input.head,
      base: fact(facts, 'toRef.displayId', 'resourceName') || input.base,
    };
  }

  async inspectPullRequest(
    token: UnreadableString,
    repository: ParsedRepository,
    number: number
  ): Promise<PullRequestInspection> {
    const { body, facts } = await this.call(`${this.repoPath(repository)}/pull-requests/${number}`, token, {
      answer: 'bitbucketPullRequest',
    });
    const result = (body ?? {}) as BitbucketPullRequestNumbers;
    const url = fact(facts, 'links.self[0].href', 'httpsUrl');
    const state = fact(facts, 'state', 'externalId');
    if (!url || result.id !== number) {
      throw new VcsProviderError(
        'BITBUCKET_PULL_REQUEST_INVALID_RESPONSE',
        'Bitbucket returned an invalid pull request response',
        502
      );
    }
    return {
      url,
      number,
      state: state === 'MERGED' ? 'MERGED' : state === 'OPEN' ? 'OPEN' : 'CLOSED',
      draft: result.draft === true,
      head: fact(facts, 'fromRef.displayId', 'resourceName') || '',
      base: fact(facts, 'toRef.displayId', 'resourceName') || '',
      numberOfComments: result.properties?.commentCount || 0,
    };
  }

  async resolveBranchHead(
    token: UnreadableString | undefined,
    repository: ParsedRepository,
    branch: string
  ): Promise<string> {
    const { body, facts } = await this.call(
      `${this.repoPath(repository)}/branches?filterText=${encodeURIComponent(branch)}&boostMatches=true&limit=100`,
      token,
      { answer: 'bitbucketBranches' }
    );
    let match: { latestCommit?: string } | undefined;
    for (let index = 0; index < countOf((body ?? {}) as Paged); index += 1) {
      if (fact(facts, `values[${index}].displayId`, 'resourceName') === branch) {
        match = { latestCommit: fact(facts, `values[${index}].latestCommit`, 'externalId') };
        break;
      }
    }
    if (!match) {
      throw new VcsProviderError(
        'BITBUCKET_REPOSITORY_NOT_FOUND',
        'Repository or branch was not found for this credential',
        404
      );
    }
    if (!match.latestCommit || !/^[0-9a-f]{40}$/i.test(match.latestCommit)) {
      throw new VcsProviderError(
        'BITBUCKET_BRANCH_HEAD_INVALID',
        'Bitbucket did not return a valid branch head',
        502
      );
    }
    return match.latestCommit;
  }

  // Unused: first-parent history was read for the SDLC wiki (#1781), whose caller is gone. Kept commented out.
  // async listFirstParentHistory(
  //   token: string | undefined,
  //   repository: ParsedRepository,
  //   branch: string
  // ): Promise<FirstParentHistory> {
  //   // git reaches the host through HTTPS_PROXY (Squid); this check also covers a direct
  //   // connection and fails fast with a clear error.
  //   try {
  //     await assertHostIsExternal(this.host);
  //   } catch (error) {
  //     if (!(error instanceof SsrfBlockedError)) throw error;
  //     throw hostNotAllowedError();
  //   }
  //   return listFirstParentHistoryWithGit(this.git, {
  //     cloneUrl: repository.cloneUrl,
  //     branch,
  //     ...(token
  //       ? {
  //           authorization: {
  //             url: `https://${this.host}/`,
  //             header: `AUTHORIZATION: Bearer ${token}`,
  //           },
  //         }
  //       : {}),
  //     errorPrefix: 'BITBUCKET',
  //   });
  // }

  validatePullRequestUrl(repository: ParsedRepository, raw: string): boolean {
    try {
      const url = new URL(raw);
      const parts = url.pathname.split('/').filter(Boolean);
      return (
        url.protocol === 'https:' &&
        url.hostname.toLowerCase() === this.host &&
        parts[0] === 'projects' &&
        parts[1]?.toUpperCase() === repository.owner.toUpperCase() &&
        parts[2] === 'repos' &&
        parts[3]?.toLowerCase() === repository.name.toLowerCase() &&
        parts[4] === 'pull-requests' &&
        /^\d+$/.test(parts[5] || '')
      );
    } catch {
      return false;
    }
  }

  /**
   * The project's writable repositories, page by page, matched by slug. (Bitbucket's `name` filter
   * takes the display name, which does not come back through the egress gateway.)
   */
  private async hasWritePermission(token: UnreadableString, repository: ParsedRepository): Promise<boolean> {
    let start = 0;
    // Capped at 10k repositories in one project.
    for (let pageNumber = 0; pageNumber < 10; pageNumber += 1) {
      const { body, facts } = await this.call(
        `/rest/api/1.0/repos?projectkey=${encodeURIComponent(repository.owner)}&permission=REPO_WRITE&limit=1000&start=${start}`,
        token,
        { answer: 'bitbucketRepos' }
      );
      const page = (body ?? {}) as Paged;
      const found = this.listedRepositories(facts, 'values', countOf(page)).some(
        (value) =>
          value.name.toLowerCase() === repository.name.toLowerCase() &&
          value.owner.toUpperCase() === repository.owner.toUpperCase()
      );
      if (found) return true;
      if (page.isLastPage !== false || page.nextPageStart === undefined) return false;
      start = page.nextPageStart;
    }
    return false;
  }

  /** The repositories a listing answer names (`at`: the list's path), by their slug and project key facts. */
  private listedRepositories(facts: Facts, at: string, count: number): ParsedRepository[] {
    const repositories: ParsedRepository[] = [];
    for (let index = 0; index < count; index += 1) {
      const slug = fact(facts, `${at}[${index}].slug`, 'resourceName');
      const key = fact(facts, `${at}[${index}].project.key`, 'resourceName');
      if (slug && key) {
        repositories.push(this.parseRepositoryUrl(`https://${this.host}/projects/${key}/repos/${slug}/browse`));
      }
    }
    return repositories;
  }

  private async supportsDrafts(token: UnreadableString): Promise<boolean> {
    this.cache.version ??= this.call('/rest/api/1.0/application-properties', token, { answer: 'bitbucketVersion' })
      .then(({ facts }) => fact(facts, 'version', 'externalId') ?? null)
      .catch(() => null);
    const version = await this.cache.version;
    const [major = 0, minor = 0] = (version ?? '').split('.').map(Number);
    return major > DRAFT_MIN_VERSION[0] || (major === DRAFT_MIN_VERSION[0] && minor >= DRAFT_MIN_VERSION[1]);
  }

  private repoPath(repository: ParsedRepository): string {
    return `/rest/api/1.0/projects/${encodeURIComponent(repository.owner)}/repos/${encodeURIComponent(repository.name)}`;
  }

  private personalTokenRequired(): VcsProviderError {
    return new VcsProviderError(
      'BITBUCKET_PERSONAL_TOKEN_REQUIRED',
      'Use a personal HTTP access token: Bitbucket returned no user email for this token',
      400
    );
  }

  /**
   * One Bitbucket call through sendExternal (the egress gateway when there is one): the answer's
   * numbers and booleans as they are, its safe headers, and `answer`'s facts of its names and ids.
   */
  private async call(
    path: string,
    token: UnreadableString | undefined,
    options: { method?: 'GET' | 'POST'; body?: unknown; answer?: GatewayAnswerName } = {}
  ): Promise<{ body: unknown; headers: Record<string, string>; facts: Facts }> {
    let response;
    try {
      // The host is admin-entered: it must resolve outside (the gateway refuses inside addresses too).
      await assertHostIsExternal(this.host);
      response = await this.asSource(() => sendExternal({
        direct: {
          url: `https://${this.host}${path}`,
          method: options.method ?? 'GET',
          headers: {
            Accept: 'application/json',
            'User-Agent': 'xyne-spaces-sdlc',
            // Bitbucket rejects write calls without it as XSRF.
            'X-Atlassian-Token': 'no-check',
            ...(token ? { Authorization: unreadableText`Bearer ${token}` } : {}),
          },
        },
        // A GET sends none; the seal takes JSON.
        body: options.body ?? {},
        // Whose keys open the sealed token.
        ...(this.workspaceId ? { workspaceId: this.workspaceId } : {}),
        timeoutMs: 20_000,
        operation: 'bitbucket-sdlc',
      }));
    } catch (error) {
      if (error instanceof SsrfBlockedError) {
        throw hostNotAllowedError();
      }
      throw new VcsProviderError(
        'BITBUCKET_UNAVAILABLE',
        'Bitbucket is temporarily unavailable',
        503,
        true
      );
    }
    const headers = response.headers ?? {};
    if (response.status < 200 || response.status >= 300) throw this.responseError(response.status);
    if (!options.answer) return { body: response.body, headers, facts: {} };
    if (response.viaGateway && !this.workspaceId) {
      throw new Error('Bitbucket through the egress gateway: the adapter needs its workspace (forWorkspace)');
    }
    const facts = await gatewayAnswerFacts(options.answer, response, this.workspaceId ?? '');
    return { body: response.body, headers, facts };
  }

  /** Runs `fn` with the stored credential's source as the record its call is for. */
  private asSource<T>(fn: () => Promise<T>): Promise<T> {
    return this.sourceId ? runWithScopeParent({ kind: 'source', id: this.sourceId }, fn) : fn();
  }

  private responseError(status: number): VcsProviderError {
    if (status === 401) {
      return new VcsProviderError(
        'BITBUCKET_CREDENTIAL_INVALID',
        'Bitbucket rejected the credential',
        401
      );
    }
    if (status === 403) {
      return new VcsProviderError(
        'BITBUCKET_PERMISSION_REQUIRED',
        'Bitbucket access is forbidden for this credential',
        403
      );
    }
    if (status === 404) {
      return new VcsProviderError(
        'BITBUCKET_REPOSITORY_NOT_FOUND',
        'Repository or branch was not found for this credential',
        404
      );
    }
    if (status === 400 || status === 409) {
      return new VcsProviderError(
        'BITBUCKET_VALIDATION_FAILED',
        'Bitbucket rejected the repository operation',
        status === 409 ? 409 : 422
      );
    }
    return new VcsProviderError(
      'BITBUCKET_REQUEST_FAILED',
      `Bitbucket request failed with status ${status}`,
      status >= 500 ? 503 : 502,
      status >= 500
    );
  }
}
