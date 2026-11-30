import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  createSdlcClawDocumentSchema,
  createSdlcTrackSchema,
  updateSdlcClawArtifactSchema,
  editSdlcClawArtifactSectionSchema,
} from '@xyne/shared';
import { ZodError } from 'zod';
import { zodErrorToAppError } from '@/middleware/errorHandler';
import { SdlcHubService } from '@/sdlc';
import { sdlcClawActor } from '@/sdlc/clawActor';

// The SDLC routes for Claw that carry content (a track's description, an artifact's body) and
// are not on the typed framework yet; the rest are typed routes (api.sdlc.claw).

const router = Router();
const sdlcHub = new SdlcHubService();

function route(
  handler: (req: Request, res: Response) => Promise<void>,
): (req: Request, res: Response, next: NextFunction) => void {
  // A bad agent input is the caller's mistake: a 400 the model can read, not a 500.
  return (req, res, next) =>
    void handler(req, res).catch(error => next(error instanceof ZodError ? zodErrorToAppError(error) : error));
}

const actorFromRequest = (req: Request) => sdlcClawActor(req.user, req.headers);

router.post(
  '/tracks',
  route(async (req, res) => {
    const input = createSdlcTrackSchema.parse(req.body);
    const track = await sdlcHub.createTrack(await actorFromRequest(req), input);
    res.status(201).json({ success: true, track });
  }),
);

router.post(
  '/artifacts',
  route(async (req, res) => {
    const input = createSdlcClawDocumentSchema.parse(req.body);
    const actor = await actorFromRequest(req);
    const artifact =
      'artifactType' in input
        ? await sdlcHub.createWikiPage(actor, input)
        : await sdlcHub.createArtifactFromClaw(actor, input);
    res.status(201).json({ success: true, artifact });
  }),
);

router.post(
  '/artifacts/update',
  route(async (req, res) => {
    const input = updateSdlcClawArtifactSchema.parse(req.body);
    const artifact = await sdlcHub.updateArtifactFromClaw(await actorFromRequest(req), input);
    res.status(200).json({ success: true, artifact });
  }),
);

router.post(
  '/artifacts/section',
  route(async (req, res) => {
    const input = editSdlcClawArtifactSectionSchema.parse(req.body);
    const artifact = await sdlcHub.editArtifactSectionFromClaw(await actorFromRequest(req), input);
    res.status(200).json({ success: true, artifact });
  }),
);

export default router;
