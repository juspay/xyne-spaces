import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  createSdlcClawLinkSchema,
  sdlcRepoIds,
  createSdlcClawDocumentSchema,
  createSdlcArtifactTypeSchema,
  renameSdlcArtifactTypeSchema,
  updateSdlcClawArtifactSchema,
  editSdlcClawArtifactSectionSchema,
  moveSdlcClawArtifactSchema,
  archiveSdlcClawArtifactSchema,
  createSdlcClawTrackFolderSchema,
} from '@xyne/shared';
import { ZodError } from 'zod';
import { AppError, zodErrorToAppError } from '@/middleware/errorHandler';
import { SdlcHubService, type SdlcActor } from '@/sdlc';
import { sdlcClawActor } from '@/api/sdlc/claw.controller';

// POST /entity-links/list, /tracks/list and /tracks answer sealed text: they are typed routes
// (api.sdlc.claw, api/sdlc/claw.controller.ts), mounted before this router.
const router = Router();
const sdlcHub = new SdlcHubService();

function route(
  handler: (req: Request, res: Response) => Promise<void>,
): (req: Request, res: Response, next: NextFunction) => void {
  // A bad agent input is the caller's mistake: a 400 the model can read, not a 500.
  return (req, res, next) =>
    void handler(req, res).catch(error => next(error instanceof ZodError ? zodErrorToAppError(error) : error));
}

function channelIdFromBody(req: Request): string | undefined {
  const value = req.body?.channelId;
  return typeof value === 'string' && value ? value : undefined;
}

/** The acting user, as the typed /sdlc/claw routes resolve it (api/sdlc/claw.controller.ts). */
function actorFromRequest(req: Request): Promise<SdlcActor> {
  return sdlcClawActor(req.user, req.headers);
}

router.post(
  '/links',
  route(async (req, res) => {
    const { repoId, repoIds, channelId, ...linkInput } = createSdlcClawLinkSchema.parse(req.body);
    const namedRepoId = sdlcRepoIds({ repoId, repoIds })[0] ?? null;
    if (!channelId && !namedRepoId) {
      throw new AppError('channelId is required', 400);
    }
    const link = await sdlcHub.linkContext(
      await actorFromRequest(req),
      channelId ? null : namedRepoId,
      linkInput,
      channelId
    );
    res.status(201).json({ success: true, link });
  }),
);

router.post(
  '/repositories/list',
  route(async (req, res) => {
    const query = typeof req.body?.query === 'string' ? req.body.query : '';
    const requestedLimit = Number(req.body?.limit);
    const repositories = await sdlcHub.listRepositoryRunContexts(
      await actorFromRequest(req),
      query,
      Number.isFinite(requestedLimit) ? requestedLimit : 20,
      channelIdFromBody(req)
    );
    res.status(200).json({ success: true, repositories });
  }),
);

router.post(
  '/track-folders',
  route(async (req, res) => {
    const input = createSdlcClawTrackFolderSchema.parse(req.body);
    const folder = await sdlcHub.createTrackFolderFromClaw(await actorFromRequest(req), input);
    res.status(201).json({ success: true, folder });
  }),
);

router.post(
  '/artifact-types/list',
  route(async (req, res) => {
    const channelId = channelIdFromBody(req);
    if (!channelId) throw new AppError('channelId is required', 400);
    const artifactTypes = await sdlcHub.listArtifactTypes(await actorFromRequest(req), channelId);
    res.status(200).json({ success: true, artifactTypes });
  }),
);

router.post(
  '/artifact-types',
  route(async (req, res) => {
    const input = createSdlcArtifactTypeSchema.parse(req.body);
    const artifactType = await sdlcHub.createArtifactType(
      await actorFromRequest(req),
      input.channelId,
      input.name
    );
    res.status(201).json({ success: true, artifactType });
  }),
);

router.patch(
  '/artifact-types/:folderId',
  route(async (req, res) => {
    const input = renameSdlcArtifactTypeSchema.parse({
      ...req.body,
      folderId: req.params.folderId,
    });
    const artifactType = await sdlcHub.renameArtifactType(
      await actorFromRequest(req),
      input.channelId,
      input.folderId,
      input.name
    );
    res.status(200).json({ success: true, artifactType });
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

router.post(
  '/artifacts/move',
  route(async (req, res) => {
    const input = moveSdlcClawArtifactSchema.parse(req.body);
    const artifact = await sdlcHub.moveArtifactFromClaw(await actorFromRequest(req), input);
    res.status(200).json({ success: true, artifact });
  }),
);

router.post(
  '/artifacts/archive',
  route(async (req, res) => {
    const input = archiveSdlcClawArtifactSchema.parse(req.body);
    const artifact = await sdlcHub.archiveArtifactFromClaw(await actorFromRequest(req), input);
    res.status(200).json({ success: true, artifact });
  }),
);

export default router;
