import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// ─── SDLC service-to-service routes (/internal/sdlc/...): claw-auth only. ──────────────────────
// claw-auth's service assertion is their login, run by the controller as an access check, so they are
// `public` in the auth map. Bodies are open here: the controller checks them after the login.

const body = z.unknown();

/** `/internal/sdlc/agent`: what a Claw run needs from an SDLC hub. Key order is the mount order. */
const agent = route('/agent', {
  // DISABLED: nothing calls it.
  // /** A repository's run context for the acting user in its workspace. */
  // repositoryContext: {
  //   method: 'POST',
  //   path: '/repository-context',
  //   body,
  //   response: z.object({ success: z.literal(true), context: z.unknown() }),
  // },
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
  // DISABLED: nothing calls it.
  // /** An agent's Spaces app was installed: hub-created agents join their hubs (how many). */
  // registered: {
  //   method: 'POST',
  //   path: '/registered',
  //   body,
  //   response: z.object({ success: z.literal(true), hubs: z.number() }),
  // },
});

/** `/internal/sdlc`: SDLC routes for claw-auth. Key order is the mount order. */
export const sdlc = route('/sdlc', {
  agent,
});
