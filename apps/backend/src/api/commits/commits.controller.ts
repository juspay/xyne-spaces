import { ApplicationRepository } from '@/database/repositories/applicationRepository';
import {
  testRepoConnection,
  // Disabled (LLM)
  // listGitHubRepoFilePaths,
  // listBitbucketRepoFilePaths,
} from '@/services/release/repoInspector';
// Disabled (LLM)
// import { suggestReleaseServices } from '@/agents/release-service-suggest/index.js';
// Disabled (LLM)
// import { api, AccessType, BaseTicketType, FormEntityType, VCSProviderType } from '@xyne/shared';
import { logger } from '@/utils/logger';
// Disabled (LLM)
// import { config } from '@/config/env';
import { db } from '@/database/client';
import { findReleaseNotesCanvasId } from '@/utils/releaseNotesCanvas';
import { detectVcsProvider } from '@/utils/repoUrlParser';
import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { privilegedOrResource } from '@/framework/dashboardAccess';

const releaseManager = privilegedOrResource('RELEASE-MANAGER', AccessType.WRITE);

const applicationRepository = new ApplicationRepository();

/** GET /commits/analyze/latest-deployed-commit: the latest commit deployed on a main release board. */
export const latestDeployed = controller(api.commitsAnalyze.latestDeployed, async ({ query }) => {
  const mainReleaseBoardId = query.mainReleaseBoardId;
  if (!mainReleaseBoardId) {
    throw new ContractError(400, { error: 'mainReleaseBoardId is required' });
  }
  try {
    return { latestCommitId: await applicationRepository.getLatestDeployedCommitId(mainReleaseBoardId) };
  } catch (error) {
    logger.error('Failed to get latest deployed commit ID:', error);
    throw new ContractError(500, { error: 'Failed to get latest deployed commit ID' });
  }
});



// Per (release ticket × repo) commit ranges for a release ticket. Read from the
// non_zero schema (server-only, not Zero-replicated) and served over HTTP — the
// Release Detail screen fetches this instead of syncing the table via Zero.
export const repos = controller(api.commitsAnalyze.repos, async (input) => {
  const { releaseId } = input.params;
  const workspaceId = input.user?.workspaceId;
  if (!workspaceId) {
    throw new ContractError(401, { error: 'Authentication required' });
  }
  if (!releaseId) {
    throw new ContractError(400, { error: 'releaseId is required' });
  }
  try {
    const repos = await db.releaseRepository.findMany({
      where: { releaseId, workspaceId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });

    const analysisCanvasId = await findReleaseNotesCanvasId(releaseId, workspaceId);

    return { repos, analysisCanvasId };
  } catch (e) {
    if (e instanceof ContractError) throw e;
    const msg = e instanceof Error ? e.message : String(e);
    logger.error('[CommitAnalysis] repos fetch failed', { releaseId, error: msg });
    throw new ContractError(500, { error: msg });
  }
});

export const testConnection = controller(api.commitsAnalyze.testConnection, { checks: { releaseManager } }, async (input) => {
  const { repoUrl } = input.body as { repoUrl?: string };
  if (!repoUrl) {
    throw new ContractError(400, { ok: false, message: 'repoUrl is required' });
  }
  const vcsProvider = detectVcsProvider(repoUrl);
  if (!vcsProvider) {
    throw new ContractError(400, {
      ok: false,
      message:
        'Unsupported or unrecognized repository URL — provide a GitHub or Bitbucket Server repository URL',
    });
  }
  try {
    const workspaceId = input.user?.workspaceId;
    if (!workspaceId) throw new ContractError(401, { ok: false, message: 'User not authenticated' });
    const result = await testRepoConnection({
      repoUrl,
      vcsProvider,
      workspaceId,
    });
    return result;
  } catch (e) {
    if (e instanceof ContractError) throw e;
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, message: msg };
  }
});

// AI-suggest services + env/migration paths from a registered repository's file
// tree, to prefill a release config. Supports GitHub and Bitbucket Server.
// Scope note: the repository is one registered in the caller's workspace (repoId),
// and listing uses the org-wide token; the VCS host is pinned to config (no SSRF).
// Disabled (LLM)
// router.post('/suggest-services', authorizePrivilegedOrResource('RELEASE-MANAGER', AccessType.WRITE), async (req: Request, res: Response): Promise<void> => {
//   const { repoId, projectId: rawProjectId } = req.body as { repoId?: string; projectId?: unknown };
//   const projectId = typeof rawProjectId === 'string' && rawProjectId ? rawProjectId : null;
//   const userId = req.user?.id;
//   const workspaceId = req.user?.workspaceId;
//   if (!userId || !workspaceId) {
//     res.status(401).json({ error: 'Authentication required' });
//     return;
//   }
//   if (!repoId) {
//     res.status(400).json({ error: 'repoId is required' });
//     return;
//   }
//   const repo = await db.repo.findFirst({
//     where: { id: repoId, workspaceId },
//     select: { url: true, canonicalUrl: true },
//   });
//   if (!repo) {
//     res.status(404).json({ error: 'Repository not found' });
//     return;
//   }
//   const repoUrl = repo.canonicalUrl || repo.url;
//   const provider = detectVcsProvider(repoUrl);
//   // detectVcsProvider treats any non-GitHub URL as Bitbucket, so also require the
//   // configured Bitbucket host — otherwise a GitLab URL surfaces as a Bitbucket auth error.
//   const bitbucketHost = config.bitbucket.baseUrl.replace(/^https?:\/\//, '').split('/')[0] || null;
//   const isSupported =
//     provider === VCSProviderType.GITHUB ||
//     (provider === VCSProviderType.BITBUCKET_SERVER && !!bitbucketHost && repoUrl.includes(bitbucketHost));
//   if (!isSupported) {
//     res.json({
//       services: [],
//       message: 'AI suggestions support GitHub and Bitbucket Server repositories.',
//     });
//     return;
//   }
//   try {
//     if (projectId) {
//       const project = await db.project.findUnique({
//         where: { id: projectId },
//         select: { workspaceId: true },
//       });
//       if (!project || project.workspaceId !== workspaceId) {
//         res.status(404).json({ error: 'Project not found' });
//         return;
//       }
//     }
//     const paths =
//       provider === VCSProviderType.GITHUB
//         ? await listGitHubRepoFilePaths(repoUrl)
//         : await listBitbucketRepoFilePaths(repoUrl);
//     const result = await suggestReleaseServices({ paths }, { projectId: projectId ?? null, userId });
//     res.json(result);
//   } catch (e) {
//     const msg = e instanceof Error ? e.message : String(e);
//     logger.error('[CommitAnalysis] suggest-services failed', { repoId, error: msg });
//     res.status(500).json({ error: 'Failed to suggest services for this repository' });
//   }
// });

