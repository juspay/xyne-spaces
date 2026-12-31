import type { Response } from 'express';
import { AttachmentEntityType, AttachmentUploadStatus } from '@xyne/shared';
import { api } from '@xyne/spec';
import { normalizeStoragePath } from '@xyne/storage';
import { config } from '@/config/env';
import { deskMetricsController } from '@/controllers/deskMetricsController';
import { db } from '@/database/client';
import { type AccessCheck, ContractError, controller, stream } from '@/framework/api';
import { deskReportGenerationService, STUCK_PENDING_HOURS } from '@/services/deskReportGenerationService';
import { storageService } from '@/services/storage/index';
import { UserManagementService } from '@/services/userManagementService';
import { assertChannelMembershipOf, canViewDeskInsights, isDeskOwnerOrChannelAdmin } from '@/utils/channelMembership';
import { logger } from '@/utils/logger';

/** A desk's report panel (DeskReportPanelController before). */

const userManagementService = UserManagementService.getInstance();

/** Hard cap on how many distinct avatars we inline per report — a
 *  prompt-injected report must not fan out into unbounded storage reads. */
const MAX_INLINE_AVATARS = 50;
/** Skip (placeholder) any single avatar larger than this once inlined. */
const MAX_AVATAR_BYTES = 2 * 1024 * 1024; // 2 MB
/** 1x1 transparent GIF used when an avatar can't be resolved — we must never
 *  leave the original authenticated URL behind (it 401s cookielessly). */
const TRANSPARENT_PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

// <img ... src="URL"> / src='URL' — captures pre-src text, the quote, and the URL.
const IMG_SRC_RE = /(<img\b[^>]*?\bsrc\s*=\s*)(["'])(.*?)\2/gi;
// Authenticated same-origin avatar endpoint, relative or absolute:
//   /api/users/<id>/picture?v=<path>   or   https://host/api/users/<id>/picture
const AVATAR_URL_RE = /^(?:https?:\/\/[^/]+)?\/api\/users\/([^/?#]+)\/picture(?:[?#].*)?$/i;

/** Resolve one user's avatar to a data: URI using the SAME storage path a
 *  direct GET /api/users/<id>/picture would (mirrors
 *  userManagementController.streamProfilePicture). Returns null on any miss
 *  or oversize so the caller can fall back to a neutral placeholder. */
async function resolveAvatarDataUri(userId: string): Promise<string | null> {
  try {
    const user = await userManagementService.getUser(userId);
    const gcsPath = user?.picture;
    if (!gcsPath) return null;
    if (!(await storageService.fileExists(gcsPath))) return null;
    const metadata = await storageService.getFileMetadata(gcsPath);
    const declaredSize = parseInt(String(metadata.size ?? '0'), 10);
    if (Number.isFinite(declaredSize) && declaredSize > MAX_AVATAR_BYTES) return null;
    const buffer = await storageService.getFileBuffer(gcsPath);
    if (buffer.length > MAX_AVATAR_BYTES) return null;
    const contentType = metadata.contentType || 'image/png';
    return `data:${contentType};base64,${buffer.toString('base64')}`;
  } catch (err) {
    logger.warn('[DeskReportPanel] failed to inline avatar', { userId, error: err });
    return null;
  }
}

/** Rewrite authenticated same-origin avatar <img> sources in the report HTML
 *  to self-contained data: URIs, so the report renders inside the still-opaque
 *  sandboxed iframe without any cookie'd request. Non-authenticated, external,
 *  and data: images are left untouched. */
async function inlineAvatarImages(html: string): Promise<string> {
  const ids = new Set<string>();
  for (const m of html.matchAll(IMG_SRC_RE)) {
    const avatar = AVATAR_URL_RE.exec(m[3] ?? '');
    if (!avatar) continue;
    ids.add(avatar[1]!);
    if (ids.size >= MAX_INLINE_AVATARS) break;
  }
  if (ids.size === 0) return html;

  const resolved = new Map<string, string>();
  await Promise.all(
    [...ids].map(async (id) => {
      resolved.set(id, (await resolveAvatarDataUri(id)) ?? TRANSPARENT_PIXEL);
    }),
  );

  return html.replace(IMG_SRC_RE, (full: string, pre: string, quote: string, src: string) => {
    const avatar = AVATAR_URL_RE.exec(src);
    if (!avatar) return full;
    // Ids beyond the cap were never resolved — still must not keep their
    // authenticated URL (cookieless 401), so fall back to the placeholder.
    const dataUri = resolved.get(avatar[1]!) ?? TRANSPARENT_PIXEL;
    return `${pre}${quote}${dataUri}${quote}`;
  });
}

/** Maps the DB's uppercase enum to the lowercase status shape the frontend expects. */
function toClientStatus(uploadStatus: string | null): 'pending' | 'completed' | 'failed' {
  if (uploadStatus === AttachmentUploadStatus.COMPLETED) return 'completed';
  if (uploadStatus === AttachmentUploadStatus.FAILED) return 'failed';
  return 'pending';
}

type DeskMember = { userId: string; channelId: string };

/** A member of the desk's channel. Hands the handler the caller's id. */
async function deskMember(user: { id?: string; workspaceId?: string } | undefined, channelId: string): Promise<DeskMember> {
  const access = await assertChannelMembershipOf(user, channelId);
  if (!access.ok) throw new ContractError(access.status, { success: false, error: access.error });
  return { userId: access.userId, channelId };
}

const deskMemberCheck: AccessCheck<DeskMember> = async ({ params, user }) =>
  deskMember(user, (params as { channelId: string }).channelId);

async function deskOwnerUserId(channelId: string): Promise<string | null | undefined> {
  return (await db.emailChannelPreference.findUnique({ where: { channelId }, select: { ownerUserId: true } }))?.ownerUserId;
}

/** The IST days from `date` to `to`, or `date` alone. */
function reportDays({ date, to = date }: { date?: string; to?: string }): { createdAt?: { gte: Date; lt: Date } } {
  if (!date) return {};
  const lastDay = new Date(`${to}T00:00:00+05:30`);
  return { createdAt: { gte: new Date(`${date}T00:00:00+05:30`), lt: new Date(lastDay.getTime() + 24 * 60 * 60 * 1000) } };
}

function trigger(metadata: Record<string, unknown>): { triggeredBy: string | null; triggeredByUserId: string | null } {
  return {
    triggeredBy: (metadata['triggeredBy'] as string | undefined) ?? null,
    triggeredByUserId: (metadata['triggeredByUserId'] as string | undefined) ?? null,
  };
}

/** GET /desk-report/desks: every desk whose reports the caller may read (the desk-insights rule), with where its reports stand. */
export const deskReportDesks = controller(api.deskReport.desks, async ({ user }) => {
  try {
    const { desks } = await deskMetricsController.desksFor(user);
    const channelIds = desks.map((desk) => desk.channelId);
    const [enabled, reports] = await Promise.all([
      db.emailChannelPreference.findMany({
        where: { channelId: { in: channelIds }, deskReportEnabled: true },
        select: { channelId: true },
      }),
      db.messageAttachment.groupBy({
        by: ['entityId', 'uploadStatus'],
        where: { entityType: AttachmentEntityType.DESK_REPORT, entityId: { in: channelIds }, isDeleted: false },
        _max: { createdAt: true },
      }),
    ]);
    const enabledIds = new Set(enabled.map((row) => row.channelId));
    const newest = new Map(reports.map((row) => [`${row.entityId}:${row.uploadStatus}`, row._max.createdAt]));
    const stuckCutoff = Date.now() - STUCK_PENDING_HOURS * 60 * 60 * 1000;

    return {
      success: true as const,
      desks: channelIds.map((channelId) => ({
        channelId,
        enabled: enabledIds.has(channelId),
        lastReportAt: newest.get(`${channelId}:${AttachmentUploadStatus.COMPLETED}`)?.toISOString() ?? null,
        generating: Number(newest.get(`${channelId}:${AttachmentUploadStatus.PENDING}`) ?? 0) >= stuckCutoff,
      })),
    };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[DeskReportPanel] listDesks failed', { error: err });
    throw new ContractError(500, { success: false, error: 'Failed to list desk reports' });
  }
});

/** GET /desk-report/:channelId/latest: the latest report's state, and whether the caller may generate one. */
export const deskReportLatest = controller(api.deskReport.latest, { checks: { desk: deskMemberCheck } }, async ({ access, query }) => {
  const { channelId, userId } = access.desk;
  try {
    // Computed server-side and returned as `canGenerate` so the panel's
    // button visibility can never drift from what generate enforces.
    const ownerUserId = await deskOwnerUserId(channelId);
    const canGenerate = await isDeskOwnerOrChannelAdmin(channelId, userId, ownerUserId);
    // Only desk-insights viewers see reports — members get nothing, not even
    // the latest status. Generating stays owner/admin only.
    if (!canGenerate && !(await canViewDeskInsights(channelId, userId, ownerUserId))) {
      throw new ContractError(403, { success: false, error: 'Only the desk owner or a channel admin can view reports for this desk' });
    }

    // Query the latest completed report and the newest row directly via
    // uploadStatus — no fixed-window scan to push a completed report out of view.
    const filter = query.id ? { id: query.id } : reportDays(query);
    const [newest, completed, dayReports] = await Promise.all([
      db.messageAttachment.findFirst({
        where: { entityType: AttachmentEntityType.DESK_REPORT, entityId: channelId, isDeleted: false, ...filter },
        orderBy: { createdAt: 'desc' },
      }),
      db.messageAttachment.findFirst({
        where: {
          entityType: AttachmentEntityType.DESK_REPORT,
          entityId: channelId,
          isDeleted: false,
          uploadStatus: AttachmentUploadStatus.COMPLETED,
          ...filter,
        },
        orderBy: { createdAt: 'desc' },
      }),
      query.date
        ? db.messageAttachment.findMany({
            where: {
              entityType: AttachmentEntityType.DESK_REPORT,
              entityId: channelId,
              isDeleted: false,
              uploadStatus: AttachmentUploadStatus.COMPLETED,
              ...reportDays(query),
            },
            orderBy: { createdAt: 'desc' },
            select: { id: true, createdAt: true, metadata: true },
            take: 200,
          })
        : [],
    ]);
    const reports = dayReports.map((row) => {
      const metadata = (row.metadata as Record<string, unknown> | null) ?? {};
      const createdAt = row.createdAt.toISOString();
      return { id: row.id, createdAt, generatedAt: (metadata['generatedAt'] as string | undefined) ?? createdAt, ...trigger(metadata) };
    });

    if (!newest) return { success: true as const, data: null, canGenerate, reports };

    // A 'pending' row older than this is a crashed/dropped run, not still
    // generating — don't show "Generating…" forever.
    const stuckCutoff = new Date(Date.now() - STUCK_PENDING_HOURS * 60 * 60 * 1000);
    const isStuckPending = newest.uploadStatus === AttachmentUploadStatus.PENDING && newest.createdAt < stuckCutoff;
    const generating = newest.uploadStatus === AttachmentUploadStatus.PENDING && !isStuckPending;

    if (!completed) {
      // Never had a completed report — surface the newest row's own state
      // (pending/failed) as before.
      const metadata = (newest.metadata as Record<string, unknown> | null) ?? {};
      return {
        success: true as const,
        data: {
          status: isStuckPending ? ('failed' as const) : toClientStatus(newest.uploadStatus),
          url: null,
          generatedAt: (metadata['generatedAt'] as string | undefined) ?? newest.createdAt.toISOString(),
          rangeDays: (metadata['rangeDays'] as number | undefined) ?? 1,
          agentSlug: (metadata['agentSlug'] as string | undefined) ?? null,
          error: isStuckPending ? 'Generation timed out' : ((metadata['error'] as string | undefined) ?? null),
          generating,
          ...trigger(metadata),
        },
        canGenerate,
        reports,
      };
    }

    const metadata = (completed.metadata as Record<string, unknown> | null) ?? {};
    // Only surface an error if the newest attempt failed (or timed out) AND
    // it's not the one already represented by `completed` — i.e. a
    // regeneration attempt failed after this report was generated.
    const newestFailed = (newest.uploadStatus === AttachmentUploadStatus.FAILED || isStuckPending) && newest.id !== completed.id;
    const newestMetadata = newestFailed ? ((newest.metadata as Record<string, unknown> | null) ?? {}) : null;

    return {
      success: true as const,
      data: {
        status: 'completed' as const,
        // `latest.url` is a raw storage path, not a fetchable web URL —
        // point the client at our own streaming route instead.
        url: `/desk-report/${encodeURIComponent(channelId)}/view?id=${completed.id}`,
        generatedAt: (metadata['generatedAt'] as string | undefined) ?? completed.createdAt.toISOString(),
        rangeDays: (metadata['rangeDays'] as number | undefined) ?? 1,
        agentSlug: (metadata['agentSlug'] as string | undefined) ?? null,
        error: newestFailed
          ? isStuckPending
            ? 'Generation timed out'
            : ((newestMetadata?.['error'] as string | undefined) ?? 'Generation failed')
          : null,
        generating,
        ...trigger(metadata),
      },
      canGenerate,
      reports,
    };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[DeskReportPanel] getLatest failed', { channelId, error: err });
    throw new ContractError(500, { success: false, error: 'Failed to fetch desk report' });
  }
});

type DeskReportView = { html: string; filename: string };

/** What a report may load, in the panel and as a downloaded file: nothing from another site. */
const REPORT_CONTENT_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  // The report's own images only: a remote one would send its address to another site.
  'img-src data:',
  "connect-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
];

/** The report with its policy inside: a downloaded file has no response headers. */
function withContentPolicy(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${REPORT_CONTENT_POLICY.join('; ')}">`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => `${head}${meta}`) : `${meta}${html}`;
}

/** The latest completed report's HTML, avatars inlined. Same gate as `latest`. */
async function loadDeskReportView({ channelId, userId }: DeskMember, id?: string): Promise<DeskReportView> {
  if (!(await canViewDeskInsights(channelId, userId, await deskOwnerUserId(channelId)))) {
    throw new ContractError(403, { error: 'Only the desk owner or a channel admin can view reports for this desk' });
  }

  // Must match latest — serve the latest COMPLETED row directly via
  // uploadStatus, not just the newest, since a regeneration may still be
  // pending.
  const report = await db.messageAttachment.findFirst({
    where: {
      entityType: AttachmentEntityType.DESK_REPORT,
      entityId: channelId,
      isDeleted: false,
      uploadStatus: AttachmentUploadStatus.COMPLETED,
      ...(id && { id }),
    },
    orderBy: { createdAt: 'desc' },
  });
  if (!report || !report.url) throw new ContractError(404, { error: 'No completed desk report for this channel' });

  const filePath = normalizeStoragePath(report.url);
  if (!filePath) throw new ContractError(404, { error: 'Report file not found' });
  const buffer = await storageService.getFileBuffer(filePath);
  // Inline authenticated avatar <img>s as data: URIs so the report renders
  // inside the opaque sandboxed iframe (and in a downloaded file) without
  // any cookie'd /api/users/.../picture request that would 401.
  const html = await inlineAvatarImages(buffer.toString('utf-8'));
  return { html, filename: encodeURIComponent('desk-report.html')  /* originalFilename is a sealed column */ };
}

function sendDeskReportView(res: Response, { html, filename }: DeskReportView, download: boolean): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${filename}"`);
  res.setHeader('Cache-Control', 'private, max-age=60');
  if (!download) {
    // helmet's default X-Frame-Options/CSP would otherwise block this
    // route's whole purpose — embedding in the dashboard's iframe.
    res.removeHeader('X-Frame-Options');
    res.setHeader(
      'Content-Security-Policy',
      [
        // Keep the report on an OPAQUE origin: it is agent-generated,
        // prompt-injection-influenceable HTML, so it must never run its
        // scripts with first-party (allow-same-origin) privileges. The
        // authenticated avatar <img>s that used to 401 cookielessly under
        // this sandbox are instead inlined as data: URIs server-side
        // (see inlineAvatarImages), so no directive needs relaxing.
        'sandbox allow-scripts',
        ...REPORT_CONTENT_POLICY,
        `frame-ancestors 'self' ${config.frontendUrl}`,
      ].join('; '),
    );
  }
  res.status(200).send(download ? withContentPolicy(html) : html);
}

/** GET /desk-report/:channelId/view: the latest completed report's HTML (`download=1`: as an attachment). */
const refusalText = (err: ContractError): string => {
  const error = (err.body as { error?: unknown }).error;
  return typeof error === 'string' ? error : err.message;
};

// The report opens in an iframe, so its refusals are plain text, not JSON.
export const deskReportView = controller(api.deskReport.view, async ({ params, user, query }) => {
  try {
    const report = await loadDeskReportView(await deskMember(user, params.channelId), query.id);
    return stream(async (res) => sendDeskReportView(res, report, query.download === '1'));
  } catch (err) {
    if (err instanceof ContractError) return stream(async (res) => void res.status(err.status).send(refusalText(err)));
    logger.error('[DeskReportPanel] serveReport failed', { channelId: params.channelId, error: err });
    return stream(async (res) => void res.status(500).send('Failed to load desk report'));
  }
});

/** POST /desk-report/:channelId/generate: the manual "generate now". Desk owner or channel admin. */
export const generateDeskReport = controller(api.deskReport.generate, { checks: { desk: deskMemberCheck } }, async ({ access }) => {
  const { channelId, userId } = access.desk;
  try {
    const pref = await db.emailChannelPreference.findUnique({
      where: { channelId },
      select: {
        channelId: true,
        ownerUserId: true,
        workspaceId: true,
        deskReportEnabled: true,
        deskReportAgentSlug: true,
        deskReportRangeDays: true,
      },
    });

    if (!(await isDeskOwnerOrChannelAdmin(channelId, userId, pref?.ownerUserId))) {
      throw new ContractError(403, { success: false, error: 'Only the desk owner or a channel admin can generate a report for this desk' });
    }
    if (!pref?.deskReportEnabled) {
      throw new ContractError(400, { success: false, error: 'Desk report is not enabled for this desk' });
    }

    const result = await deskReportGenerationService.generateReportForChannel(pref, userId);
    return { success: result.success, ...(result.error !== undefined && { error: result.error }) };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[DeskReportPanel] generateNow failed', { channelId, error: err });
    throw new ContractError(500, { success: false, error: 'Failed to trigger desk report' });
  }
});
