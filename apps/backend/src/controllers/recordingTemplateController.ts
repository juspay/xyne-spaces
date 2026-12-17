import type { Request, Response } from 'express';
import { TokenVerifier } from 'livekit-server-sdk';
import { z } from 'zod';
import { config } from '@/config/env';
import { repositories } from '@/database/repositories';
import { callEncryptionService } from '@/services/callEncryptionService';
import { callRecordingService } from '@/services/callRecordingService';
import { getEncryptionProvider } from '@/services/encryption';
import { logger } from '@/utils/logger';
import { asService } from '@/bypassAcl/base';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';
import { db } from '@/database/client';

const egressKeyBodySchema = z.object({
  /** A LiveKit token the egress signed itself: identity = its egress id, recorder grant, its room. */
  token: z.string().min(1).max(8192),
  egressId: z.string().min(1).max(128),
  /** Version of the egress's pinned key in the encryption service (PROXY_RECORDING_CLIENT_KEYS). */
  keyVersion: z.number().int().positive(),
});

const recorderEndedBodySchema = z.object({
  token: z.string().min(1).max(8192),
  egressId: z.string().min(1).max(128),
  completedSuccessfully: z.boolean(),
});

/** An answer's status and JSON body (every answer is also `Cache-Control: no-store`). */
export type RecordingTemplateAnswer = { status: number; body: Record<string, unknown> };

const egressCallKeyBodySchema = z.object({
  /** A LiveKit token the egress signed itself: recorder grant, its room. */
  token: z.string().min(1).max(8192),
  /** Version of the egress's pinned key in the encryption service (PROXY_RECORDING_CLIENT_KEYS). */
  keyVersion: z.number().int().positive(),
});

/**
 * The recording template (dashboard recording-template.html) is the page LiveKit egress
 * opens to record an end-to-end encrypted call. Egress can't decrypt the call itself; the
 * page joins with the call key, so what egress records is decrypted media.
 */
export class RecordingTemplateController {
  private readonly verifier = new TokenVerifier(config.livekit.apiKey, config.livekit.apiSecret);

  /**
   * POST /api/recording-template/egress-call-key
   * Asked by the Xyne egress fork before it opens the recording template: the key of a call
   * keyed by the encryption service, which the backend never holds. As for the transcription
   * agent, the service re-encrypts it to the egress's pinned `recording` key and this route only
   * relays it; egress opens it and hands it to the template. Any other call answers
   * `{encrypted:false}`: it is not recorded through the template.
   */
  egressCallKey = async (req: Request, res: Response): Promise<void> => {
    res.set('Cache-Control', 'no-store');
    const answer = await this.egressCallKeyAnswer(req.body);
    res.status(answer.status).json(answer.body);
  };

  /** The egress call key's answer to `body` (egressCallKey). */
  egressCallKeyAnswer = async (body: unknown): Promise<RecordingTemplateAnswer> => {
    const parsed = egressCallKeyBodySchema.safeParse(body);
    if (!parsed.success) {
      return { status: 400, body: { success: false, error: 'token and keyVersion are required' } };
    }

    let room: string;
    try {
      const claims = await this.verifier.verify(parsed.data.token);
      if (claims.video?.recorder !== true || !claims.video.room) throw new Error('not a recorder token');
      room = claims.video.room;
    } catch (error) {
      logger.warn(
        `[RecordingTemplate] egress_call_key_refused | reason=invalid_token, error=${(error as Error).message}`
      );
      return { status: 403, body: { success: false, error: 'Not a recorder of this call' } };
    }

    // Runs in the recorded call's own workspace (the verified token names the call).
    return await inRecordedCallWorkspace(room, async () => {
    try {
      const call = await repositories.calls.findByExternalId(room);
      if (!call || !callEncryptionService.isServiceKeyed(call)) {
        return { status: 200, body: { encrypted: false } };
      }
      const recording = await repositories.callRecordings.findActiveByCallId(call.id);
      if (!recording) {
        logger.warn(`[RecordingTemplate] egress_call_key_refused | room=${room}, reason=not_recording`);
        return { status: 404, body: { success: false, error: 'No encrypted recording in progress for this call' } };
      }
      const encryptedKey = await callEncryptionService.recordingClientCallKey(call, parsed.data.keyVersion);
      logger.info(
        `[RecordingTemplate] call_key_released | room=${room}, recording=${recording.id}, source=service`
      );
      return { status: 200, body: { encrypted: true, encryptedKey } };
    } catch (error) {
      logger.error(`[RecordingTemplate] egress_call_key_failed | room=${room}`, error);
      return { status: 500, body: { success: false, error: 'Failed to load the call key' } };
    }
    });
  };

  /**
   * POST /api/recording-template/egress-storage-key
   * Asked by the Xyne egress fork before it uploads anything for an egress: is the recording
   * encrypted, and with which key. Egress is the recording's `recording` client in the
   * encryption service: for an end-to-end encrypted call (with segment encryption on) the
   * answer carries the service's grant of the recording's storage key, which only that egress's
   * pinned key opens, so this route never sees the key. Otherwise egress uploads as it is.
   */
  egressStorageKey = async (req: Request, res: Response): Promise<void> => {
    res.set('Cache-Control', 'no-store');
    const answer = await this.egressStorageKeyAnswer(req.body);
    res.status(answer.status).json(answer.body);
  };

  /** The egress storage key's answer to `body` (egressStorageKey). */
  egressStorageKeyAnswer = async (body: unknown): Promise<RecordingTemplateAnswer> => {
    const parsed = egressKeyBodySchema.safeParse(body);
    if (!parsed.success) {
      return { status: 400, body: { success: false, error: 'token, egressId and keyVersion are required' } };
    }
    const { token, egressId, keyVersion } = parsed.data;

    let room: string;
    try {
      const claims = await this.verifier.verify(token);
      if (claims.video?.recorder !== true || !claims.video.room || claims.sub !== egressId) {
        throw new Error('not this egress');
      }
      room = claims.video.room;
    } catch (error) {
      logger.warn(
        `[RecordingTemplate] egress_key_refused | reason=invalid_token, error=${(error as Error).message}`
      );
      return { status: 403, body: { success: false, error: 'Not this egress' } };
    }

    // Runs in the recorded call's own workspace (the verified token names the call).
    return await inRecordedCallWorkspace(room, async () => {
    try {
      // The egress id is stored right after egress starts; egress retries until it is.
      const recording = await repositories.callRecordings.findByEgressId(egressId);
      if (!recording) {
        return { status: 404, body: { success: false, error: 'No recording for this egress yet' } };
      }
      const call = await repositories.calls.findById(recording.callId);
      if (!call || call.externalId !== room) {
        logger.warn(
          `[RecordingTemplate] egress_key_refused | egress=${egressId}, reason=room_mismatch`
        );
        return { status: 403, body: { success: false, error: 'Not this egress' } };
      }
      if (!config.callRecording.segmentEncryption || !callEncryptionService.isCallEncrypted(call)) {
        return { status: 200, body: { encrypt: false } };
      }
      const key = await getEncryptionProvider().sealRecordingStorageKey({
        workspaceId: call.workspaceId,
        recordingId: recording.id,
        proxyClient: { role: 'recording', version: keyVersion },
      });
      logger.info(
        `[RecordingTemplate] egress_key_released | egress=${egressId}, recording=${recording.id}`
      );
      return { status: 200, body: {
        encrypt: true,
        recordingId: recording.id,
        grant: key.grant,
        keyVersion: key.keyVersion,
      } };
    } catch (error) {
      logger.error(`[RecordingTemplate] egress_key_failed | egress=${egressId}`, error);
      return { status: 500, body: { success: false, error: 'Failed to load the recording key' } };
    }
    });
  };

  recorderEndedAnswer = async (body: unknown): Promise<RecordingTemplateAnswer> => {
    const parsed = recorderEndedBodySchema.safeParse(body);
    if (!parsed.success) {
      return { status: 400, body: { success: false, error: 'token, egressId and completedSuccessfully are required' } };
    }
    const { token, egressId, completedSuccessfully } = parsed.data;

    let room: string;
    try {
      const claims = await this.verifier.verify(token);
      if (claims.video?.recorder !== true || !claims.video.room || claims.sub !== egressId) {
        throw new Error('not this recorder');
      }
      room = claims.video.room;
    } catch (error) {
      logger.warn(
        `[RecordingTemplate] recorder_ended_refused | reason=invalid_token, error=${(error as Error).message}`
      );
      return { status: 403, body: { success: false, error: 'Not this recorder' } };
    }

    // Runs in the recorded call's own workspace (the verified token names the call).
    return await inRecordedCallWorkspace(room, async () => {
    try {
      const recording = await repositories.callRecordings.findByEgressId(egressId);
      if (!recording) {
        logger.warn(`[RecordingTemplate] recorder_ended_ignored | recorder=${egressId}, reason=no_recording`);
        return { status: 200, body: { success: true } };
      }
      const call = await repositories.calls.findById(recording.callId);
      if (!call || call.externalId !== room) {
        logger.warn(`[RecordingTemplate] recorder_ended_refused | recorder=${egressId}, reason=room_mismatch`);
        return { status: 403, body: { success: false, error: 'Not this recorder' } };
      }
      await callRecordingService.handleEgressEnded(egressId, completedSuccessfully);
      return { status: 200, body: { success: true } };
    } catch (error) {
      logger.error(`[RecordingTemplate] recorder_ended_failed | recorder=${egressId}`, error);
      return { status: 500, body: { success: false, error: 'Failed to finish the recording' } };
    }
    });
  };
}

/** Runs `fn` in the workspace of the call whose externalId (unique) is the recorder token's room. */
async function inRecordedCallWorkspace<T>(room: string, fn: () => Promise<T>): Promise<T> {
  const workspaceId = await resolveWorkspaceIdFromModel(db, 'call', { externalId: room }).catch(() => null);
  if (!workspaceId) return fn();
  return asService(
    ['Call', 'CallRecording'],
    "recording template: a recorder's request for one call, in the call's workspace",
    'recording-template',
    workspaceId,
    fn,
  );
}

export const recordingTemplateController = new RecordingTemplateController();
