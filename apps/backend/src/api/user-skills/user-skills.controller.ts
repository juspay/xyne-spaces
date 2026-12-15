import { UnreadableString, api } from '@xyne/spec';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { getSystemSkills } from '@/agents/xyne-ai/langfuse/system-skills';
import { createSkillTx } from '@/bypassAcl/transactions/userSkillsController';
import { ContractError, controller } from '@/framework/api';

export const MAX_SKILLS_PER_USER = 20;

/**
 * Get all skills for the authenticated user
 */
export const listSkills = controller(api.userSkills.list, async (input) => {
  try {
    const userId = input.user?.id;
    
    if (!userId) {
      throw new ContractError(401, { error: 'Unauthorized' });
    }

    const [systemSkills, userSkills] = await Promise.all([
      getSystemSkills(),
      db.userSkill.findMany({ where: { userId }, orderBy: { name: 'asc' } }),
    ]);

    const skills = [
      // System skills are plain text, sent in the same sealed fields as the user's own.
      ...systemSkills.map(s => ({
        ...s,
        description: UnreadableString.make(s.description),
        instructions: UnreadableString.make(s.instructions),
        enabled: true,
        isSystem: true,
      })),
      ...userSkills.map(s => ({ ...s, isSystem: false })),
    ];

    return { skills };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[UserSkills] Error fetching skills:', error);
    throw new ContractError(500, { error: 'Failed to fetch skills' });
  }
});

/**
 * Create a new skill for the authenticated user
 */
export const createSkill = controller(api.userSkills.create, async (input, reply) => {
  const { name, description, instructions } = input.body;
  
  try {
    const userId = input.user?.id;
    const workspaceId = input.user?.workspaceId;

    if (!userId || !workspaceId) {
      throw new ContractError(401, { error: 'Unauthorized' });
    }

    const trimmedName = name?.trim() || '';
    // Description and instructions are sealed: checked on their facts (none = empty). The client trims them.
    const descriptionFacts = input.derived?.fields.description;
    const instructionsFacts = input.derived?.fields.instructions;

    // Validation - all fields are mandatory
    if (!trimmedName) {
      throw new ContractError(400, { error: 'Name is required' });
    }
    if (trimmedName.length > 50) {
      throw new ContractError(400, { error: 'Name must be 50 characters or less' });
    }
    if (!description || !descriptionFacts || descriptionFacts.textIsEmpty) {
      throw new ContractError(400, { error: 'Description is required' });
    }
    if (descriptionFacts.rawLength > 1000) {
      throw new ContractError(400, { error: 'Description must be 1000 characters or less' });
    }
    if (!instructions || !instructionsFacts || instructionsFacts.textIsEmpty) {
      throw new ContractError(400, { error: 'Instructions are required' });
    }
    if (instructionsFacts.rawLength > 10000) {
      throw new ContractError(400, { error: 'Instructions must be 10000 characters or less' });
    }

    // Check maximum skill count and create skill atomically
    const skill = await createSkillTx(userId, trimmedName, description, instructions, workspaceId);

    logger.info(`[UserSkills] Created skill '${skill.name}' for user ${userId}`);
    reply.status(201);
    return { skill };
  } catch (error: any) {
    if (error instanceof ContractError) throw error;
    // Handle maximum skills limit reached
    if (error.code === 'MAX_SKILLS_REACHED') {
      throw new ContractError(400, { 
        error: `Maximum limit of ${MAX_SKILLS_PER_USER} skills reached. Please delete an existing skill first.` 
      });
    }
    // Handle unique constraint violation
    if (error.code === 'P2002') {
      const skillNameForError = name?.trim() || name || 'unnamed';
      throw new ContractError(409, { 
        error: `A skill with the name "${skillNameForError}" already exists. Please choose a different name.` 
      });
    }
    logger.error('[UserSkills] Error creating skill:', error);
    throw new ContractError(500, { error: 'Failed to create skill' });
  }
});

/**
 * Update an existing skill for the authenticated user
 */
export const updateSkill = controller(api.userSkills.update, async (input) => {
  try {
    const userId = input.user?.id;
    const { skillName } = input.params;
    
    if (!userId) {
      throw new ContractError(401, { error: 'Unauthorized' });
    }

    const { description, instructions } = input.body;

    // Sealed: checked on their facts (none = empty). The client trims them.
    const descriptionFacts = input.derived?.fields.description;
    const instructionsFacts = input.derived?.fields.instructions;

    // Validation - all fields are mandatory (name is not editable)
    if (!description || !descriptionFacts || descriptionFacts.textIsEmpty) {
      throw new ContractError(400, { error: 'Description is required' });
    }
    if (descriptionFacts.rawLength > 1000) {
      throw new ContractError(400, { error: 'Description must be 1000 characters or less' });
    }
    if (!instructions || !instructionsFacts || instructionsFacts.textIsEmpty) {
      throw new ContractError(400, { error: 'Instructions are required' });
    }
    if (instructionsFacts.rawLength > 10000) {
      throw new ContractError(400, { error: 'Instructions must be 10000 characters or less' });
    }

    // Update skill using composite key
    const skill = await db.userSkill.update({
      where: {
        userId_name: {
          userId,
          name: skillName,
        },
      },
      data: {
        description,
        instructions,
      },
    });

    logger.info(`[UserSkills] Updated skill '${skill.name}' for user ${userId}`);
    return { skill };
  } catch (error: any) {
    if (error instanceof ContractError) throw error;
    // Handle not found
    if (error.code === 'P2025') {
      throw new ContractError(404, { error: 'Skill not found' });
    }
    logger.error('[UserSkills] Error updating skill:', error);
    throw new ContractError(500, { error: 'Failed to update skill' });
  }
});

/**
 * Delete a skill for the authenticated user
 */
export const deleteSkill = controller(api.userSkills.delete, async (input) => {
  try {
    const userId = input.user?.id;
    const { skillName } = input.params;
    
    if (!userId) {
      throw new ContractError(401, { error: 'Unauthorized' });
    }

    // Delete skill using composite key
    await db.userSkill.delete({
      where: {
        userId_name: {
          userId,
          name: skillName,
        },
      },
    });

    logger.info(`[UserSkills] Deleted skill '${skillName}' for user ${userId}`);
    return { success: true };
  } catch (error: any) {
    if (error instanceof ContractError) throw error;
    // Handle not found
    if (error.code === 'P2025') {
      throw new ContractError(404, { error: 'Skill not found' });
    }
    logger.error('[UserSkills] Error deleting skill:', error);
    throw new ContractError(500, { error: 'Failed to delete skill' });
  }
});

/**
 * Toggle skill enabled status
 */
export const setSkillEnabled = controller(api.userSkills.enable, async (input) => {
  try {
    const userId = input.user?.id;
    const { skillName } = input.params;
    const { enabled } = input.body;
    
    if (!userId) {
      throw new ContractError(401, { error: 'Unauthorized' });
    }

    if (typeof enabled !== 'boolean') {
      throw new ContractError(400, { error: 'Enabled must be a boolean' });
    }

    // Update skill using composite key
    const skill = await db.userSkill.update({
      where: {
        userId_name: {
          userId,
          name: skillName,
        },
      },
      data: { enabled },
    });

    logger.info(`[UserSkills] ${enabled ? 'Enabled' : 'Disabled'} skill '${skillName}' for user ${userId}`);
    return { skill };
  } catch (error: any) {
    if (error instanceof ContractError) throw error;
    // Handle not found
    if (error.code === 'P2025') {
      throw new ContractError(404, { error: 'Skill not found' });
    }
    logger.error('[UserSkills] Error toggling skill:', error);
    throw new ContractError(500, { error: 'Failed to update skill' });
  }
});