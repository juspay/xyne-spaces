import type { Request, Response } from 'express';
import { TokenVerifier } from 'livekit-server-sdk';
import { z } from 'zod';
import { config } from '@/config/env';
import { repositories } from '@/database/repositories';
import { callEncryptionService } from '@/services/callEncryptionService';
import { getEncryptionProvider } from '@/services/encryption';
import { logger } from '@/utils/logger';

const egressKeyBodySchema = z.object({
  /** A LiveKit token the egress signed itself: identity = its egress id, recorder grant, its room. */
  token: z.string().min(1).max(8192),
  egressId: z.string().min(1).max(128),
  /** Version of the egress's pinned key in the encryption service (PROXY_RECORDING_CLIENT_KEYS). */
  keyVersion: z.number().int().positive(),
});

const egressCallKeyBodySchema = z.object({
  /** A LiveKit token the egress signed itself: recorder grant, its room. */
  token: z.string().min(1).max(8192),
  /** Version of the egress's pinned key in the encryption service (PROXY_RECORDING_CLIENT_KEYS). */
  keyVersion: z.number().int().positive(),
});

const callKeyBodySchema = z.object({
  /** The access token LiveKit egress gives the template page (its `token` query parameter). */
  token: z.string().min(1).max(8192),
});

/**
 * The recording template (dashboard recording-template.html) is the page LiveKit egress
 * opens to record an end-to-end encrypted call. Egress can't decrypt the call itself; the
 * page joins with the call key, so what egress records is decrypted media.
 */
export class RecordingTemplateController {
  private readonly verifier = new TokenVerifier(config.livekit.apiKey, config.livekit.apiSecret);

  /**
   * POST /api/recording-template/call-key
   * The call key for the egress recording an encrypted call. Only a token signed with our
   * LiveKit API secret and carrying the `recorder` grant gets it: LiveKit issues that grant to
   * egress alone, never to a participant. The call must be recording right now.
   */
  callKey = async (req: Request, res: Response): Promise<void> => {
    res.set('Cache-Control', 'no-store');
    const parsed = callKeyBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: 'token is required' });
      return;
    }

    let room: string | undefined;
    try {
      const claims = await this.verifier.verify(parsed.data.token);
      if (claims.video?.recorder !== true || !claims.video.room)
        throw new Error('not a recorder token');
      room = claims.video.room;
    } catch (error) {
      logger.warn(
        `[RecordingTemplate] call_key_refused | reason=invalid_token, error=${(error as Error).message}`
      );
      res.status(403).json({ success: false, error: 'Not a recorder of this call' });
      return;
    }

    try {
      const call = await repositories.calls.findByExternalId(room);
      const recording = call ? await repositories.callRecordings.findActiveByCallId(call.id) : null;
      const key = call && recording ? callEncryptionService.recorderKey(call) : null;
      if (!call || !recording || !key) {
        logger.warn(
          `[RecordingTemplate] call_key_refused | room=${room}, reason=${!call ? 'no_call' : !recording ? 'not_recording' : 'no_server_key'}`
        );
        res
          .status(404)
          .json({ success: false, error: 'No encrypted recording in progress for this call' });
        return;
      }
      logger.info(
        `[RecordingTemplate] call_key_released | room=${room}, recording=${recording.id}`
      );
      res.json({ success: true, roomName: room, credentials: { key } });
    } catch (error) {
      logger.error(`[RecordingTemplate] call_key_failed | room=${room}`, error);
      res.status(500).json({ success: false, error: 'Failed to load the call key' });
    }
  };

  /**
   * POST /api/recording-template/egress-call-key
   * Asked by the Xyne egress fork before it opens the recording template: the key of a call
   * keyed by the encryption service, which the backend never holds. As for the transcription
   * agent, the service re-encrypts it to the egress's pinned `recording` key and this route only
   * relays it; egress opens it and hands it to the template. Any other call answers
   * `{encrypted:false}` (a key the backend derives the template fetches from call-key itself).
   */
  egressCallKey = async (req: Request, res: Response): Promise<void> => {
    res.set('Cache-Control', 'no-store');
    const parsed = egressCallKeyBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: 'token and keyVersion are required' });
      return;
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
      res.status(403).json({ success: false, error: 'Not a recorder of this call' });
      return;
    }

    try {
      const call = await repositories.calls.findByExternalId(room);
      if (!call || !callEncryptionService.isServiceKeyed(call)) {
        res.json({ encrypted: false });
        return;
      }
      const recording = await repositories.callRecordings.findActiveByCallId(call.id);
      if (!recording) {
        logger.warn(`[RecordingTemplate] egress_call_key_refused | room=${room}, reason=not_recording`);
        res.status(404).json({ success: false, error: 'No encrypted recording in progress for this call' });
        return;
      }
      const encryptedKey = await callEncryptionService.recordingClientCallKey(call, parsed.data.keyVersion);
      logger.info(
        `[RecordingTemplate] call_key_released | room=${room}, recording=${recording.id}, source=service`
      );
      res.json({ encrypted: true, encryptedKey });
    } catch (error) {
      logger.error(`[RecordingTemplate] egress_call_key_failed | room=${room}`, error);
      res.status(500).json({ success: false, error: 'Failed to load the call key' });
    }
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
    const parsed = egressKeyBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res
        .status(400)
        .json({ success: false, error: 'token, egressId and keyVersion are required' });
      return;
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
      res.status(403).json({ success: false, error: 'Not this egress' });
      return;
    }

    try {
      // The egress id is stored right after egress starts; egress retries until it is.
      const recording = await repositories.callRecordings.findByEgressId(egressId);
      if (!recording) {
        res.status(404).json({ success: false, error: 'No recording for this egress yet' });
        return;
      }
      const call = await repositories.calls.findById(recording.callId);
      if (!call || call.externalId !== room) {
        logger.warn(
          `[RecordingTemplate] egress_key_refused | egress=${egressId}, reason=room_mismatch`
        );
        res.status(403).json({ success: false, error: 'Not this egress' });
        return;
      }
      if (!config.callRecording.segmentEncryption || !callEncryptionService.isCallEncrypted(call)) {
        res.json({ encrypt: false });
        return;
      }
      const key = await getEncryptionProvider().sealRecordingStorageKey({
        workspaceId: call.workspaceId,
        recordingId: recording.id,
        proxyClient: { role: 'recording', version: keyVersion },
      });
      logger.info(
        `[RecordingTemplate] egress_key_released | egress=${egressId}, recording=${recording.id}`
      );
      res.json({
        encrypt: true,
        recordingId: recording.id,
        grant: key.grant,
        keyVersion: key.keyVersion,
      });
    } catch (error) {
      logger.error(`[RecordingTemplate] egress_key_failed | egress=${egressId}`, error);
      res.status(500).json({ success: false, error: 'Failed to load the recording key' });
    }
  };
}

export const recordingTemplateController = new RecordingTemplateController();
