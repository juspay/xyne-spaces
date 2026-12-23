import type { Prisma } from '@prisma/client';
import type { Readable } from 'node:stream';
import { UserManagementService } from '../services/userManagementService';
import { getStorageService } from '../services/storage';
import { api } from '@xyne/spec';
import { logger } from '../utils/logger';
import { setSafeInlineImageHeaders } from '../utils/safeAttachmentDownload';
import { DatabaseClient } from '@/database/client';
import { isClientFileEncryption } from '@/middleware/clientFileEncryption';
import { ContractError, controller, file } from '@/framework/api';
import { userActivationService } from '@/services/userActivationService';
import { UserStatus } from '@xyne/shared';
import { currentRequest } from '@/database/tenant/context';
import { uploadConfig } from '../middleware/upload';

const storageService = getStorageService();
const userManagementService = UserManagementService.getInstance();

/** One page of the workspace directory (`limit` 1-400, default 10; `offset`, default 0). */
async function listDirectoryPage(query: { limit?: unknown; offset?: unknown }) {
  try {
    const limit = query.limit ? parseInt(query.limit as string) : 10;
    const offset = query.offset ? parseInt(query.offset as string) : 0;

    // Validate pagination parameters
    if (limit < 1 || limit > 400) {
      throw new ContractError(400, { error: 'Limit must be between 1 and 400' });
    }

    if (offset < 0) {
      throw new ContractError(400, { error: 'Offset must be non-negative' });
    }

    // Directory fields only (id, name, picture, status), selected in the query itself.
    return await userManagementService.listDirectoryUsers({
      page: Math.floor(offset / limit) + 1,
      pageSize: limit
    });
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error getting all users:', error);
    throw new ContractError(500, { error: 'Internal server error' });
  }
}

export class UserManagementController {
  private static instance: UserManagementController;

  private constructor() {}

  public static getInstance(): UserManagementController {
    if (!UserManagementController.instance) {
      UserManagementController.instance = new UserManagementController();
    }
    return UserManagementController.instance;
  }

  /**
   * Get all users with pagination (GET /api/users)
   */
  listUsers = controller(api.users.list, async (input) => listDirectoryPage(input.query));

  /**
   * The same list for GET /api/user-management/users, behind the URL ACL as that path always was
   * (app.ts's /api/user-management mount ran it first).
   */
  getAllUsers = controller(api.userManagement.users, async (input) => listDirectoryPage(input.query));

  /**
   * Update user status (activate/deactivate)
   */
  updateUserStatus = controller(api.userManagement.updateUserStatus, { workspaceScoped: true }, async (input) => {
    try {
      const { id } = input.params;
      const status = input.body.status as string | undefined;

      if (!status || !['ACTIVE', 'INACTIVE'].includes(status)) {
        throw new ContractError(400, { error: 'Invalid status. Must be ACTIVE or INACTIVE' });
      }

      // Ensure the target user belongs to the caller's workspace
      const targetUser = await userManagementService.getUser(id);
      if (!targetUser || targetUser.workspaceId !== input.user!.workspaceId) {
        throw new ContractError(404, { error: 'User not found' });
      }

      // The one way to (de)activate a user: status, leftAt, groups and assignment, tickets, logins and keys.
      const { failed } = await userActivationService.bulkUpdateUserStatus([id], status as UserStatus, targetUser.workspaceId);
      if (failed.length > 0) throw new Error(failed[0].error);
      const updatedUser = (await userManagementService.getUser(id))!;

      return {
        id: updatedUser.id,
        name: updatedUser.name,
        email: updatedUser.email,
        status: updatedUser.status,
        createdAt: updatedUser.createdAt,
        updatedAt: updatedUser.updatedAt
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error updating user status:', error);
      if (error instanceof Error && error.message.includes('not found')) {
        throw new ContractError(404, { error: 'User not found' });
      } else {
        throw new ContractError(500, { error: 'Internal server error' });
      }
    }
  });

  /** GET /api/auth/permissions (untyped): the typed /user-management/permissions answer. */

  getCurrentUserRoles = controller(api.auth.roles, async (input) => {
    try {
      if (!input.user) {
        throw new ContractError(401, { error: 'User not authenticated' });
      }
      const roleIds = await userManagementService.getCurrentUserRoleIds(
        input.user.id,
        input.user.workspaceId,
      );
      return { success: true, roleIds };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error getting current user roles:', error);
      throw new ContractError(500, { success: false, error: 'Internal server error' });
    }
  });

  // ==================== GROUP MANAGEMENT METHODS ====================

  /**
   * Update a user group
   */
  updateGroup = controller(api.userManagement.updateGroup, { workspaceScoped: true }, async (input) => {
    try {
      const { id } = input.params;
      const { name, alias, description } = input.body;

      if (name !== undefined && (typeof name !== 'string' || name.trim().length === 0)) {
        throw new ContractError(400, { error: 'Group name must be a non-empty string' });
      }

      if (alias !== undefined && typeof alias !== 'string') {
        throw new ContractError(400, { error: 'Alias must be a string' });
      }

      if (description !== undefined && typeof description !== 'string') {
        throw new ContractError(400, { error: 'Description must be a string' });
      }

      // Ensure the target group belongs to the caller's workspace
      const existingGroup = await userManagementService.getUserGroup(id);
      if (!existingGroup || existingGroup.workspaceId !== input.user!.workspaceId) {
        throw new ContractError(404, { error: 'Group not found' });
      }

      const updateData: { name?: string; alias?: string | null; description?: string | null } = {};
      if (name !== undefined) updateData.name = (name as string).trim();
      if (alias !== undefined) updateData.alias = (alias as string | null)?.trim() || null;
      if (description !== undefined) updateData.description = (description as string | null)?.trim() || null;

      const group = await userManagementService.updateUserGroup(id, updateData);

      return {
        id: group.id,
        name: group.name,
        alias: group.alias,
        description: group.description,
        createdAt: group.createdAt,
        updatedAt: group.updatedAt
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error updating group:', error);
      if (error instanceof Error) {
        if (error.message.includes('not found')) {
          throw new ContractError(404, { error: 'Group not found' });
        } else if (error.message.includes('unique')) {
          throw new ContractError(400, { error: 'Group name already exists' });
        } else {
          throw new ContractError(500, { error: 'Internal server error' });
        }
      } else {
        throw new ContractError(500, { error: 'Internal server error' });
      }
    }
  });

  /**
   * Delete a user group
   */
  deleteGroup = controller(api.userManagement.deleteGroup, { workspaceScoped: true }, async (input) => {
    try {
      const { id } = input.params;

      // Ensure the target group belongs to the caller's workspace
      const existingGroup = await userManagementService.getUserGroup(id);
      if (!existingGroup || existingGroup.workspaceId !== input.user!.workspaceId) {
        throw new ContractError(404, { error: 'Group not found' });
      }

      await userManagementService.deleteUserGroup(id);

      return { message: 'Group deleted successfully' };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error deleting group:', error);
      if (error instanceof Error) {
        if (error.message.includes('not found')) {
          throw new ContractError(404, { error: 'Group not found' });
        } else if (error.message.includes('Cannot delete')) {
          throw new ContractError(400, { error: error.message });
        } else {
          throw new ContractError(500, { error: 'Internal server error' });
        }
      } else {
        throw new ContractError(500, { error: 'Internal server error' });
      }
    }
  });

  /**
   * Deactivate a user group (soft delete)
   */
  deactivateGroup = controller(api.userManagement.deactivateGroup, { workspaceScoped: true }, async (input) => {
    try {
      const { id } = input.params;

      await userManagementService.deactivateUserGroup(id);

      return { message: 'Group deactivated successfully' };
    } catch (error) {
      logger.error('Error deactivating group:', error);
      if (error instanceof Error) {
        if (error.message.includes('not found')) {
          throw new ContractError(404, { error: 'Group not found' });
        } else {
          throw new ContractError(500, { error: 'Internal server error' });
        }
      } else {
        throw new ContractError(500, { error: 'Internal server error' });
      }
    }
  });

  /**
   * Reactivate a user group
   */
  reactivateGroup = controller(api.userManagement.reactivateGroup, { workspaceScoped: true }, async (input) => {
    try {
      const { id } = input.params;

      await userManagementService.reactivateUserGroup(id);

      return { message: 'Group reactivated successfully' };
    } catch (error) {
      logger.error('Error reactivating group:', error);
      if (error instanceof Error) {
        if (error.message.includes('not found')) {
          throw new ContractError(404, { error: 'Group not found' });
        } else {
          throw new ContractError(500, { error: 'Internal server error' });
        }
      } else {
        throw new ContractError(500, { error: 'Internal server error' });
      }
    }
  });

  /**
   * Assign user to group
   */
  assignUserToGroup = controller(api.userManagement.assignUserToGroup, { workspaceScoped: true }, async (input) => {
    try {
      const { groupId, userId } = input.params;

      // Ensure both the target user and group belong to the caller's workspace
      const [targetUser, targetGroup] = await Promise.all([
        userManagementService.getUser(userId),
        userManagementService.getUserGroup(groupId),
      ]);
      if (!targetUser || targetUser.workspaceId !== input.user!.workspaceId) {
        throw new ContractError(404, { error: 'User not found' });
      }
      if (!targetGroup || targetGroup.workspaceId !== input.user!.workspaceId) {
        throw new ContractError(404, { error: 'Group not found' });
      }

      const result = await userManagementService.assignUserToGroup(userId, groupId);

      if (!result.success) {
        if (result.message.includes('not found')) {
          throw new ContractError(404, { error: result.message });
        } else {
          throw new ContractError(400, { error: result.message });
        }
      }

      return { message: 'User assigned to group successfully' };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error assigning user to group:', error);
      throw new ContractError(500, { error: 'Internal server error' });
    }
  });

  /**
   * Remove user from group (assign to default group)
   */
  removeUserFromGroup = controller(api.userManagement.removeUserFromGroup, { workspaceScoped: true }, async (input) => {
    try {
      const { groupId, userId } = input.params;

      // Ensure both the target user and group belong to the caller's workspace
      const [targetUser, targetGroup] = await Promise.all([
        userManagementService.getUser(userId),
        userManagementService.getUserGroup(groupId),
      ]);
      if (!targetUser || targetUser.workspaceId !== input.user!.workspaceId) {
        throw new ContractError(404, { error: 'User not found' });
      }
      if (!targetGroup || targetGroup.workspaceId !== input.user!.workspaceId) {
        throw new ContractError(404, { error: 'Group not found' });
      }

      const result = await userManagementService.removeUserFromGroup(userId, groupId);

      if (!result.success) {
        if (result.message.includes('not found')) {
          throw new ContractError(404, { error: result.message });
        } else {
          throw new ContractError(400, { error: result.message });
        }
      }

      return { message: 'User removed from group successfully' };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error removing user from group:', error);
      throw new ContractError(500, { error: 'Internal server error' });
    }
  });

  // ==================== GROUP PERMISSION MANAGEMENT METHODS ====================

  /**
   * Save the current user's questionnaire response.
   */
  saveQuestionnaireResponse = controller(api.users.saveQuestionnaire, async (input) => {
    try {
      const userId = input.user?.id;
      const workspaceId = input.user?.workspaceId;
      if (!userId || !workspaceId) {
        throw new ContractError(401, { error: 'Unauthorized' });
      }

      const { questionnaireType, payload } = input.body;

      if (typeof questionnaireType !== 'string' || !questionnaireType.trim()) {
        throw new ContractError(400, { error: 'questionnaireType is required' });
      }

      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new ContractError(400, { error: 'payload must be an object' });
      }

      const type = questionnaireType.trim();
      const questionnairePayload = payload as Prisma.InputJsonValue;
      const prisma = DatabaseClient.getInstance();
      const normalizedEmail =
        type === 'onboarding'
          ? (
              await prisma.user.findUnique({
                where: { id: userId },
                select: { email: true },
              })
            )?.email.toLowerCase().trim()
          : undefined;

      if (type === 'onboarding' && !normalizedEmail) {
        throw new ContractError(400, { error: 'User email is required for onboarding questionnaire' });
      }

      if (type === 'onboarding') {
        const saved = await prisma.questionnaireResponse.upsert({
          where: {
            email_questionnaireType: {
              email: normalizedEmail!,
              questionnaireType: type,
            },
          },
          update: {
            workspaceId,
            userId,
            payload: questionnairePayload,
            updatedAt: new Date(),
          },
          create: {
            workspaceId,
            userId,
            email: normalizedEmail,
            questionnaireType: type,
            payload: questionnairePayload,
          },
        });

        return {
          id: saved.id,
          questionnaireType: saved.questionnaireType,
          payload: saved.payload,
        };
      }

      const saved = await prisma.questionnaireResponse.upsert({
        where: {
          workspaceId_questionnaireType_userId: {
            workspaceId,
            questionnaireType: type,
            userId,
          },
        },
        update: {
          payload: questionnairePayload,
          updatedAt: new Date(),
        },
        create: {
          workspaceId,
          userId,
          email: null,
          questionnaireType: type,
          payload: questionnairePayload,
        },
      });

      return {
        id: saved.id,
        questionnaireType: saved.questionnaireType,
        payload: saved.payload,
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error saving questionnaire response:', error);
      throw new ContractError(500, { error: 'Failed to save questionnaire response' });
    }
  });

  /**
   * Upload profile picture
   */
  uploadProfilePicture = controller(api.users.uploadPicture, { upload: uploadConfig.single('picture') }, async (input) => {
    try {
      const userId = input.user?.id;
      if (!userId) {
        throw new ContractError(401, { error: 'Unauthorized' });
      }

      const file = input.files?.[0];
      if (!file) {
        throw new ContractError(400, { error: 'No file provided' });
      }

      // Validate file type
      const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
      if (!ALLOWED_TYPES.includes(file.mimetype)) {
        throw new ContractError(400, { error: 'Invalid file type. Only JPG, PNG, and WebP are allowed.' });
      }

      // Validate file size (max 5MB)
      const MAX_FILE_SIZE = 5 * 1024 * 1024;
      if (file.size > MAX_FILE_SIZE) {
        throw new ContractError(413, { error: 'File too large. Maximum size is 5MB.' });
      }

      // Use the userManagementService to upload picture
      const picturePath = await userManagementService.uploadProfilePicture(userId, file);

      return { picture: picturePath };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error uploading profile picture:', error);
      throw new ContractError(500, { error: 'Failed to upload profile picture' });
    }
  });

  /**
   * Remove profile picture for the current user.
   * DELETE /api/users/me/picture
   */
  removeProfilePicture = controller(api.users.removePicture, async (input) => {
    try {
      const userId = input.user?.id;
      if (!userId) {
        throw new ContractError(401, { error: 'Unauthorized' });
      }
      await userManagementService.removeProfilePicture(userId);
      return { success: true as const };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error removing profile picture:', error);
      throw new ContractError(500, { error: 'Failed to remove profile picture' });
    }
  });

  /**
   * Stream profile picture for a user
   * GET /api/users/:id/picture
   *
   * Cache strategy mirrors emoji service:
   * - Picture path includes timestamp, so it changes with each upload
   * - Changed path = new URL = browser never has it cached
   * - Safe to use 1-year cache since URL changes = new content
   */
  streamProfilePicture = controller(api.users.picture, async (input, reply) => {
    try {
      const { id } = input.params;
      const user = await userManagementService.getUser(id);

      if (!user?.picture) {
        throw new ContractError(404, { error: 'Profile picture not found' });
      }

      const gcsPath = user.picture;
      const fileExists = await storageService.fileExists(gcsPath);
      if (!fileExists) {
        throw new ContractError(404, { error: 'Profile picture file not found' });
      }

      const metadata = await storageService.getFileMetadata(gcsPath);
      const fileSize = parseInt(String(metadata.size || '0'), 10);

      setSafeInlineImageHeaders(reply, metadata.contentType || 'image/png');
      // An encrypted picture goes out as the caller's transit container: its length is not the
      // stored size, and only that caller's browser may cache it. The clientFileEncryption
      // middleware marks the request itself, so it is read from the request's scope.
      const request = currentRequest();
      const clientEncrypted = request ? isClientFileEncryption(request) : false;
      if (!clientEncrypted) reply.header('Content-Length', String(fileSize));
      // Cache for 1 year - safe because picture path includes timestamp and changes on each upload
      reply.header('Cache-Control', `${clientEncrypted ? 'private' : 'public'}, max-age=31536000`);

      const stream = await storageService.createReadStream(gcsPath);
      return file(stream as Readable);
    } catch (error) {
      if (error instanceof ContractError) throw error;
      // A picture copied from another workspace can't be opened here: the avatar falls back to initials.
      if ((error as { body?: { code?: unknown } }).body?.code === 'ENC_KEY_NOT_IN_WORKSPACE') {
        throw new ContractError(404, { error: 'Profile picture not found' });
      }
      logger.error('Error streaming profile picture:', error);
      throw new ContractError(500, { error: 'Failed to stream profile picture' });
    }
  });

  /**
   * Upload voice signature audio and extract/store speaker embedding.
   * POST /api/users/me/voice-signature
   *
   * The audio file (WAV/OGG/MP3/WebM) is forwarded to the Python agent's
   * /embed-voice endpoint, which returns a 256-dim float32 embedding.
   * Only the 1024-byte packed embedding is persisted — the audio is discarded.
   */
  uploadVoiceSignature = controller(api.users.uploadVoiceSignature, { upload: uploadConfig.single('audio') }, async (input) => {
    try {
      const userId = input.user?.id;
      if (!userId) {
        throw new ContractError(401, { error: 'Unauthorized' });
      }

      const file = input.files?.[0];
      if (!file) {
        throw new ContractError(400, { error: 'No audio file provided' });
      }

      const ALLOWED_AUDIO_TYPES = [
        'audio/wav', 'audio/wave', 'audio/x-wav',
        'audio/ogg', 'audio/mpeg', 'audio/mp3',
        'audio/webm', 'video/webm',  // browsers record webm
        'audio/mp4',
      ];
      if (!ALLOWED_AUDIO_TYPES.includes(file.mimetype)) {
        throw new ContractError(400, { error: `Unsupported audio format: ${file.mimetype}` });
      }

      // 50 MB hard cap — a 30-second WAV at 48kHz 16-bit is ~2.8 MB
      const MAX_SIZE = 50 * 1024 * 1024;
      if (file.size > MAX_SIZE) {
        throw new ContractError(413, { error: 'Audio file too large (max 50 MB)' });
      }

      return await userManagementService.uploadVoiceSignature(userId, file);
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error uploading voice signature:', error);
      throw new ContractError(500, { error: 'Failed to process voice signature' });
    }
  });

  /**
   * Delete voice signature for the current user.
   * DELETE /api/users/me/voice-signature
   */
  deleteVoiceSignature = controller(api.users.deleteVoiceSignature, async (input) => {
    try {
      const userId = input.user?.id;
      if (!userId) {
        throw new ContractError(401, { error: 'Unauthorized' });
      }
      await userManagementService.deleteVoiceSignature(userId);
      return { success: true as const };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error deleting voice signature:', error);
      throw new ContractError(500, { error: 'Failed to delete voice signature' });
    }
  });

}

export const userManagementController = UserManagementController.getInstance();
