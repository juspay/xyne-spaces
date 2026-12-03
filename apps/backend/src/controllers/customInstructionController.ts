import { api } from '@xyne/shared';
import { db } from '../database/client';
import { logger } from '../utils/logger';
import { USER_PREFERENCE_NOTIFICATION_DEFAULTS } from '../constants/userPreferenceDefaults';
import { ContractError, controller } from '@/framework/api';

/**
 * Get custom instruction for the authenticated user
 */
export const getCustomInstruction = controller(api.customInstruction.get, async (input) => {
  try {
    const userId = input.user?.id;
    
    if (!userId) {
      throw new ContractError(401, { error: 'Unauthorized' });
    }

    const userPreference = await db.userPreference.findUnique({
      where: { userId },
      select: {
        askai_custom_instruction: true,
        updatedAt: true,
      },
    });

    if (!userPreference) {
      return { instruction: null };
    }

    return { 
      instruction: userPreference.askai_custom_instruction,
      updatedAt: userPreference.updatedAt 
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[CustomInstruction] Error fetching custom instruction:', error);
    throw new ContractError(500, { error: 'Failed to fetch custom instruction' });
  }
});

/**
 * Save or update custom instruction for the authenticated user
 */
export const saveCustomInstruction = controller(api.customInstruction.save, async (input) => {
  try {
    const userId = input.user?.id;
    
    if (!userId) {
      throw new ContractError(401, { error: 'Unauthorized' });
    }

    const { instruction } = input.body;

    // Validation
    if (instruction !== null && instruction !== undefined && typeof instruction !== 'string') {
      throw new ContractError(400, { error: 'Instruction must be a string or null' });
    }

    // Upsert user preference
    const userPreference = await db.userPreference.upsert({
      where: { userId },
      update: {
        askai_custom_instruction: instruction ?? null,
      },
      create: {
        ...USER_PREFERENCE_NOTIFICATION_DEFAULTS,
        userId,
        workspaceId: input.user!.workspaceId!,
        askai_custom_instruction: instruction ?? null,
      },
      select: {
        askai_custom_instruction: true,
        updatedAt: true,
      },
    });

    logger.info(`[CustomInstruction] Saved custom instruction for user ${userId}`);
    return { 
      instruction: userPreference.askai_custom_instruction,
      updatedAt: userPreference.updatedAt 
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[CustomInstruction] Error saving custom instruction:', error);
    throw new ContractError(500, { error: 'Failed to save custom instruction' });
  }
});

/**
 * Delete custom instruction for the authenticated user
 */
export const deleteCustomInstruction = controller(api.customInstruction.delete, async (input) => {
  try {
    const userId = input.user?.id;
    
    if (!userId) {
      throw new ContractError(401, { error: 'Unauthorized' });
    }

    // Set to null instead of deleting the record
    await db.userPreference.update({
      where: { userId },
      data: {
        askai_custom_instruction: null,
      },
    });

    logger.info(`[CustomInstruction] Cleared custom instruction for user ${userId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    // If record doesn't exist, that's fine
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2025') {
      return { success: true };
    }

    logger.error('[CustomInstruction] Error clearing custom instruction:', error);
    throw new ContractError(500, { error: 'Failed to clear custom instruction' });
  }
});
