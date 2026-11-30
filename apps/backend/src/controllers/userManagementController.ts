import { api } from '@xyne/shared';
import { Request, Response } from 'express';
import type { Prisma } from '@prisma/client';
import { UserManagementService } from '../services/userManagementService';
import { getStorageService } from '../services/storage';
import { logger } from '../utils/logger';
import { ContractError, controller } from '@/framework/api';
import { setSafeInlineImageHeaders } from '../utils/safeAttachmentDownload';
import { DatabaseClient } from '@/database/client';
import { isClientFileEncryption } from '@/middleware/clientFileEncryption';

const storageService = getStorageService();
const userManagementService = UserManagementService.getInstance();

export class UserManagementController {
  private static instance: UserManagementController;

  private constructor() {}

  public static getInstance(): UserManagementController {
    if (!UserManagementController.instance) {
      UserManagementController.instance = new UserManagementController();
    }
    return UserManagementController.instance;
  }

  /** GET /api/user-management/users (no ACL, untyped): the typed /users listing. */
/**
   * Get all users with pagination
   */
  getAllUsers = async (req: Request, res: Response): Promise<void> => {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string) : 10;
      const offset = req.query.offset ? parseInt(req.query.offset as string) : 0;

      // Validate pagination parameters
      if (limit < 1 || limit > 400) {
        res.status(400).json({ error: 'Limit must be between 1 and 400' });
        return;
      }

      if (offset < 0) {
        res.status(400).json({ error: 'Offset must be non-negative' });
        return;
      }

      // Directory fields only (id, name, picture, status), selected in the query itself.
      const result = await userManagementService.listDirectoryUsers({
        page: Math.floor(offset / limit) + 1,
        pageSize: limit
      });
      res.status(200).json(result);
    } catch (error) {
      logger.error('Error getting all users:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  /**
   * Update user status (activate/deactivate)
   */
  updateUserStatus = async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const { status } = req.body;

      if (!status || !['ACTIVE', 'INACTIVE'].includes(status)) {
        res.status(400).json({ error: 'Invalid status. Must be ACTIVE or INACTIVE' });
        return;
      }

      // Ensure the target user belongs to the caller's workspace
      const targetUser = await userManagementService.getUser(id);
      if (!targetUser || targetUser.workspaceId !== req.user!.workspaceId) {
        res.status(404).json({ error: 'User not found' });
        return;
      }

      const updatedUser = await userManagementService.updateUser(id, { status });

      res.status(200).json({
        id: updatedUser.id,
        name: updatedUser.name,
        email: updatedUser.email,
        status: updatedUser.status,
        createdAt: updatedUser.createdAt,
        updatedAt: updatedUser.updatedAt
      });
    } catch (error) {
      logger.error('Error updating user status:', error);
      if (error instanceof Error && error.message.includes('not found')) {
        res.status(404).json({ error: 'User not found' });
      } else {
        res.status(500).json({ error: 'Internal server error' });
      }
    }
  };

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
  updateGroup = async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const { name, alias, description } = req.body;

      if (name !== undefined && (typeof name !== 'string' || name.trim().length === 0)) {
        res.status(400).json({ error: 'Group name must be a non-empty string' });
        return;
      }

      if (alias !== undefined && typeof alias !== 'string') {
        res.status(400).json({ error: 'Alias must be a string' });
        return;
      }

      if (description !== undefined && typeof description !== 'string') {
        res.status(400).json({ error: 'Description must be a string' });
        return;
      }

      // Ensure the target group belongs to the caller's workspace
      const existingGroup = await userManagementService.getUserGroup(id);
      if (!existingGroup || existingGroup.workspaceId !== req.user!.workspaceId) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }

      const updateData: { name?: string; alias?: string | null; description?: string | null } = {};
      if (name !== undefined) updateData.name = name.trim();
      if (alias !== undefined) updateData.alias = alias?.trim() || null;
      if (description !== undefined) updateData.description = description?.trim() || null;

      const group = await userManagementService.updateUserGroup(id, updateData);

      res.status(200).json({
        id: group.id,
        name: group.name,
        alias: group.alias,
        description: group.description,
        createdAt: group.createdAt,
        updatedAt: group.updatedAt
      });
    } catch (error) {
      logger.error('Error updating group:', error);
      if (error instanceof Error) {
        if (error.message.includes('not found')) {
          res.status(404).json({ error: 'Group not found' });
        } else if (error.message.includes('unique')) {
          res.status(400).json({ error: 'Group name already exists' });
        } else {
          res.status(500).json({ error: 'Internal server error' });
        }
      } else {
        res.status(500).json({ error: 'Internal server error' });
      }
    }
  };

  /**
   * Delete a user group
   */
  deleteGroup = async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      // Ensure the target group belongs to the caller's workspace
      const existingGroup = await userManagementService.getUserGroup(id);
      if (!existingGroup || existingGroup.workspaceId !== req.user!.workspaceId) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }

      await userManagementService.deleteUserGroup(id);

      res.status(200).json({ message: 'Group deleted successfully' });
    } catch (error) {
      logger.error('Error deleting group:', error);
      if (error instanceof Error) {
        if (error.message.includes('not found')) {
          res.status(404).json({ error: 'Group not found' });
        } else if (error.message.includes('Cannot delete')) {
          res.status(400).json({ error: error.message });
        } else {
          res.status(500).json({ error: 'Internal server error' });
        }
      } else {
        res.status(500).json({ error: 'Internal server error' });
      }
    }
  };

  /**
   * Deactivate a user group (soft delete)
   */
  deactivateGroup = async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      await userManagementService.deactivateUserGroup(id);

      res.status(200).json({ message: 'Group deactivated successfully' });
    } catch (error) {
      logger.error('Error deactivating group:', error);
      if (error instanceof Error) {
        if (error.message.includes('not found')) {
          res.status(404).json({ error: 'Group not found' });
        } else {
          res.status(500).json({ error: 'Internal server error' });
        }
      } else {
        res.status(500).json({ error: 'Internal server error' });
      }
    }
  };

  /**
   * Reactivate a user group
   */
  reactivateGroup = async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      await userManagementService.reactivateUserGroup(id);

      res.status(200).json({ message: 'Group reactivated successfully' });
    } catch (error) {
      logger.error('Error reactivating group:', error);
      if (error instanceof Error) {
        if (error.message.includes('not found')) {
          res.status(404).json({ error: 'Group not found' });
        } else {
          res.status(500).json({ error: 'Internal server error' });
        }
      } else {
        res.status(500).json({ error: 'Internal server error' });
      }
    }
  };

  /**
   * Assign user to group
   */
  assignUserToGroup = async (req: Request, res: Response): Promise<void> => {
    try {
      const { groupId, userId } = req.params;

      // Ensure both the target user and group belong to the caller's workspace
      const [targetUser, targetGroup] = await Promise.all([
        userManagementService.getUser(userId),
        userManagementService.getUserGroup(groupId),
      ]);
      if (!targetUser || targetUser.workspaceId !== req.user!.workspaceId) {
        res.status(404).json({ error: 'User not found' });
        return;
      }
      if (!targetGroup || targetGroup.workspaceId !== req.user!.workspaceId) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }

      const result = await userManagementService.assignUserToGroup(userId, groupId);

      if (!result.success) {
        if (result.message.includes('not found')) {
          res.status(404).json({ error: result.message });
        } else {
          res.status(400).json({ error: result.message });
        }
        return;
      }

      res.status(200).json({ message: 'User assigned to group successfully' });
    } catch (error) {
      logger.error('Error assigning user to group:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  /**
   * Remove user from group (assign to default group)
   */
  removeUserFromGroup = async (req: Request, res: Response): Promise<void> => {
    try {
      const { groupId, userId } = req.params;

      // Ensure both the target user and group belong to the caller's workspace
      const [targetUser, targetGroup] = await Promise.all([
        userManagementService.getUser(userId),
        userManagementService.getUserGroup(groupId),
      ]);
      if (!targetUser || targetUser.workspaceId !== req.user!.workspaceId) {
        res.status(404).json({ error: 'User not found' });
        return;
      }
      if (!targetGroup || targetGroup.workspaceId !== req.user!.workspaceId) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }

      const result = await userManagementService.removeUserFromGroup(userId, groupId);

      if (!result.success) {
        if (result.message.includes('not found')) {
          res.status(404).json({ error: result.message });
        } else {
          res.status(400).json({ error: result.message });
        }
        return;
      }

      res.status(200).json({ message: 'User removed from group successfully' });
    } catch (error) {
      logger.error('Error removing user from group:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  // ==================== GROUP PERMISSION MANAGEMENT METHODS ====================

  /**
   * Save the current user's questionnaire response.
   */
  saveQuestionnaireResponse = async (
    req: Request & { user?: { id: string; workspaceId?: string } },
    res: Response,
  ): Promise<void> => {
    try {
      const userId = req.user?.id;
      const workspaceId = req.user?.workspaceId;
      if (!userId || !workspaceId) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const { questionnaireType, payload } = req.body as {
        questionnaireType?: unknown;
        payload?: unknown;
      };

      if (typeof questionnaireType !== 'string' || !questionnaireType.trim()) {
        res.status(400).json({ error: 'questionnaireType is required' });
        return;
      }

      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        res.status(400).json({ error: 'payload must be an object' });
        return;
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
        res.status(400).json({ error: 'User email is required for onboarding questionnaire' });
        return;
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

        res.status(200).json({
          id: saved.id,
          questionnaireType: saved.questionnaireType,
          payload: saved.payload,
        });
        return;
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

      res.status(200).json({
        id: saved.id,
        questionnaireType: saved.questionnaireType,
        payload: saved.payload,
      });
    } catch (error) {
      logger.error('Error saving questionnaire response:', error);
      res.status(500).json({ error: 'Failed to save questionnaire response' });
    }
  };

  /**
   * Upload profile picture
   */
  uploadProfilePicture = async (req: Request & { user?: { id: string } }, res: Response): Promise<void> => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'No file provided' });
        return;
      }

      // Validate file type
      const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
      if (!ALLOWED_TYPES.includes(file.mimetype)) {
        res.status(400).json({ error: 'Invalid file type. Only JPG, PNG, and WebP are allowed.' });
        return;
      }

      // Validate file size (max 5MB)
      const MAX_FILE_SIZE = 5 * 1024 * 1024;
      if (file.size > MAX_FILE_SIZE) {
        res.status(413).json({ error: 'File too large. Maximum size is 5MB.' });
        return;
      }

      // Use the userManagementService to upload picture
      const picturePath = await userManagementService.uploadProfilePicture(userId, file);

      res.status(200).json({ picture: picturePath });
    } catch (error) {
      logger.error('Error uploading profile picture:', error);
      res.status(500).json({ error: 'Failed to upload profile picture' });
    }
  };

  /**
   * Remove profile picture for the current user.
   * DELETE /api/users/me/picture
   */
  removeProfilePicture = async (req: Request & { user?: { id: string } }, res: Response): Promise<void> => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      await userManagementService.removeProfilePicture(userId);
      res.status(200).json({ success: true });
    } catch (error) {
      logger.error('Error removing profile picture:', error);
      res.status(500).json({ error: 'Failed to remove profile picture' });
    }
  };

  /**
   * Stream profile picture for a user
   * GET /api/users/:id/picture
   * 
   * Cache strategy mirrors emoji service:
   * - Picture path includes timestamp, so it changes with each upload
   * - Changed path = new URL = browser never has it cached
   * - Safe to use 1-year cache since URL changes = new content
   */
  streamProfilePicture = async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const user = await userManagementService.getUser(id);

      if (!user?.picture) {
        res.status(404).json({ error: 'Profile picture not found' });
        return;
      }

      const gcsPath = user.picture;
      const fileExists = await storageService.fileExists(gcsPath);
      if (!fileExists) {
        res.status(404).json({ error: 'Profile picture file not found' });
        return;
      }

      const metadata = await storageService.getFileMetadata(gcsPath);
      const fileSize = parseInt(String(metadata.size || '0'), 10);

      setSafeInlineImageHeaders(res, metadata.contentType || 'image/png');
      // An encrypted picture goes out as the caller's transit container: its length is not the
      // stored size, and only that caller's browser may cache it.
      const clientEncrypted = isClientFileEncryption(req);
      if (!clientEncrypted) res.setHeader('Content-Length', fileSize);
      // Cache for 1 year - safe because picture path includes timestamp and changes on each upload
      res.setHeader('Cache-Control', `${clientEncrypted ? 'private' : 'public'}, max-age=31536000`);

      const stream = await storageService.createReadStream(gcsPath);
      stream.pipe(res);

      stream.on('error', (error: Error) => {
        logger.error('Stream error for profile picture:', error);
        if (!res.headersSent) {
          res.status(500).json({ error: 'Failed to stream profile picture' });
        }
      });
    } catch (error) {
      logger.error('Error streaming profile picture:', error);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to stream profile picture' });
      }
    }
  };

  /**
   * Upload voice signature audio and extract/store speaker embedding.
   * POST /api/users/me/voice-signature
   *
   * The audio file (WAV/OGG/MP3/WebM) is forwarded to the Python agent's
   * /embed-voice endpoint, which returns a 256-dim float32 embedding.
   * Only the 1024-byte packed embedding is persisted — the audio is discarded.
   */
  uploadVoiceSignature = async (req: Request & { user?: { id: string } }, res: Response): Promise<void> => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'No audio file provided' });
        return;
      }

      const ALLOWED_AUDIO_TYPES = [
        'audio/wav', 'audio/wave', 'audio/x-wav',
        'audio/ogg', 'audio/mpeg', 'audio/mp3',
        'audio/webm', 'video/webm',  // browsers record webm
        'audio/mp4',
      ];
      if (!ALLOWED_AUDIO_TYPES.includes(file.mimetype)) {
        res.status(400).json({ error: `Unsupported audio format: ${file.mimetype}` });
        return;
      }

      // 50 MB hard cap — a 30-second WAV at 48kHz 16-bit is ~2.8 MB
      const MAX_SIZE = 50 * 1024 * 1024;
      if (file.size > MAX_SIZE) {
        res.status(413).json({ error: 'Audio file too large (max 50 MB)' });
        return;
      }

      const result = await userManagementService.uploadVoiceSignature(userId, file);
      res.status(200).json(result);
    } catch (error) {
      logger.error('Error uploading voice signature:', error);
      res.status(500).json({ error: 'Failed to process voice signature' });
    }
  };

  /**
   * Delete voice signature for the current user.
   * DELETE /api/users/me/voice-signature
   */
  deleteVoiceSignature = async (req: Request & { user?: { id: string } }, res: Response): Promise<void> => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      await userManagementService.deleteVoiceSignature(userId);
      res.status(200).json({ success: true });
    } catch (error) {
      logger.error('Error deleting voice signature:', error);
      res.status(500).json({ error: 'Failed to delete voice signature' });
    }
  };

}

export const userManagementController = UserManagementController.getInstance();
