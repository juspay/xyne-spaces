import { ChannelType, RecordingType } from '@xyne/shared';
import { type api, type RouteBody, type RouteResponse, UnreadableString } from '@xyne/spec';
import { config } from '@/config/env';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { adapterRegistry } from '@/integrations/core/adapterRegistry';
import type { OutgoingAttachment } from '@/integrations/core/baseMailReplySender';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import { callRecordingService } from '@/services/callRecordingService';
import { callShareService, type CallAccessLevel } from '@/services/callShareService';
import { canvasAuthService } from '@/services/canvasAuthService';
import { convertBlockNoteToMarkdown } from '@/services/canvasService';
import { getEncryptionProvider, type CanvasRef } from '@/services/encryption';
import { sealTarget } from '@/services/encryption/egress';
import { GoogleService } from '@/services/googleService';
import { MicrosoftDeskService } from '@/services/microsoftDeskService';
import { transcriptService } from '@/services/transcriptService';
import { normalizeStoragePath } from '@xyne/storage';
import { callSubject, isRecording } from '@/utils/callTypeUtils';
import { extractEmailAddress } from '@/utils/email';
import { readCanvasContent } from '@/utils/canvasContentWriter';
import { canvasRefToken, newCanvasRefNonce, type CanvasRefs } from '@/utils/canvasRef';
import { logger } from '@/utils/logger';
import { UnreadableMailTooLargeError, attachmentByteLength, concatMailText, type MailText } from '@/services/email/unreadableMail';

type SendRecordingEmailInput = RouteBody<typeof api.calls.call.sendEmail>;
type RecordingEmailAttachmentKind = SendRecordingEmailInput['attachments'][number];
type RecordingCall = NonNullable<Awaited<ReturnType<typeof repositories.calls.findByExternalId>>>;

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const RECORDING_EMAIL_SOURCE_TYPE = 'google-recording-email';

interface RecordingEmailAttachmentDescriptor {
  kind: RecordingEmailAttachmentKind;
  label: string;
  filename: string;
  mimeType: string;
  detail: string;
}

interface RecordingEmailSender {
  channelId: string | null;
  sourceId: string;
  sourceName: string;
  encryptedCredentials: string;
  email: string;
  name: string;
}

/** A keyed canvas goes out as a canvasRef token; the egress proxy puts its Markdown in. */
type EmailAttachment = OutgoingAttachment & { canvasRef?: CanvasRef; canvasRefNonce?: string };

/** A refusal, answered as `{ error }` with its status. */
export class RecordingEmailError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = 'RecordingEmailError';
  }
}

const normalizedEmail = (value: string): string => value.trim().toLowerCase();

const normalizeRecipients = (recipients: readonly string[]): string[] => [
  ...new Set(recipients.map(normalizedEmail).filter(Boolean)),
];

const withFallbacks = (text: MailText): string =>
  typeof text === 'string' ? text : text instanceof UnreadableString ? '' : text.map((p) => (typeof p === 'string' ? p : p instanceof UnreadableString ? '' : (p.fallback ?? ''))).join('');

const filenameFromStoragePath = (path: string, fallback: string): string =>
  path.split('/').filter(Boolean).pop() || fallback;

const metadataCanvasId = (
  metadata: unknown,
  key: 'notesCanvasId' | 'detailedSummaryCanvasId'
): string | null => {
  if (!metadata || typeof metadata !== 'object') return null;
  const source = metadata as Record<string, unknown>;
  const value =
    key === 'notesCanvasId'
      ? (source.notesCanvasId ?? source.notesCanvasViewAccessId)
      : source[key];
  return typeof value === 'string' && value.trim() ? value : null;
};

const streamToBoundedBuffer = async (stream: NodeJS.ReadableStream): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      const destroyable = stream as NodeJS.ReadableStream & {
        destroy?: (reason?: Error) => void;
      };
      if (typeof destroyable.destroy === 'function') destroyable.destroy(error);
      reject(error);
    };

    stream.on('data', (chunk: Buffer | Uint8Array | string) => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buffer.length;
      if (totalBytes > MAX_ATTACHMENT_BYTES) {
        fail(
          new RecordingEmailError(
            'Recording attachment exceeds the 25MB email attachment limit. Remove it and share the recording link instead.',
            400
          )
        );
        return;
      }
      chunks.push(buffer);
    });
    stream.once('error', (error) =>
      fail(error instanceof Error ? error : new Error(String(error)))
    );
    stream.once('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
  });

/**
 * Sends recording recaps through a user's configured mailbox without creating
 * a Xyne Desk ticket. Desk's regular compose endpoint deliberately creates a
 * ticket, so recording sharing needs its own small transport boundary.
 */
export class RecordingEmailController {
  private async loadAccessibleRecording(
    actor: { id: string; workspaceId?: string },
    callId: string,
  ): Promise<{
    call: RecordingCall;
    userId: string;
    workspaceId: string;
  }> {
    const userId = actor.id;
    const workspaceId = actor.workspaceId;

    if (!userId || !workspaceId) {
      throw new RecordingEmailError('Unauthorized', 401);
    }

    const call = await repositories.calls.findByExternalId(callId);
    if (!call || (call.workspaceId !== null && call.workspaceId !== workspaceId)) {
      throw new RecordingEmailError('Recording not found', 404);
    }

    const required: CallAccessLevel = isRecording(call) ? 'edit' : 'view';
    if (!(await callShareService.hasAtLeast(call, userId, workspaceId, required))) {
      throw new RecordingEmailError('Access denied', 403);
    }

    return { call, userId, workspaceId };
  }

  /** Resolve only an email account owned by, or matching, the current user. */
  private async resolveSender(
    workspaceId: string,
    userId: string
  ): Promise<{
    account: { name: string; email: string };
    sender: RecordingEmailSender | null;
  }> {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: { name: true, displayName: true, email: true },
    });
    if (!user) {
      throw new RecordingEmailError('User account not found', 401);
    }

    const account = {
      name: user.displayName?.trim() || user.name,
      email: normalizedEmail(user.email),
    };

    const personalSource = await db.externalSource.findFirst({
      where: {
        workspaceId,
        ownerUserId: userId,
        channelId: null,
        sourceType: RECORDING_EMAIL_SOURCE_TYPE,
        isActive: true,
      },
      select: {
        id: true,
        name: true,
        displayName: true,
        credentials: true,
      },
    });
    if (personalSource && extractEmailAddress(personalSource.displayName) === account.email) {
      try {
        const adapter = adapterRegistry.getAdapter(personalSource.name);
        if (adapter.sendMailNew) {
          return {
            account,
            sender: {
              channelId: null,
              sourceId: personalSource.id,
              sourceName: personalSource.name,
              encryptedCredentials: personalSource.credentials,
              email: account.email,
              name: account.name,
            },
          };
        }
      } catch {
      }
    }

    const emailChannels = await db.channel.findMany({
      where: {
        workspaceId,
        type: ChannelType.EMAIL,
      },
      select: { id: true },
    });
    const channelIds = emailChannels.map((channel) => channel.id);

    const [sources, preferences] = await Promise.all([
      db.externalSource.findMany({
        where: { channelId: { in: channelIds }, isActive: true },
        select: {
          id: true,
          name: true,
          channelId: true,
          displayName: true,
          ownerUserId: true,
          credentials: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
      db.emailChannelPreference.findMany({
        where: { channelId: { in: channelIds } },
        select: { channelId: true, ownerUserId: true, sendAsEmail: true },
      }),
    ]);
    const preferenceByChannel = new Map(
      preferences.map((preference) => [preference.channelId, preference])
    );

    for (const source of sources) {
      if (!source.channelId) continue;
      const preference = preferenceByChannel.get(source.channelId);
      const senderEmail =
        extractEmailAddress(preference?.sendAsEmail) ??
        extractEmailAddress(source.displayName) ??
        account.email;
      const ownedByCurrentUser =
        source.ownerUserId === userId || preference?.ownerUserId === userId;
      const matchesAccount = senderEmail === account.email;
      if (!senderEmail || (!ownedByCurrentUser && !matchesAccount)) continue;

      try {
        const adapter = adapterRegistry.getAdapter(source.name);
        if (!adapter.sendMailNew) continue;
      } catch {
        continue;
      }

      return {
        account,
        sender: {
          channelId: source.channelId,
          sourceId: source.id,
          sourceName: source.name,
          encryptedCredentials: source.credentials,
          email: senderEmail,
          name: account.name,
        },
      };
    }

    const workspaceSources = await db.externalSource.findMany({
      where: {
        workspaceId,
        channelId: null,
        sourceType: { in: ['google', 'microsoft'] },
        isActive: true,
      },
      select: {
        id: true,
        name: true,
        displayName: true,
        credentials: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    for (const source of workspaceSources) {
      const senderEmail = extractEmailAddress(source.displayName);
      if (senderEmail !== account.email) continue;

      try {
        const adapter = adapterRegistry.getAdapter(source.name);
        if (!adapter.sendMailNew) continue;
      } catch {
        continue;
      }

      return {
        account,
        sender: {
          channelId: null,
          sourceId: source.id,
          sourceName: source.name,
          encryptedCredentials: source.credentials,
          email: senderEmail,
          name: account.name,
        },
      };
    }

    return { account, sender: null };
  }

  private async getCanvasDescriptor(
    canvasIdOrAccessId: string | null,
    workspaceId: string,
    userId: string,
    kind: 'notes' | 'detailed-summary'
  ): Promise<RecordingEmailAttachmentDescriptor | null> {
    const canvasId = await this.resolveAccessibleCanvasId(canvasIdOrAccessId, workspaceId, userId);
    if (!canvasId) return null;
    const canvas = await db.canvas.findFirst({
      where: { id: canvasId, workspaceId },
      select: { id: true },
    });
    if (!canvas) return null;

    const isNotes = kind === 'notes';
    return {
      kind,
      label: isNotes ? 'My notes' : 'Detailed summary',
      // The canvas title is sealed, so the listed name is the generic one.
      filename: `${isNotes ? 'notes' : 'detailed-summary'}.md`,
      mimeType: 'text/markdown',
      detail: 'Markdown',
    };
  }

  /** Resolve legacy canvas access IDs and ensure this user can view the export. */
  private async resolveAccessibleCanvasId(
    canvasIdOrAccessId: string | null,
    workspaceId: string,
    userId: string
  ): Promise<string | null> {
    if (!canvasIdOrAccessId) return null;

    const access = await canvasAuthService.checkCanvasAccess(canvasIdOrAccessId, userId);
    if (!access.canView || !access.canvas?.id) return null;

    const canvas = await db.canvas.findFirst({
      where: { id: access.canvas.id, workspaceId },
      select: { id: true },
    });
    return canvas?.id ?? null;
  }

  private async getAttachmentDescriptors(
    call: RecordingCall,
    workspaceId: string,
    userId: string
  ): Promise<RecordingEmailAttachmentDescriptor[]> {
    const descriptors: RecordingEmailAttachmentDescriptor[] = [];
    if (call.transcript) {
      descriptors.push({
        kind: 'transcript',
        label: 'Transcript',
        filename: `call_transcript_${call.externalId}.txt`,
        mimeType: 'text/plain',
        detail: 'Text',
      });
    }

    const latestRecording = await repositories.callRecordings
      .findLatestUploadedByCallId(call.id)
      .catch(() => null);
    if (latestRecording) {
      const storagePath = await callRecordingService.getStoragePathById(latestRecording.id);
      if (storagePath) {
        const isAudio = latestRecording.recordingType === RecordingType.AUDIO_ONLY;
        descriptors.push({
          kind: 'recording',
          label: isAudio ? 'Recording audio' : 'Recording video',
          filename: filenameFromStoragePath(storagePath, `recording-${latestRecording.id}.mp4`),
          mimeType: isAudio ? 'audio/mp4' : 'video/mp4',
          detail: isAudio ? 'Audio MP4' : 'Video MP4',
        });
      }
    }

    const metadata = call.metadata;
    const [notes, detailedSummary] = await Promise.all([
      this.getCanvasDescriptor(
        metadataCanvasId(metadata, 'notesCanvasId'),
        workspaceId,
        userId,
        'notes'
      ),
      this.getCanvasDescriptor(
        metadataCanvasId(metadata, 'detailedSummaryCanvasId'),
        workspaceId,
        userId,
        'detailed-summary'
      ),
    ]);
    if (notes) descriptors.push(notes);
    if (detailedSummary) descriptors.push(detailedSummary);
    return descriptors;
  }

  private async buildCanvasAttachment(
    canvasIdOrAccessId: string | null,
    workspaceId: string,
    userId: string,
    fallbackTitle: string
  ): Promise<EmailAttachment> {
    const canvasId = await this.resolveAccessibleCanvasId(canvasIdOrAccessId, workspaceId, userId);
    if (!canvasId) {
      throw new RecordingEmailError('You no longer have access to this canvas attachment', 403);
    }
    const canvas = await db.canvas.findFirst({
      where: { id: canvasId, workspaceId },
      select: { id: true, title: true, content: true, isCollaborative: true },
    });
    if (!canvas) {
      throw new RecordingEmailError('Canvas attachment is no longer available', 400);
    }

    const read = await readCanvasContent(canvas);
    if (read.encrypted) {
      if (!config.internal.transitProxyEnabled) {
        throw new RecordingEmailError('Encrypted canvases can be emailed only through the transit proxy', 409);
      }
      // the title is sealed and this mail is built as plain JSON for the egress proxy: the fallback names the file.
      return {
        name: `${fallbackTitle}.md`,
        contentType: 'text/markdown',
        content: '',
        canvasRef: { canvasId: canvas.id, workspaceId, content: read.blob },
      };
    }
    const markdown = await convertBlockNoteToMarkdown(read.blocks);
    // The canvas title is sealed: the file's heading and name are built where the mail is built.
    const body = markdown.trimEnd();
    const heading: MailText = [{ sealed: canvas.title, fallback: fallbackTitle }];
    const content = { text: concatMailText('# ', heading, body ? `\n\n${body}\n` : '\n') };
    if (attachmentByteLength(content) > MAX_ATTACHMENT_BYTES) {
      throw new RecordingEmailError(
        'Canvas attachment exceeds the 25MB email attachment limit',
        400
      );
    }

    return {
      name: [{ sealed: canvas.title, steps: ['filenameStem'], fallback: fallbackTitle }, '.md'],
      contentType: 'text/markdown',
      content,
    };
  }

  private async buildAttachments(
    call: RecordingCall,
    workspaceId: string,
    userId: string,
    selectedKinds: readonly RecordingEmailAttachmentKind[]
  ): Promise<EmailAttachment[]> {
    const selected = new Set(selectedKinds);
    const attachments: EmailAttachment[] = [];

    if (selected.has('transcript')) {
      if (!call.transcript) {
        throw new RecordingEmailError('Transcript attachment is no longer available', 400);
      }
      const transcript = await transcriptService.downloadFormattedTranscript(
        call.externalId,
        normalizeStoragePath(call.transcript)
      );
      if (!transcript) {
        throw new RecordingEmailError('Transcript attachment is no longer available', 400);
      }
      if (transcript.length > MAX_ATTACHMENT_BYTES) {
        throw new RecordingEmailError(
          'Transcript attachment exceeds the 25MB email attachment limit',
          400
        );
      }
      attachments.push({
        name: `call_transcript_${call.externalId}.txt`,
        contentType: 'text/plain',
        content: transcript,
      });
    }

    if (selected.has('recording')) {
      const latestRecording = await repositories.callRecordings.findLatestUploadedByCallId(call.id);
      if (!latestRecording) {
        throw new RecordingEmailError('Recording attachment is no longer available', 400);
      }
      const recording = await callRecordingService.streamRecordingById(latestRecording.id);
      if (!recording) {
        throw new RecordingEmailError('Recording attachment is no longer available', 400);
      }
      attachments.push({
        name: recording.filename,
        contentType:
          latestRecording.recordingType === RecordingType.AUDIO_ONLY ? 'audio/mp4' : 'video/mp4',
        content: await streamToBoundedBuffer(recording.stream),
      });
    }

    const metadata = call.metadata;
    if (selected.has('notes')) {
      attachments.push(
        await this.buildCanvasAttachment(
          metadataCanvasId(metadata, 'notesCanvasId'),
          workspaceId,
          userId,
          'notes'
        )
      );
    }
    if (selected.has('detailed-summary')) {
      attachments.push(
        await this.buildCanvasAttachment(
          metadataCanvasId(metadata, 'detailedSummaryCanvasId'),
          workspaceId,
          userId,
          'detailed-summary'
        )
      );
    }

    const nonce = newCanvasRefNonce();
    let ref = 0;
    for (const attachment of attachments) {
      if (attachment.canvasRef) {
        attachment.canvasRefNonce = nonce;
        attachment.content = canvasRefToken(nonce, ref++);
      }
    }

    const totalBytes = attachments.reduce((sum, attachment) => sum + attachmentByteLength(attachment.content), 0);
    if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      throw new RecordingEmailError(
        'Selected attachments exceed the 25MB email attachment limit. Remove a file and try again.',
        400
      );
    }

    return attachments;
  }

  /** The sender and the attachments a follow-up email for `callId` can carry. */
  async composeContext(
    actor: { id: string; workspaceId?: string },
    callId: string,
  ): Promise<RouteResponse<typeof api.calls.call.emailContext>> {
    const { call, userId, workspaceId } = await this.loadAccessibleRecording(actor, callId);
    const [{ account, sender }, attachments] = await Promise.all([
      this.resolveSender(workspaceId, userId),
      this.getAttachmentDescriptors(call, workspaceId, userId),
    ]);

    return {
      from: sender
        ? { name: sender.name, email: sender.email }
        : { name: account.name, email: account.email },
      canSend: !!sender,
      ...(sender ? { channelId: sender.channelId } : { channelId: null }),
      ...(!sender
        ? {
            unavailableReason: `Connect an email account matching your Xyne account before sending ${callSubject(
              call,
            )} recaps.`,
          }
        : {}),
      attachments,
    };
  }

  /** Send a follow-up email for `callId` from the caller's connected email account. */
  async send(
    actor: { id: string; workspaceId?: string },
    callId: string,
    input: SendRecordingEmailInput,
  ): Promise<RouteResponse<typeof api.calls.call.sendEmail>> {
    const { call, userId, workspaceId } = await this.loadAccessibleRecording(actor, callId);
    const { sender } = await this.resolveSender(workspaceId, userId);
    if (!sender) {
      throw new RecordingEmailError(
        'No outbound email account matching your user account is connected',
        409
      );
    }

    const to = normalizeRecipients(input.to);
    const toSet = new Set(to);
    const cc = normalizeRecipients(input.cc).filter((email) => !toSet.has(email));
    const attachments = await this.buildAttachments(call, workspaceId, userId, input.attachments);

    const refs = attachments.flatMap((a) => (a.canvasRef ? [a.canvasRef] : []));
    const nonce = attachments.find((a) => a.canvasRefNonce)?.canvasRefNonce;
    let result: { messageId?: string; threadId?: string };
    if (refs.length > 0 && nonce) {
      result = await this.sendThroughEgress(sender, workspaceId, { refs, nonce }, {
        subject: input.subject.trim(),
        content: input.body,
        to,
        cc,
        fromEmailAddress: sender.email,
        attachments,
      });
    } else {
      const adapter = adapterRegistry.getAdapter(sender.sourceName);
      if (!adapter.sendMailNew) {
        throw new RecordingEmailError('The connected email provider cannot send new email', 400);
      }
      result = await adapter
        .sendMailNew({
          encryptedCredentials: sender.encryptedCredentials,
          sourceId: sender.sourceId,
          subject: input.subject.trim(),
          body: input.body,
          to,
          cc,
          bcc: [],
          fromEmailAddress: sender.email,
          ...(attachments.length > 0 ? { fileAttachments: attachments } : {}),
        })
        .catch((error: unknown) => {
          // A canvas attachment's sealed title puts the whole Gmail message through the encryption service, which takes a bounded size.
          if (error instanceof UnreadableMailTooLargeError) throw new RecordingEmailError(error.message, 400);
          throw error;
        });
    }

    logger.info('[RecordingEmail] sent', {
      callId: call.externalId,
      userId,
      sourceId: sender.sourceId,
      recipientCount: to.length + cc.length,
      attachmentKinds: input.attachments,
      externalMessageId: result.messageId ?? null,
    });
    return { success: true as const, messageId: result.messageId, threadId: result.threadId };
  }

  /**
   * E4 for keyed canvases: the backend builds the provider message with canvasRef tokens for their
   * bodies, Enc seals it for the mail target, and the egress proxy fills the text in and sends it.
 */
  private async sendThroughEgress(
    sender: RecordingEmailSender,
    workspaceId: string,
    canvasRefs: CanvasRefs,
    mail: {
      subject: string;
      content: string;
      to: string[];
      cc: string[];
      fromEmailAddress: string;
      attachments: OutgoingAttachment[];
    }
  ): Promise<{ messageId?: string; threadId?: string }> {
    const provider =
      sender.sourceName === ExternalSourcePlatform.GOOGLE
        ? 'gmail'
        : sender.sourceName === ExternalSourcePlatform.MICROSOFT
          ? 'graph'
          : null;
    if (!provider) {
      throw new RecordingEmailError('The connected email provider cannot send encrypted canvases', 400);
    }
    // this mail goes as plain JSON: a legacy canvas's sealed title gives way to its fallback.
    const attachments = mail.attachments.map((a) => {
      if (typeof a.content === 'object' && !Buffer.isBuffer(a.content) && 'storedFile' in a.content) {
        throw new RecordingEmailError('A stored file cannot go in a plain JSON mail', 400);
      }
      return {
        ...a,
        name: withFallbacks(a.name),
        content: Buffer.isBuffer(a.content) || typeof a.content === 'string' ? a.content : withFallbacks(a.content.text),
      };
    });
    const { accessToken, body } = await (provider === 'gmail'
      ? GoogleService.buildRecordingEmail(sender.sourceId, { ...mail, attachments })
      : MicrosoftDeskService.createEmailSender(sender.encryptedCredentials, sender.sourceId).buildNewEmail({ ...mail, attachments }));
    const { sealed } = await getEncryptionProvider().sealEvent({
      proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion },
      workspaceId,
      body,
      // Gmail: RFC 2045 base64 folded at 76 chars. Graph: plain base64 `contentBytes`.
      canvasRefs: canvasRefs.refs.map((r) => ({
        ...r,
        encode: provider === 'gmail' ? 'base64-mime' : 'base64',
      })),
      canvasRefNonce: canvasRefs.nonce,
      // A Gmail token is sealed (the mailbox's sealed columns): opened inside the seal, never here.
      target: sealTarget({ type: 'mail', provider, accessToken }),
    });
    const response = await fetch(`${config.internal.transitProxyEgressUrl}/deliver`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sealed }),
      redirect: 'manual',
      signal: AbortSignal.timeout(config.internal.transitProxyEgressTimeoutMs),
    });
    const text = await response.text().catch(() => '');
    if (!response.ok) {
      // the refusal may echo the filled-in canvas text.
      throw new Error(`Egress transit proxy refused the email with status ${response.status}`);
    }
    const delivered = JSON.parse(text) as { status?: number; body?: string };
    const status = delivered.status ?? 0;
    if (status < 200 || status >= 300) {
      throw new Error(`The ${provider} send failed with status ${status}`);
    }
    // Gmail answers the sent message; Graph sendMail answers 202 with no body.
    const sent =
      provider === 'gmail' && delivered.body
        ? (JSON.parse(delivered.body) as { id?: string; threadId?: string })
        : {};
    return { messageId: sent.id, threadId: sent.threadId };
  }
}

export const recordingEmailController = new RecordingEmailController();
