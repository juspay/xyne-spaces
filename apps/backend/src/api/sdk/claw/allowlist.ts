/**
 * Which claw-auth routes the SDK may reach through `/api/sdk/v3/claw/api/*`.
 *
 * Deny by default. A path is matched against the part after claw-auth's
 * `/claw/api/v1` prefix; denies are checked before allows, so a deny carves an
 * exception out of a broad allow.
 *
 * The proxy acts as the signed-in user's own session, so claw-auth's ACL still
 * decides every call, and its data plane checks the client's device signature on
 * whatever needs one. This list is about *surface*, not permission: it keeps out
 * routes that are not for people at all (pod callbacks, webhooks, OAuth
 * redirects, the CLI device flow), the admin screens, and what is done only in
 * the browser with a passkey (approving a device, typing in a credential,
 * setting up or changing a scheduled job, a standing delegation). What only
 * takes something away (pausing, cancelling or deleting a job, revoking a
 * delegation, removing a credential) stays open.
 *
 * Patterns: `:name` matches one segment, a trailing `**` matches the rest of the
 * path (one segment or more).
 */

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface Rule {
  readonly methods: readonly Method[] | '*';
  readonly pattern: string;
}

const ANY = '*' as const;

function rule(pattern: string, methods: readonly Method[] | '*' = ANY): Rule {
  return { methods, pattern };
}

/** A mount and everything under it. */
function mount(prefix: string, methods: readonly Method[] | '*' = ANY): Rule[] {
  return [rule(prefix, methods), rule(`${prefix}/**`, methods)];
}

const ALLOW: readonly Rule[] = [
  // Agent authoring and use. Stored prompts and skill files come back as text markers, which the
  // client opens with /texts/open and its device signature.
  ...mount('/agents'),
  ...mount('/subagents'),
  ...mount('/skills'),
  rule('/tools', ['GET']),
  rule('/tools/available', ['GET']),
  ...mount('/memory'),
  ...mount('/knowledge-base'),

  // Chat and runs: a turn's task intake, the run itself (approved by the client's device
  // signature), its stream keys, opening history, the /live rejoin stream, tool approvals, chat
  // projects and attachments.
  ...mount('/agent-chat'),
  ...mount('/runs'),
  rule('/run/stream/cancel', ['POST']),

  // Stored texts: sealed by the client to the data plane's intake key, opened for its Claw transit key.
  rule('/texts/intake', ['POST']),
  rule('/texts/open', ['POST']),
  rule('/texts/versions', ['POST']),

  // Whether the client's device key is approved yet. Approving one is done in the browser.
  rule('/devices/list', ['POST']),

  // Scheduled jobs: reading them, and pausing, cancelling or deleting one. Creating, changing
  // (target channel, schedule, task) or resuming one is done in the browser.
  rule('/scheduled-jobs', ['GET']),
  rule('/scheduled-jobs/runs', ['GET']),
  rule('/scheduled-jobs/:id', ['GET', 'DELETE']),
  rule('/scheduled-jobs/:id/pause', ['POST']),
  rule('/scheduled-jobs/:id/cancel', ['POST']),
  ...mount('/conversation-artifacts'),

  // The caller's own account: identity, connections, connector sign-in.
  rule('/users/me', ['GET']),
  rule('/users', ['GET']),
  rule('/users/:userId', ['GET']),
  ...mount('/users/:userId/connections'),
  // A connector's sign-in: where its credential goes (no secret), then the start the client signs.
  rule('/users/:userId/oauth/:provider/intake', ['GET']),
  rule('/users/:userId/oauth/:provider/authorize', ['POST']),
  // The connector catalog and its credential forms (the review queue is for org admins).
  rule('/servers', ['GET']),
  rule('/servers/credential-fields', ['GET']),
  ...mount('/settings', ['GET']),

  // Everything else a user does in Claw that the SDK covers.
  ...mount('/artifact-apps'),
  ...mount('/design-systems'),
  ...mount('/design-shares'),
  ...mount('/spaces'),
  ...mount('/organizations', ['GET']),
  rule('/agent-warm/:slug', ['POST']),
  ...mount('/sandbox', ['GET']),
];

const DENY: readonly Rule[] = [
  // Admin-only, kept out of the SDK by design (claw-auth would refuse a
  // non-admin anyway).
  rule('/agents/:slug/promote'),
  rule('/agents/:slug/demote'),
  rule('/agents/requests/**'),
  rule('/skills/:slug/promote'),
  rule('/skills/:slug/demote'),
  rule('/memory/reviews'),
  rule('/memory/reviews/**'),
  rule('/memory/review/**'),
  rule('/memory/batches/:id/approve'),
  rule('/memory/batches/:id/reject'),
  rule('/memory/banks/:agent/retention-sweep'),
  rule('/sandbox/repos/:key'),

  // Done in the browser only. Typing in a credential: its intake key, and every route that saves or
  // shares one (an intake key is also handed out elsewhere, so the saving routes are what is shut).
  rule('/users/:userId/connections/intake'),
  rule('/users/:userId/connections', ['POST', 'PUT', 'PATCH']),
  rule('/agents/:slug/mcp/connections/intake'),
  rule('/agents/:slug/mcp/connections', ['POST', 'PUT', 'PATCH']),
  rule('/subagents/:name/mcp/connections/intake'),
  rule('/subagents/:name/mcp/connections', ['POST', 'PUT', 'PATCH']),
  rule('/agents/:slug/provider-credentials', ['POST', 'PUT', 'PATCH']),
  rule('/agents/:slug/provider-credentials/:provider/intake'),
  rule('/agents/:slug/provider-credentials/:provider/share'),
  // A standing delegation, which a scheduled job runs on without a browser: granting one, and
  // deciding a request for one. Revoking a delegation request stays open.
  rule('/agents/:slug/delegation-grants', ['POST', 'PUT', 'PATCH', 'DELETE']),
  rule('/agents/:slug/delegation-grants/**', ['POST', 'PUT', 'PATCH', 'DELETE']),
  rule('/agents/:slug/delegation-requests', ['POST', 'PUT', 'PATCH', 'DELETE']),
  rule('/agents/:slug/delegation-requests/:grantId/decision'),
];

/**
 * Relayed POSTs that only read, so they do not count under the `sdkWrite` rate limit: whether the
 * client's device is approved, and opening stored texts or listing their versions, which a Claw
 * chat does on every turn; and the models a saved LiteLLM key may use.
 */
const READS: readonly Rule[] = [
  rule('/devices/list', ['POST']),
  rule('/texts/open', ['POST']),
  rule('/texts/versions', ['POST']),
  rule('/agents/:slug/provider-credentials/litellm/models', ['POST']),
];

/** Lower-case ASCII letters only, as a case-insensitive JavaScript RegExp (Express's routes) compares them. */
function foldCase(value: string): string {
  return value.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

function matches(pattern: string, segments: readonly string[]): boolean {
  const parts = pattern.split('/').filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === '**') return segments.length > i;
    const segment = segments[i];
    if (segment === undefined) return false;
    if (part.startsWith(':')) continue;
    if (foldCase(part) !== foldCase(segment)) return false;
  }
  return segments.length === parts.length;
}

function hit(rules: readonly Rule[], method: Method, segments: readonly string[]): boolean {
  return rules.some(
    (r) => (r.methods === ANY || r.methods.includes(method)) && matches(r.pattern, segments),
  );
}

/**
 * Split a request path into decoded segments, or `undefined` when it cannot be
 * forwarded safely: dot segments, empty segments, or an encoded `/` or `\` that
 * would change which route claw-auth resolves.
 */
export function clawPathSegments(path: string): string[] | undefined {
  if (!path.startsWith('/')) return undefined;
  const raw = path.slice(1).split('/');
  if (raw.length === 1 && raw[0] === '') return undefined;
  const segments: string[] = [];
  for (const segment of raw) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return undefined;
    }
    if (!decoded || decoded === '.' || decoded === '..' || /[/\\]/.test(decoded)) return undefined;
    segments.push(decoded);
  }
  return segments;
}

/**
 * Whether a relayed request writes, for the `sdkWrite` rate limit: any method but GET, except the
 * reads in READS. `segments` are the request's Claw path segments, decoded (the route's `s1`..`s7`).
 */
export function isClawWrite(method: string, segments: readonly string[]): boolean {
  const upper = method.toUpperCase() as Method;
  if (upper === 'GET' || (upper as string) === 'HEAD') return false;
  return !hit(READS, upper, segments);
}

/** Whether `method path` (relative to claw-auth's `/claw/api/v1`) may be proxied. */
export function isClawRouteAllowed(method: string, path: string): boolean {
  const upper = method.toUpperCase() as Method;
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(upper)) return false;
  const segments = clawPathSegments(path);
  if (!segments) return false;
  if (hit(DENY, upper, segments)) return false;
  return hit(ALLOW, upper, segments);
}
