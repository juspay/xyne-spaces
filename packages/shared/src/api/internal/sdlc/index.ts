import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── SDLC service-to-service routes (/internal/sdlc/...): Claw and claw-auth only. ─────────────
// Their login is the S2S key check app.ts has always used for them (INTERNAL_S2S_KEY or
// XYNE_CLAW_S2S_KEY), run by the controller as an access check, so they are `public` in the auth
// map. Bodies are open here: the controller checks them with the schemas it always has, after the
// key check, with the same answers.

const body = z.unknown();

/** `/internal/sdlc/agent`: what a Claw run needs from an SDLC hub. Key order is the mount order. */
const agent = route('/agent', {
  /** A repository's run context for the acting user in its workspace. */
  repositoryContext: {
    method: 'POST',
    path: '/repository-context',
    body,
    response: z.object({ success: z.literal(true), context: z.unknown() }),
  },
  /** The hub's Knowledge Files and skills, for every run that starts in the hub. */
  hubKnowledge: {
    method: 'POST',
    path: '/hub-knowledge',
    body,
    response: z
      .object({
        success: z.literal(true),
        documents: z.array(z.unknown()),
        files: z.array(z.unknown()),
        skills: z.array(z.unknown()),
        isHubAdmin: z.boolean().optional(),
      })
      .loose(),
  },
  /** Links a skill created during a hub run to its hub; `linked` is false when the hub is unknown. */
  hubSkill: {
    method: 'POST',
    path: '/hub-skill',
    body,
    response: z.object({ linked: z.boolean() }),
  },
  /** An agent's Spaces app was installed: hub-created agents join their hubs (how many). */
  registered: {
    method: 'POST',
    path: '/registered',
    body,
    response: z.object({ success: z.literal(true), hubs: z.number() }),
  },
});

/** `/internal/sdlc/artifact-versions`: a hub's artifacts and their version history. */
const artifactVersions = route('/artifact-versions', {
  /** The hub's current artifacts. */
  currentList: {
    method: 'POST',
    path: '/current/list',
    body,
    response: z.object({ success: z.literal(true), artifacts: z.array(z.unknown()) }),
  },
  /** One artifact as Markdown, or one of its versions (`versionId`). */
  currentRead: {
    method: 'POST',
    path: '/current/read',
    body,
    response: z.record(z.string(), z.unknown()),
  },
  /** An artifact's versions, newest first (`limit` 1 to 25, `cursor`). */
  list: {
    method: 'POST',
    path: '/list',
    body,
    response: z.record(z.string(), z.unknown()),
  },
});

/** `/internal/sdlc/vcs`: where a run's repository lives, and pull requests for a run. */
const vcs = route('/vcs', {
  /**
   * A repository's clone address and base branch, and the name and email its commits carry.
   * No login, token or key: a sandbox's git goes through git-gateway, which holds the
   * credentials. The answer is cut to exactly these fields before it is sent.
   */
  repositoryAccess: {
    method: 'POST',
    path: '/repository-access',
    body,
    response: z.object({
      success: z.literal(true),
      repository: z.object({ name: z.string(), cloneUrl: z.string(), baseBranch: z.string() }),
      identity: z.object({ name: z.string(), email: z.string() }).nullable(),
    }),
  },
  /** Opens a pull request (201). */
  pullRequests: {
    method: 'POST',
    path: '/pull-requests',
    body,
    response: z.object({ success: z.literal(true), pullRequest: z.unknown() }),
  },
});

/** `/internal/sdlc/wiki`: the hub's wiki pages. */
const wiki = route('/wiki', {
  pagesList: {
    method: 'POST',
    path: '/pages/list',
    body,
    response: z.object({ success: z.literal(true), pages: z.array(z.unknown()) }),
  },
  pagesWrite: {
    method: 'POST',
    path: '/pages/write',
    body,
    response: z.object({ success: z.literal(true), page: z.unknown() }),
  },
});

/** `/internal/sdlc`: SDLC routes for Claw and claw-auth. Key order is the mount order. */
export const sdlc = route('/sdlc', {
  agent,
  artifactVersions,
  vcs,
  wiki,
});
