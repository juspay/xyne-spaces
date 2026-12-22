import type { Request, Response } from 'express';
import { TokenVerifier } from 'livekit-server-sdk';
import { z } from 'zod';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import {
  egressCallKeyInRecordedCallWorkspaceData,
  egressStorageKeyInRecordedCallWorkspaceData,
  recorderEndedInRecordedCallWorkspaceData,
} from '@/bypassAcl/appCoreServices';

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
  /** A LiveKit token the egress signed itself: identity = its egress id, recorder grant, its room. */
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
  private readonly verifier = new TokenVerifier(config.livekit.recorderKeyPair.apiKey, config.livekit.recorderKeyPair.apiSecret);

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
    let egressId: string;
    try {
      const claims = await this.verifier.verify(parsed.data.token);
      if (claims.video?.recorder !== true || !claims.video.room || !claims.sub) throw new Error('not a recorder token');
      room = claims.video.room;
      egressId = claims.sub;
    } catch (error) {
      logger.warn(
        `[RecordingTemplate] egress_call_key_refused | reason=invalid_token, error=${(error as Error).message}`
      );
      return { status: 403, body: { success: false, error: 'Not a recorder of this call' } };
    }

    // Runs in the recorded call's own workspace (the verified token names the call).
    return await egressCallKeyInRecordedCallWorkspaceData(room, egressId, parsed.data.keyVersion);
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
    return await egressStorageKeyInRecordedCallWorkspaceData(room, egressId, keyVersion);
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
    return await recorderEndedInRecordedCallWorkspaceData(room, egressId, completedSuccessfully);
  };
}

export const recordingTemplateController = new RecordingTemplateController();
