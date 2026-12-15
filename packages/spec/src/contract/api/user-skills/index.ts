import { route } from '../../../core/api-route.js';
import { derive } from '../../../core/extractors.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { z } from 'zod';

// The caller's own skills (dashboard login), plus the system skills in the list. Description and
// instructions are sealed (UserSkill): the controller checks them on facts (required, length caps;
// the client trims), and its messages are shown to the user.

const userSkill = z.object({
  userId: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  description: unreadableString().nullable(),
  instructions: unreadableString().nullable(),
  enabled: z.boolean(),
});
const skillName = z.object({ skillName: z.string().min(1) });
const text = z.string().optional();
const sealedText = unreadableString().optional();
/** What the controller checks: required (not empty) and the length caps. */
const skillTextFacts = { textIsEmpty: derive.textIsEmpty, rawLength: derive.rawLength } as const;

/** `/user-skills`: the caller's skills. Key order is the mount order. */
export const userSkills = route('/user-skills', {
  list: {
    method: 'GET',
    path: '',
    /** System skills first (always enabled), then the user's own. */
    response: z.object({
      // One row shape (the answer boundary does not look into unions): system skills have no
      // userId / workspaceId, and their texts are sent in the same sealed fields.
      skills: z.array(userSkill.partial({ userId: true, workspaceId: true }).extend({ isSystem: z.boolean() })),
    }),
  },
  /** Answers 201. At most MAX_SKILLS_PER_USER (20) per user; 409 for a name already taken. */
  create: {
    method: 'POST',
    path: '',
    body: z.object({ name: text, description: sealedText, instructions: sealedText }),
    sourceToDerived: { description: skillTextFacts, instructions: skillTextFacts },
    response: z.object({ skill: userSkill }),
  },
  /** The name is not editable. */
  update: {
    method: 'PUT',
    path: '/:skillName',
    params: skillName,
    body: z.object({ description: sealedText, instructions: sealedText }),
    sourceToDerived: { description: skillTextFacts, instructions: skillTextFacts },
    response: z.object({ skill: userSkill }),
  },
  delete: {
    method: 'DELETE',
    path: '/:skillName',
    params: skillName,
    response: z.object({ success: z.boolean() }),
  },
  enable: {
    method: 'PATCH',
    path: '/:skillName/enable',
    params: skillName,
    body: z.object({ enabled: z.boolean() }),
    response: z.object({ skill: userSkill }),
  },
});
