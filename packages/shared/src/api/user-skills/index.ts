import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// The caller's own skills (dashboard login), plus the system skills in the list. The text fields
// are checked by the controller (trimmed, required, length caps), as before: its messages are
// shown to the user.

const userSkill = z.object({
  userId: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  instructions: z.string().nullable(),
  enabled: z.boolean(),
});
const skillName = z.object({ skillName: z.string().min(1) });
const text = z.string().optional();

/** `/user-skills`: the caller's skills. Key order is the mount order. */
export const userSkills = route('/user-skills', {
  list: {
    method: 'GET',
    path: '',
    /** System skills first (always enabled), then the user's own. */
    response: z.object({
      skills: z.array(
        z.union([
          z.object({ name: z.string(), description: z.string(), instructions: z.string(), enabled: z.boolean(), isSystem: z.boolean() }),
          userSkill.extend({ isSystem: z.boolean() }),
        ]),
      ),
    }),
  },
  /** Answers 201. At most MAX_SKILLS_PER_USER (20) per user; 409 for a name already taken. */
  create: {
    method: 'POST',
    path: '',
    body: z.object({ name: text, description: text, instructions: text }),
    response: z.object({ skill: userSkill }),
  },
  /** The name is not editable. */
  update: {
    method: 'PUT',
    path: '/:skillName',
    params: skillName,
    body: z.object({ description: text, instructions: text }),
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
