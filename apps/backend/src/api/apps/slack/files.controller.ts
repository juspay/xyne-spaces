import path from 'node:path';
import type { Readable } from 'node:stream';
import type { IncomingHttpHeaders } from 'node:http';
import type { Response } from 'express';
import mime from 'mime';
import { MessageType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { appPermission } from '@/apps/access';
import { findOrCreateConversation } from '@/apps/core/conversationUtils';
import { ingestAttachment } from '@/apps/core/fileUtils';
import { transformSlackError } from '@/apps/platform-adapters/slack/error-transformer';
import { resolveSlackChannel } from '@/apps/platform-adapters/slack/middleware';
import { transformFilesUpload } from '@/apps/platform-adapters/slack/request-transformers/files';
import { deriveFiletype, transformFilesUploadResponse } from '@/apps/platform-adapters/slack/response-transformers/files';
import type { SlackFileObject } from '@/apps/platform-adapters/slack/types';
import { repositories } from '@/database/repositories';
import { controller, stream, type AppCaller } from '@/framework/api';
import { classifyUpload, MAX_FILE_SIZE_BYTES, screenUploadBuffer, uploadConfig } from '@/middleware/upload';
import { type UploadedFileResult, uploadFiles } from '@/services/fileUploadService';
import { redisService } from '@/services/redisService';
import type { AuthenticatedUser } from '@/types/express';
import { decodeUploadFilename } from '@/utils/filename';
import { logger } from '@/utils/logger';
import { fieldNames } from '@/utils/redact';
import { resolveSlackThreadConversationId } from './chat.controller';

// ─── Slack-compatible file uploads (/apps/slack/files.*, /apps/slack/_upload/:fileId) ────────
// The old SlackController handlers (platform-adapters/slack/controller.ts), moved as they were:
// each writes its own answer (`stream`), HTTP 200 with Slack's `{ ok, ... }`, or the binary
// step's plain-text `OK`. An unexpected error is its Slack code (HTTP 200), as the old wrapSlackHandler
// answered. Bodies are checked here, as before, so a bad one is `invalid_arguments`.

// ========== Argument schemas ==========

function parseJsonString(value: unknown): unknown {
	if (typeof value !== 'string') return value;
	try {
		return JSON.parse(value);
	} catch {
		return value;
	}
}

const SlackOptionalStringSchema = z
	.string()
	.nullable()
	.optional()
	.transform((value) => value ?? undefined);

const FilesUploadSchema = z.object({
	channels: z.string().min(1, 'channels is required'),
	initial_comment: z.string().optional(),
	thread_ts: SlackOptionalStringSchema,
	title: z.string().optional(),
	filename: z.string().optional(),
	filetype: z.string().optional(),
	content: z.string().optional(),
});

const GetUploadURLExternalSchema = z.object({
	filename: z.string().min(1, 'filename is required'),
	length: z.preprocess((val) => (typeof val === 'string' ? parseInt(val, 10) : val), z.number().int().positive()),
});

const CompleteUploadExternalSchema = z.object({
	files: z.preprocess(
		parseJsonString,
		z
			.array(
				z.object({
					id: z.string().min(1),
					title: z.string().optional(),
				}),
			)
			.min(1),
	),
	channel_id: z.string().optional(),
	channels: z.string().optional(),
	initial_comment: z.string().optional(),
	thread_ts: SlackOptionalStringSchema,
});

// ========== File Upload V2 State ==========

const UPLOAD_REDIS_PREFIX = 'slack_upload:';
const UPLOAD_TTL_SECONDS = 1800;

/**
 * An upload's state in Redis between the three upload steps. The upload result is kept without
 * its file names: UploadedFileResult types them as possibly sealed, and Redis payloads carry no
 * sealed text. They are this upload's own `filename` (plain, from the app), decoded as
 * uploadFiles decodes it, and are put back from it (withNames).
 */
interface FileUploadV2State {
	filename: string;
	userId: string;
	appId: string;
	status: 'pending' | 'uploaded';
	uploadResult?: Omit<UploadedFileResult, 'originalName' | 'fileName'>;
}

/** The stored upload result with its names, from the upload's own (plain) filename. */
function withNames(
	state: FileUploadV2State & { uploadResult: NonNullable<FileUploadV2State['uploadResult']> },
): UploadedFileResult & { originalName: string; fileName: string } {
	const name = decodeUploadFilename(state.filename);
	return { ...state.uploadResult, originalName: name, fileName: name };
}

// ========== Helpers ==========

/** The caller as the old getSlackAuthContext read it: the bot user, its app, its workspace. */
function slackCaller(user: AuthenticatedUser | undefined, app: AppCaller | undefined) {
	return { userId: user?.id ?? '', appId: app?.appId ?? '', workspaceId: user?.workspaceId };
}

/** A request header as Express's `req.get` returns it. */
function header(headers: IncomingHttpHeaders, name: string): string | undefined {
	const value = headers[name];
	return Array.isArray(value) ? value.join(', ') : value;
}

/** The answer written by `run`; anything it throws is its Slack code, HTTP 200 (the old wrapSlackHandler's answer). */
function slackStream(run: (res: Response) => Promise<void>) {
	return stream(async (res) => {
		try {
			await run(res);
		} catch (error) {
			logger.error('[SlackAdapter] Unhandled error:', error);
			res.status(200).json(transformSlackError(error));
		}
	});
}

const filesWrite = { permission: appPermission('files:write') };
/** The files routes name their channel Slack's way (`#name`, `channels` lists): the bot's workspace. */
const filesParent = { kind: 'workspace' } as const;

// ========== Controllers ==========

/** POST /apps/slack/_upload/:fileId: v2 step 2, the file's bytes (raw body, up to 50mb). */
export const slackFilesUploadBinary = controller(
	api.apps.slack.filesUploadBinary,
	{ rawBody: { limit: '50mb' }, checks: filesWrite, parent: filesParent },
	async ({ params, rawBody, headers, user, app }) =>
		slackStream(async (res) => {
			const { fileId } = params;
			if (!fileId) {
				res.status(200).json({ ok: false, error: 'invalid_arguments' });
				return;
			}

			const redisKey = `${UPLOAD_REDIS_PREFIX}${fileId}`;
			const raw = await redisService.get(redisKey);
			if (!raw) {
				res.status(200).json({ ok: false, error: 'invalid_arguments' });
				return;
			}

			const state: FileUploadV2State = JSON.parse(raw);
			if (state.status !== 'pending') {
				res.status(200).json({ ok: false, error: 'invalid_arguments' });
				return;
			}

			const { userId } = slackCaller(user, app);
			if (userId !== state.userId) {
				res.status(200).json({ ok: false, error: 'not_authed' });
				return;
			}

			const fileBuffer = rawBody;
			if (!fileBuffer || !Buffer.isBuffer(fileBuffer) || fileBuffer.length === 0) {
				res.status(200).json({ ok: false, error: 'no_file_data' });
				return;
			}

			// Authoritative size check on the actual bytes received (not a client-declared
			// length).
			if (fileBuffer.length > MAX_FILE_SIZE_BYTES) {
				res.status(200).json({ ok: false, error: 'file_too_large' });
				return;
			}

			const mimeType = header(headers, 'content-type') || 'application/octet-stream';

			// Server-side validation for the binary upload step, which does not pass
			// through multer: reject disallowed types and executable content.
			const verdict = await screenUploadBuffer(fileBuffer, state.filename, mimeType);
			if (!verdict.ok) {
				logger.warn('[SLACK-FILES-UPLOAD-V2] File rejected by content screening', {
					filename: state.filename,
					reason: verdict.reason,
				});
				res.status(200).json({ ok: false, error: 'file_type_not_allowed' });
				return;
			}

			const syntheticFile = {
				fieldname: 'file',
				originalname: state.filename,
				encoding: '7bit',
				mimetype: mimeType,
				buffer: fileBuffer,
				size: fileBuffer.length,
				stream: undefined as unknown as Readable,
				destination: '',
				filename: state.filename,
				path: '',
			} as Express.Multer.File;

			const uploadResult = (await uploadFiles([syntheticFile]))[0];
			if (!uploadResult) {
				throw new Error('File upload returned no result');
			}

			state.status = 'uploaded';
			state.uploadResult = {
				fileSize: uploadResult.fileSize,
				mimeType: uploadResult.mimeType,
				fileUrl: uploadResult.fileUrl,
				thumbnailUrl: uploadResult.thumbnailUrl,
				width: uploadResult.width,
				height: uploadResult.height,
				metadata: uploadResult.metadata,
			};
			await redisService.set(redisKey, JSON.stringify(state), UPLOAD_TTL_SECONDS);

			res.status(200).send('OK');
		}),
);

/** POST /apps/slack/files.upload: v1, multipart (`file`, up to 10 `files`) or a `content` snippet. */
export const slackFilesUpload = controller(
	api.apps.slack.filesUpload,
	{
		upload: uploadConfig.fields([
			{ name: 'file', maxCount: 1 },
			{ name: 'files', maxCount: 10 },
		]),
		checks: filesWrite,
		parent: filesParent,
	},
	async ({ body, query, files, user, app }) =>
		slackStream(async (res) => {
			logger.info('[SLACK-FILES-UPLOAD] Received request', { bodyFields: fieldNames(body), queryFields: fieldNames(query) });
			const parsed = FilesUploadSchema.safeParse(body);
			if (!parsed.success) {
				res.status(200).json({ ok: false, error: 'invalid_arguments' });
				return;
			}

			const args = transformFilesUpload(parsed.data);
			if (!args.channelId) {
				res.status(200).json({ ok: false, error: 'channel_not_found' });
				return;
			}

			const channelId = await resolveSlackChannel(args.channelId);
			const context = slackCaller(user, app);
			const isParticipant = await repositories.channelParticipants.isParticipant(channelId, context.userId);
			if (!isParticipant) {
				res.status(200).json({ ok: false, error: 'not_in_channel' });
				return;
			}
			const channel = await repositories.channels.findById(channelId);
			const threadResolution = await resolveSlackThreadConversationId(args.conversationId, channelId);
			if (threadResolution.error) {
				res.status(200).json({ ok: false, error: threadResolution.error });
				return;
			}

			// `file` first, then `files`, as req.files['file'] / req.files['files'] were read.
			const received = files ?? [];
			const uploadedFiles = [
				...received.filter((f) => f.fieldname === 'file'),
				...received.filter((f) => f.fieldname === 'files'),
			];

			if (parsed.data.filename) {
				for (const f of uploadedFiles) {
					if (!path.extname(f.originalname)) {
						f.originalname = parsed.data.filename;
					}
				}
			}

			for (const f of uploadedFiles) {
				if (f.mimetype === 'application/octet-stream') {
					const inferred = mime.getType(f.originalname);
					if (inferred) f.mimetype = inferred;
				}
			}

			if (uploadedFiles.length === 0 && parsed.data.content) {
				uploadedFiles.push({
					fieldname: 'file',
					originalname: parsed.data.filename || `${parsed.data.title || 'snippet'}.txt`,
					encoding: '7bit',
					mimetype: 'text/plain',
					buffer: Buffer.from(parsed.data.content),
					size: Buffer.byteLength(parsed.data.content),
				} as Express.Multer.File);
			}

			if (uploadedFiles.length === 0) {
				res.status(200).json({ ok: false, error: 'no_file_data' });
				return;
			}

			// Server-side content validation: reject disallowed types and executable
			// content even when the extension/MIME look benign.
			for (const f of uploadedFiles) {
				const verdict = await screenUploadBuffer(f.buffer, f.originalname, f.mimetype);
				if (!verdict.ok) {
					logger.warn('[SLACK-FILES-UPLOAD] File rejected by content screening', {
						filename: f.originalname,
						reason: verdict.reason,
					});
					res.status(200).json({ ok: false, error: 'file_type_not_allowed' });
					return;
				}
			}

			const result = await ingestAttachment({
				files: uploadedFiles,
				channelId,
				userId: context.userId,
				text: args.text,
				conversationId: threadResolution.conversationId,
				metadata: args.metadata,
				workspaceId: context.workspaceId,
			});

			res.status(200).json(
				transformFilesUploadResponse(result, {
					channelId,
					channelName: channel?.name,
					scopeType: channel?.scopeType,
					visibility: channel?.visibility,
				}),
			);
		}),
);

/** POST /apps/slack/files.getUploadURLExternal: v2 step 1. */
export const slackFilesGetUploadURLExternal = controller(
	api.apps.slack.filesGetUploadURLExternal,
	{ checks: filesWrite, parent: filesParent },
	async ({ body, headers, protocol, route, user, app }) =>
		slackStream(async (res) => {
			const parsed = GetUploadURLExternalSchema.safeParse(body);
			if (!parsed.success) {
				res.status(200).json({ ok: false, error: 'invalid_arguments' });
				return;
			}

			const { filename, length } = parsed.data;
			// Fail fast: reject a disallowed file type by name before issuing an upload
			// URL. The binary step re-checks name and content once the bytes arrive.
			if (classifyUpload(undefined, filename) !== 'allowed') {
				res.status(200).json({ ok: false, error: 'file_type_not_allowed' });
				return;
			}
			// Bound the declared size server-side rather than trusting the client value;
			// the binary step enforces the actual byte length as the authoritative check.
			if (length > MAX_FILE_SIZE_BYTES) {
				res.status(200).json({ ok: false, error: 'file_too_large' });
				return;
			}
			const { userId, appId } = slackCaller(user, app);
			const fileId = uuidv4();

			const state: FileUploadV2State = {
				filename,
				userId,
				appId,
				status: 'pending',
			};
			await redisService.set(`${UPLOAD_REDIS_PREFIX}${fileId}`, JSON.stringify(state), UPLOAD_TTL_SECONDS);

			const forwardedProto = header(headers, 'x-forwarded-proto') || protocol;
			const host = header(headers, 'host');
			// The Slack router's base path (req.baseUrl before: /api/apps/slack), as the request named it.
			const baseUrl = route.path.replace(/\/files\.getUploadURLExternal\/?$/i, '');
			const uploadUrl = `${forwardedProto}://${host}${baseUrl}/_upload/${fileId}`;

			res.status(200).json({ ok: true, upload_url: uploadUrl, file_id: fileId });
		}),
);

/** POST /apps/slack/files.completeUploadExternal: v2 step 3. */
export const slackFilesCompleteUploadExternal = controller(
	api.apps.slack.filesCompleteUploadExternal,
	{ checks: filesWrite, parent: filesParent },
	async ({ body, user, app }) =>
		slackStream(async (res) => {
			const parsed = CompleteUploadExternalSchema.safeParse(body);
			if (!parsed.success) {
				res.status(200).json({ ok: false, error: 'invalid_arguments' });
				return;
			}

			const { files, channel_id, channels, initial_comment, thread_ts } = parsed.data;
			const { userId } = slackCaller(user, app);

			const uploadedResults: (UploadedFileResult & { originalName: string; fileName: string })[] = [];
			const redisKeys: string[] = [];

			for (const file of files) {
				const redisKey = `${UPLOAD_REDIS_PREFIX}${file.id}`;
				const raw = await redisService.get(redisKey);
				if (!raw) {
					res.status(200).json({ ok: false, error: 'invalid_arguments' });
					return;
				}

				const state: FileUploadV2State = JSON.parse(raw);
				const uploadResult = state.uploadResult;
				if (state.status !== 'uploaded' || !uploadResult) {
					res.status(200).json({ ok: false, error: 'invalid_arguments' });
					return;
				}
				if (state.userId !== userId) {
					res.status(200).json({ ok: false, error: 'not_authed' });
					return;
				}

				uploadedResults.push(withNames({ ...state, uploadResult }));
				redisKeys.push(redisKey);
			}

			const responseFiles: SlackFileObject[] = files.map((f, i) => {
				const uploaded = uploadedResults[i];
				const name = uploaded.originalName;
				return {
					id: f.id,
					name,
					title: f.title ?? name,
					filetype: deriveFiletype(name, uploaded.mimeType),
					size: uploaded.fileSize,
					mimetype: uploaded.mimeType,
					url_private: uploaded.fileUrl,
					permalink: uploaded.fileUrl,
				};
			});

			const [shareChannel] = (channel_id ?? channels ?? '')
				.split(',')
				.map((channel) => channel.trim())
				.filter(Boolean);

			if (!shareChannel) {
				for (const key of redisKeys) {
					await redisService.del(key);
				}
				res.status(200).json({ ok: true, files: responseFiles });
				return;
			}

			const channelId = await resolveSlackChannel(shareChannel);
			const isParticipant = await repositories.channelParticipants.isParticipant(channelId, userId);
			if (!isParticipant) {
				res.status(200).json({ ok: false, error: 'not_in_channel' });
				return;
			}

			const threadResolution = await resolveSlackThreadConversationId(thread_ts, channelId);
			if (threadResolution.error) {
				res.status(200).json({ ok: false, error: threadResolution.error });
				return;
			}

			const conversationResult = await findOrCreateConversation(
				channelId,
				userId,
				initial_comment ?? '',
				false,
				threadResolution.conversationId,
				uploadedResults,
				MessageType.BOT,
			);

			const dbAttachments = await repositories.messageAttachments.findByMessageId(conversationResult.messageId);

			// Match by file URL to avoid index-based race conditions
			const dbAttachmentByUrl = new Map(dbAttachments.map((a) => [a.url, a.id]));

			const responseFilesWithDbIds = responseFiles.map((f) => ({
				...f,
				id: dbAttachmentByUrl.get(f.url_private) ?? undefined,
			}));

			for (const key of redisKeys) {
				await redisService.del(key);
			}

			res.status(200).json({ ok: true, files: responseFilesWithDbIds });
		}),
);
