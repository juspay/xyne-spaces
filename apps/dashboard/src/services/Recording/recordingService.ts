/**
 * Recording Service for Web Dashboard
 * Handles headless audio recording with LiveKit and backend API integration
 */

import { apiInstance } from '../clients/apiClient';
import type { AxiosResponse } from 'axios';
import { waitFor } from 'xstate';
import {
  decryptDownloadedFile,
  FILE_ENCRYPTION_HEADER,
  FILE_ENCRYPTION_HEADER_VALUE,
  hasFileContainerMagic,
} from '@xyne/shared';
import { encryptionActor, getEncryptionState } from '../../machines/encryptionMachine';
import type {
  CallEncryptionCredentials,
  DefaultOutlet,
  GrantableEntityUserAccess,
  RecordingStatus,
  TranscriptTranslation,
} from '@xyne/shared';
import {
  CallType,
  CallVisibility,
  ORIGINAL_TRANSCRIPT_LANGUAGE,
  RecordingType,
} from '@xyne/shared';
import { getSummaryModelPreference } from '../../hooks/useSummaryModelPreference';

export interface RecordingSession {
  /** Public Call ID used by the recording routes (same value as externalId). */
  callId: string;
  id: string;
  externalId: string;
  token: string;
  serverUrl: string;
  channelId: string | null;
  notesCanvasId: string;
  startTime: number;
  /** The call key, when the backend made this recording end-to-end encrypted. */
  encryption: CallEncryptionCredentials | null;
}

export interface Recording {
  id: string;
  externalId: string;
  title: string;
  status?: 'SCHEDULED' | 'ACTIVE' | 'IN_PROGRESS' | 'ENDED' | 'CANCELLED';
  createdByUserId?: string;
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
  hasTranscript: boolean;
  hasSummary: boolean;
  hasRecording?: boolean;
  labels?: string[];
  markedItems?: unknown[];
  summaryTemplateId?: string | null;
}

export interface SummaryTemplate {
  id: string;
  workspaceId: string;
  name: string;
  autoTriggerPrompt: string | null;
  sections: SummaryTemplateSection[];
  version: number;
  systemPrompt: string;
  defaultOutlet: DefaultOutlet;
  createdBy: string;
  createdAt: string;
  visibility: 'PRIVATE' | 'WAITING_FOR_APPROVAL' | 'PUBLIC';
  canEdit: boolean;
  isSystem: boolean;
}

export interface SummaryTemplateSection {
  id: string;
  title: string;
  description: string;
  /**
   * Only meaningful on the reserved Decisions / Action Items sections. A Scribe admin can
   * switch one off; it stays on the template but is dropped from summary generation.
   */
  disabled?: boolean;
}

export type SummaryTemplateInput = Pick<
  SummaryTemplate,
  'name' | 'autoTriggerPrompt' | 'sections' | 'systemPrompt' | 'version' | 'defaultOutlet'
>;

export interface SummaryTemplateAiInput {
  name: string;
  meetingContext?: string | null;
  sections?: Array<Pick<SummaryTemplateSection, 'title' | 'description'>>;
}

export interface SummaryTemplateSelectionDraft {
  id: string | null;
  name: string;
  autoTriggerPrompt: string | null;
  sections: SummaryTemplateSection[];
  systemPrompt: string;
}

export interface SummaryTemplateSelectionTestInput {
  transcript: string;
  draft: SummaryTemplateSelectionDraft;
}

export interface SummaryTemplateSelectionTestResult {
  selectedDraft: boolean;
  selectedTemplateId: string | null;
  selectedTemplateName: string | null;
  fellBack: boolean;
  reason: string | null;
}

export interface SummaryTemplateOutputTestResult {
  summary: string;
  citationSegments: CitationSegment[];
}

export interface RecordingUpdate {
  title?: string;
  labels?: string[];
  markedItems?: Record<string, unknown>[];
  summaryTemplateId?: string | null;
}

export interface RecordingTicketLinkState {
  linkedTicketId: string | null;
  linkedTicketMessageId: string | null;
}

export type RecordingShareTarget =
  | { type: 'user'; id: string }
  | { type: 'user_group'; id: string }
  | { type: 'channel'; id: string };

export type SummaryTemplateShareTarget = RecordingShareTarget;

export interface SummaryTemplateShare {
  id: string;
  userId: string | null;
  userGroupId: string | null;
  channelId: string | null;
  entityUserAccess: string;
  user: { id: string; name: string | null; email: string | null } | null;
  userGroup: { id: string; name: string } | null;
  channel: { id: string; name: string } | null;
}

export interface SummaryTemplateSharingResult {
  action: 'grant' | 'revoke';
  shares: SummaryTemplateShare[];
}

export interface SummaryTemplatePublicationAdmin {
  id: string;
  name: string | null;
  email: string | null;
}

export interface SummaryTemplatePublicationContext {
  admins: SummaryTemplatePublicationAdmin[];
  isAdmin: boolean;
}

export type SummaryTemplatePublicationAction =
  | 'request'
  | 'publish'
  | 'withdraw'
  | 'approve'
  | 'deny'
  | 'unpublish';

export interface RecordingSharingResult {
  action: 'grant' | 'revoke' | 'link_ticket' | 'unlink_ticket' | 'set_visibility';
  linkedTicketId?: string | null;
  linkedTicketMessageId?: string | null;
  shares?: Array<{ id: string; target: RecordingShareTarget; access: string }>;
  visibility?: CallVisibility;
}
export type DetailedSummaryStatus = 'pending' | 'ready' | 'failed' | null;

/**
 * The regenerate endpoint returns 202 immediately; generation runs in the
 * background. Completion is observed through the Zero-replicated
 * `detailedSummaryStatus` on the recording ('pending' → 'ready' | 'failed'),
 * and the owner also receives a RECORDING_SUMMARY_READY notification.
 */
export interface RegenerateRecordingSummaryResult {
  status: 'pending';
}

/** A Google Doc created from this recording's summary, as stored on call metadata. */
export interface RecordingGoogleDocLink {
  documentId: string;
  title: string;
  url: string;
  /** ISO timestamp of when the doc was created. */
  createdAt: string;
  createdByUserId: string;
}

export interface ExportRecordingGoogleDocResult {
  documentId: string;
  documentUrl: string;
  document: RecordingGoogleDocLink;
}

export interface RecordingGoogleDocComposeContext {
  canExport: boolean;
  unavailableReason?: string;
  summary: string | null;
  /** Docs already exported from this recording, newest first. */
  documents?: RecordingGoogleDocLink[];
}

interface GoogleRecordingDocConnectionResponse {
  authUrl: string;
}

export interface BulkDeleteRecordingsResult {
  success: boolean;
  deleted: string[];
  failed: Array<{ callId: string; reason: string }>;
}

export interface CitationSegment {
  n: number;
  timestamp: string;
  speaker: string;
  speakerId?: string;
  snippet: string;
}

export interface RecordingParticipantShare {
  userId: string | null;
  userGroupId: string | null;
  channelId: string | null;
}

import { isTranscriptSealedError } from './sealedTranscriptError';

export { isTranscriptSealedError };

export class SealedTranscriptTranslationError extends Error {
  constructor() {
    super('Translation isn’t available for end-to-end encrypted transcripts.');
    this.name = 'SealedTranscriptTranslationError';
  }
}

export interface RecordingDetail extends Recording {
  /** Stringified JSON string[] — read it through getRecordingParticipantIds. */
  recordingParticipants?: string | null;
  shares?: readonly RecordingParticipantShare[] | null;
  transcript: string | null;
  identifiedTranscript: string | null;
  hasIdentifiedTranscript: boolean;
  /** The transcript is sealed: open it with recordingService.openSealedTranscript. */
  transcriptSealed?: boolean;
  aiSummary: string | null;
  aiSummaryFormat?: 'markdown' | 'html';
  conversationId: string | null;
  channelId: string | null;
  messageId: string | null;
  notesCanvasId: string | null;
  detailedSummaryCanvasId: string | null;
  detailedSummaryReady: boolean | null;
  detailedSummaryStatus: DetailedSummaryStatus;
  summaryModelUsed: 'fast' | 'thinking' | null;
  citationSegments: CitationSegment[];
  visibility?: CallVisibility;
  /** Google Docs exported from this recording, newest first. Absent on legacy responses. */
  googleDocs?: RecordingGoogleDocLink[];
  hasRecording?: boolean;
  /** Null until a recording has been uploaded. */
  recordingType?: RecordingType | null;
  /** Streamable attachment for the recording; null for recordings uploaded before streaming. */
  attachmentId?: string | null;
  linkedTicketId?: string | null;
  linkedTicketMessageId?: string | null;
}

/** A single in-call recording session (call_recordings row), as the list endpoint returns it. */
export interface CallRecordingSession {
  id: string;
  name: string | null;
  recordingType: RecordingType;
  status: RecordingStatus;
  /** ISO wall-clock. The call timeline measures its band from this. */
  startedAt: string;
  /**
   * ISO wall-clock, null while the session is unfinished. On an uploaded recording
   * this is when stitching finished, not when the user pressed stop — the band it
   * draws runs slightly long.
   */
  endedAt: string | null;
  durationMs: number | null;
}

export interface StartRecordingResponse {
  success: boolean;
  alreadyActive: boolean;
  recording: {
    id: string;
    name: string | null;
    recordingType: RecordingType;
    status: string;
    startedBy: string | null;
    startedAt: string;
  };
}

interface InitiateCallResponse {
  token: string;
  livekitUrl: string;
  externalId: string;
  callId?: string;
  channelId: string | null;
  notesCanvasId: string;
  conversationId?: string;
  encryption?: CallEncryptionCredentials;
}

interface RecordingsResponse {
  success: boolean;
  recordings: Recording[];
  nextCursor?: string | null;
  hasMore?: boolean;
}

interface RecordingDetailResponse {
  success: boolean;
  recording: RecordingDetail;
}

export const callScopedPath = (callId: string, isRecording: boolean): string =>
  isRecording ? `recordings/${callId}` : callId;

/** The call has no transcript text to copy. */
export class NoTranscriptError extends Error {
  constructor() {
    super('No transcript');
    this.name = 'NoTranscriptError';
  }
}

class RecordingService {
  /**
   * Start a headless recording session
   * Calls backend to initiate a HEADLESS call and returns LiveKit credentials.
   * When `conversationId` + `channelId` are provided (recording started from a
   * thread), the backend posts a single anchor message into that conversation
   * that live-updates as the recording progresses and ends.
   */
  async startRecording(params?: {
    sttModel?: 'google' | 'azure' | 'deepgram';
    conversationId?: string;
    channelId?: string;
  }): Promise<RecordingSession> {
    const response: AxiosResponse<InitiateCallResponse> = await apiInstance.post(
      '/calls/initiate',
      {
        isHeadless: true,
        callType: CallType.AUDIO,
        recordingType: RecordingType.AUDIO_SCREEN,
        sttModel: params?.sttModel || 'google',
        // Ferry the browser-local summary tier onto the recording so the
        // headless call-end auto-generation can honour a 'thinking' default;
        // the server can't read localStorage itself.
        summaryModelPreference: getSummaryModelPreference(),
        // This recorder joins with the call key, so the backend may make the recording
        // end-to-end encrypted (older clients without this stay unencrypted).
        supportsEncryption: true,
        ...(params?.conversationId && { conversationId: params.conversationId }),
        ...(params?.channelId && { channelId: params.channelId }),
      },
    );

    const data: InitiateCallResponse = response.data;

    return {
      callId: data.callId ?? data.externalId,
      id: data.externalId,
      externalId: data.externalId,
      token: data.token,
      serverUrl: data.livekitUrl,
      channelId: data.channelId,
      notesCanvasId: data.notesCanvasId,
      startTime: Date.now(),
      encryption: data.encryption ?? null,
    };
  }

  /**
   * Get all recordings for the current user
   */
  async getRecordings(params?: {
    limit?: number;
    cursor?: string | null;
  }): Promise<RecordingsResponse> {
    const queryParams = new URLSearchParams();
    if (params?.limit) queryParams.append('limit', params.limit.toString());
    if (params?.cursor) queryParams.append('cursor', params.cursor);

    const url = `/calls/recordings${queryParams.toString() ? `?${queryParams.toString()}` : ''}`;
    const response: AxiosResponse<RecordingsResponse> = await apiInstance.get(url);

    return response.data;
  }

  // `scope: 'metadata'` skips the transcript-body GCS reads server-side; fetch text lazily
  // via translateTranscript(callId, ORIGINAL_TRANSCRIPT_LANGUAGE) instead.
  async getRecordingDetail(
    callId: string,
    opts?: { scope?: 'metadata' },
  ): Promise<RecordingDetail> {
    const query = opts?.scope ? `?scope=${opts.scope}` : '';
    const response: AxiosResponse<RecordingDetailResponse> = await apiInstance.get(
      `/calls/recordings/${callId}${query}`,
    );

    const data: RecordingDetailResponse = response.data;
    return data.recording;
  }

  /** Lightweight poll target — only what's needed to detect post-call audio landing. */
  async getRecordingStatus(callId: string) {
    const response: AxiosResponse<{
      success: true;
      recording: {
        hasRecording: boolean;
        durationMs: number | null;
        recordingType: RecordingType | null;
        attachmentId: string | null;
      };
    }> = await apiInstance.get(`/calls/recordings/${callId}?scope=status`);
    return response.data.recording;
  }

  /**
   * Update recording title
   */
  async updateRecordingTitle(callId: string, title: string): Promise<void> {
    await this.updateRecording(callId, { title });
  }

  async updateRecording(callId: string, update: RecordingUpdate): Promise<void> {
    await apiInstance.post(`/calls/recordings/${callId}/update`, update);
  }

  async regenerateSummary(
    callId: string,
    summaryTemplateId: string,
    modelType?: 'fast' | 'thinking',
  ): Promise<RegenerateRecordingSummaryResult> {
    const response: AxiosResponse<{ success: true } & RegenerateRecordingSummaryResult> =
      await apiInstance.post(`/calls/recordings/${callId}/generate-summary`, {
        summaryTemplateId,
        ...(modelType ? { modelType } : {}),
      });
    return response.data;
  }

  /**
   * Translate a call's transcript into the requested language. A sealed (end-to-end encrypted)
   * transcript answers 409 TRANSCRIPT_SEALED: its original is opened here, in this browser
   * session; it has no translations, since the server cannot read it.
   */
  async translateTranscript(callId: string, language: string): Promise<TranscriptTranslation> {
    try {
      const response: AxiosResponse<{ success: true } & TranscriptTranslation> =
        await apiInstance.post(`/calls/${callId}/translate-transcript`, { language });
      return response.data;
    } catch (err) {
      if (!isTranscriptSealedError(err)) throw err;
      if (language !== ORIGINAL_TRANSCRIPT_LANGUAGE) throw new SealedTranscriptTranslationError();
      return { status: 'ready', text: await this.openSealedTranscript(callId) };
    }
  }

  /**
   * A call's sealed transcript as text (`[mm:ss] Speaker: text` lines), downloaded like any
   * encrypted file: the encryption service re-encrypts it for this session's transit key and only
   * this tab decrypts it (never the server). The agent's object is JSON; its `formatted` is the text.
   */
  async openSealedTranscript(callId: string): Promise<string> {
    // The transcript can be asked for before the transit key registration finishes.
    await waitFor(encryptionActor, s => s.matches('ready'), { timeout: 10_000 });
    const { keyring } = getEncryptionState();
    if (!keyring) throw new Error('Transit keys are not ready to open this transcript');
    const response: AxiosResponse<ArrayBuffer> = await apiInstance.get(
      `/calls/${callId}/sealed-transcript`,
      {
        responseType: 'arraybuffer',
        // Asked for whatever the file-encryption switches: a sealed transcript only comes encrypted.
        headers: { [FILE_ENCRYPTION_HEADER]: FILE_ENCRYPTION_HEADER_VALUE },
      },
    );
    const bytes = new Uint8Array(response.data);
    // The file interceptor decrypts the transit container; decrypt here if it left it.
    const plain = hasFileContainerMagic(bytes)
      ? await decryptDownloadedFile(bytes, keyring)
      : bytes;
    let formatted: unknown;
    try {
      formatted = (JSON.parse(new TextDecoder().decode(plain)) as { formatted?: unknown } | null)
        ?.formatted;
    } catch {
      // Never the content: it is the transcript.
      throw new Error('Sealed transcript could not be read');
    }
    const text = typeof formatted === 'string' ? formatted : '';
    // Counts only: the text never leaves this tab.
    // eslint-disable-next-line no-console -- the e2ee trace's browser hop (counts only, never text)
    console.info('[e2ee] transcript opened in this browser', { callId, chars: text.length });
    return text;
  }

  /**
   * The Google Meet chat Xyne Automatic captured for a call, in the order it was sent. Sealed
   * (transcript sealing on), it is downloaded like the sealed transcript: re-encrypted for this
   * session's transit key and decrypted only in this tab. Otherwise it comes as stored JSON.
   */
  async openMeetChat(callId: string): Promise<MeetChatMessage[]> {
    // A sealed chat needs this session's transit keys (registered after sign-in); a plain one
    // doesn't, so they are waited for only when the chat turns out to need them.
    const keysReady = (): Promise<unknown> =>
      waitFor(encryptionActor, s => s.matches('ready'), { timeout: 10_000 }).catch(() => undefined);
    const download = (): Promise<AxiosResponse<ArrayBuffer>> =>
      apiInstance.get(`/calls/${callId}/meet-chat`, {
        responseType: 'arraybuffer',
        headers: { [FILE_ENCRYPTION_HEADER]: FILE_ENCRYPTION_HEADER_VALUE },
      });
    let response: AxiosResponse<ArrayBuffer>;
    try {
      response = await download();
    } catch (error) {
      if ((error as { response?: { status?: number } }).response?.status !== 409) throw error;
      await keysReady();
      response = await download();
    }
    const bytes = new Uint8Array(response.data);
    let plain = bytes;
    // The file interceptor decrypts the transit container; decrypt here if it left it.
    if (hasFileContainerMagic(bytes)) {
      if (!getEncryptionState().keyring) await keysReady();
      const { keyring } = getEncryptionState();
      if (!keyring) throw new Error('Transit keys are not ready to open this chat');
      plain = await decryptDownloadedFile(bytes, keyring);
    }
    let messages: unknown;
    try {
      messages = (JSON.parse(new TextDecoder().decode(plain)) as { messages?: unknown } | null)
        ?.messages;
    } catch {
      // Never the content: it is the meeting's chat.
      throw new Error('Meet chat could not be read');
    }
    const parsed = Array.isArray(messages) ? messages.flatMap(parseMeetChatMessage) : [];
    // Counts only: the text never leaves this tab.
    // eslint-disable-next-line no-console -- the e2ee trace's browser hop (counts only, never text)
    console.info('[e2ee] meet chat opened in this browser', { callId, messages: parsed.length });
    return parsed;
  }

  /**
   * What "Copy transcript" puts on the clipboard: the stored transcript, as the transcript
   * panel shows it on "Original". Throws NoTranscriptError when there is no text.
   */
  async getCopyableTranscript(callId: string): Promise<string> {
    const { text } = await this.translateTranscript(callId, ORIGINAL_TRANSCRIPT_LANGUAGE);
    if (!text) throw new NoTranscriptError();
    return text;
  }

  /** Generate topical labels for a recording that has none yet. Returns the new tag ids. */
  async generateLabels(callId: string): Promise<string[]> {
    const response: AxiosResponse<{ success: true; labelIds: string[] }> = await apiInstance.post(
      `/calls/recordings/${callId}/generate-labels`,
    );
    return response.data.labelIds;
  }

  /** `title` names the new doc; omitted, the backend falls back to the recording title. */
  async exportGoogleDoc(
    callId: string,
    title?: string,
    isRecording = true,
  ): Promise<ExportRecordingGoogleDocResult> {
    const response = await apiInstance.post<{ success: true } & ExportRecordingGoogleDocResult>(
      `/calls/${callScopedPath(callId, isRecording)}/export-google-doc`,
      title ? { title } : {},
    );
    return response.data;
  }

  async getGoogleDocComposeContext(
    callId: string,
    isRecording = true,
  ): Promise<RecordingGoogleDocComposeContext> {
    const response = await apiInstance.get<{ success: true } & RecordingGoogleDocComposeContext>(
      `/calls/${callScopedPath(callId, isRecording)}/google-doc-compose-context`,
    );
    return response.data;
  }

  async connectGoogleDoc(
    returnPath: string,
    platform: 'electron' | 'web' = 'web',
  ): Promise<string> {
    const response = await apiInstance.post<GoogleRecordingDocConnectionResponse>(
      '/integrations/google/connect/recording-doc/init',
      { returnPath, platform },
    );
    return response.data.authUrl;
  }

  async grantRecordingAccess(
    callId: string,
    targets: RecordingShareTarget[],
    access?: GrantableEntityUserAccess,
    messageContent?: string,
  ): Promise<RecordingSharingResult> {
    const response: AxiosResponse<{ success: true } & RecordingSharingResult> =
      await apiInstance.post(`/calls/recordings/${callId}/sharing`, {
        action: 'grant',
        targets,
        ...(access ? { access } : {}),
        ...(messageContent?.trim() ? { messageContent: messageContent.trim() } : {}),
      });
    return response.data;
  }

  async manageRecordingParticipant(
    callId: string,
    action: 'add' | 'remove',
    userId: string,
  ): Promise<void> {
    await apiInstance.post(`/calls/recordings/${callId}/participants`, { action, userId });
  }

  async revokeRecordingAccess(
    callId: string,
    targets: RecordingShareTarget[],
  ): Promise<RecordingSharingResult> {
    const response: AxiosResponse<{ success: true } & RecordingSharingResult> =
      await apiInstance.post(`/calls/recordings/${callId}/sharing`, {
        action: 'revoke',
        targets,
      });
    return response.data;
  }

  async setRecordingVisibility(
    callId: string,
    visibility: CallVisibility,
  ): Promise<RecordingSharingResult> {
    const response: AxiosResponse<{ success: true } & RecordingSharingResult> =
      await apiInstance.post(`/calls/recordings/${callId}/sharing`, {
        action: 'set_visibility',
        visibility,
      });
    return response.data;
  }

  async linkRecordingToTicket(callId: string, ticketId: string): Promise<RecordingTicketLinkState> {
    const response: AxiosResponse<
      { success: true } & RecordingSharingResult & RecordingTicketLinkState
    > = await apiInstance.post(`/calls/recordings/${callId}/sharing`, {
      action: 'link_ticket',
      ticketId,
    });
    return {
      linkedTicketId: response.data.linkedTicketId,
      linkedTicketMessageId: response.data.linkedTicketMessageId,
    };
  }

  async unlinkRecordingFromTicket(callId: string): Promise<RecordingTicketLinkState> {
    const response: AxiosResponse<
      { success: true } & RecordingSharingResult & RecordingTicketLinkState
    > = await apiInstance.post(`/calls/recordings/${callId}/sharing`, {
      action: 'unlink_ticket',
    });
    return {
      linkedTicketId: response.data.linkedTicketId,
      linkedTicketMessageId: response.data.linkedTicketMessageId,
    };
  }

  async createSummaryTemplate(input: SummaryTemplateInput): Promise<SummaryTemplate> {
    const response: AxiosResponse<{ success: boolean; template: SummaryTemplate }> =
      await apiInstance.post('/calls/summary-templates', input);
    return response.data.template;
  }

  /** Scribe admins only. Creates every template, or none. */
  async bulkCreateSummaryTemplates(templates: SummaryTemplateInput[]): Promise<SummaryTemplate[]> {
    const response: AxiosResponse<{ success: boolean; templates: SummaryTemplate[] }> =
      await apiInstance.post('/calls/summary-templates/bulk', { templates });
    return response.data.templates;
  }

  async updateSummaryTemplate(
    templateId: string,
    update: Partial<SummaryTemplateInput>,
  ): Promise<SummaryTemplate> {
    const response: AxiosResponse<{ success: boolean; template: SummaryTemplate }> =
      await apiInstance.patch(`/calls/summary-templates/${templateId}`, update);
    return response.data.template;
  }

  async getSummaryTemplateShares(templateId: string): Promise<SummaryTemplateShare[]> {
    const response: AxiosResponse<{ success: boolean; shares: SummaryTemplateShare[] }> =
      await apiInstance.get(`/calls/summary-templates/${templateId}/shares`);
    return response.data.shares;
  }

  async grantSummaryTemplateAccess(
    templateId: string,
    targets: SummaryTemplateShareTarget[],
  ): Promise<SummaryTemplateSharingResult> {
    const response: AxiosResponse<{ success: true } & SummaryTemplateSharingResult> =
      await apiInstance.post(`/calls/summary-templates/${templateId}/sharing`, {
        action: 'grant',
        targets,
      });
    return response.data;
  }

  async revokeSummaryTemplateAccess(
    templateId: string,
    targets: SummaryTemplateShareTarget[],
  ): Promise<SummaryTemplateSharingResult> {
    const response: AxiosResponse<{ success: true } & SummaryTemplateSharingResult> =
      await apiInstance.post(`/calls/summary-templates/${templateId}/sharing`, {
        action: 'revoke',
        targets,
      });
    return response.data;
  }

  async getSummaryTemplatePublicationContext(): Promise<SummaryTemplatePublicationContext> {
    const response: AxiosResponse<{ success: true } & SummaryTemplatePublicationContext> =
      await apiInstance.get('/calls/summary-templates/publication/context');
    return response.data;
  }

  async manageSummaryTemplatePublication(
    templateId: string,
    action: SummaryTemplatePublicationAction,
  ): Promise<SummaryTemplate> {
    const response: AxiosResponse<{ success: true; template: SummaryTemplate }> =
      await apiInstance.post(`/calls/summary-templates/${templateId}/publication`, { action });
    return response.data.template;
  }

  async deleteSummaryTemplate(templateId: string): Promise<void> {
    await apiInstance.delete(`/calls/summary-templates/${templateId}`);
  }

  async draftSummaryTemplateContext(input: SummaryTemplateAiInput): Promise<string> {
    const response: AxiosResponse<{ success: boolean; context: string }> = await apiInstance.post(
      '/calls/summary-templates/ai/draft-context',
      input,
    );
    return response.data.context;
  }

  async suggestSummaryTemplateSections(
    input: SummaryTemplateAiInput,
  ): Promise<SummaryTemplateSection[]> {
    const response: AxiosResponse<{ success: boolean; sections: SummaryTemplateSection[] }> =
      await apiInstance.post('/calls/summary-templates/ai/suggest-sections', input);
    return response.data.sections;
  }

  async generateSummaryTemplateSystemPrompt(input: SummaryTemplateAiInput): Promise<string> {
    const response: AxiosResponse<{ success: boolean; systemPrompt: string }> =
      await apiInstance.post('/calls/summary-templates/ai/generate-system-prompt', input);
    return response.data.systemPrompt;
  }

  async testSummaryTemplateSelection(
    input: SummaryTemplateSelectionTestInput,
  ): Promise<SummaryTemplateSelectionTestResult> {
    const response: AxiosResponse<{ success: boolean } & SummaryTemplateSelectionTestResult> =
      await apiInstance.post('/calls/summary-templates/ai/test-selection', input);
    return response.data;
  }

  async testSummaryTemplateOutput(
    input: SummaryTemplateSelectionTestInput,
  ): Promise<SummaryTemplateOutputTestResult> {
    const response: AxiosResponse<{ success: boolean } & SummaryTemplateOutputTestResult> =
      await apiInstance.post('/calls/summary-templates/ai/test-output', input);
    return { summary: response.data.summary, citationSegments: response.data.citationSegments };
  }

  /**
   * Delete a recording
   */
  async deleteRecording(callId: string): Promise<void> {
    await apiInstance.post(`/calls/recordings/${callId}/delete`);
  }

  /**
   * Delete multiple recordings in a single request.
   */
  async bulkDeleteRecordings(callIds: string[]): Promise<BulkDeleteRecordingsResult> {
    const response: AxiosResponse<BulkDeleteRecordingsResult> = await apiInstance.post(
      '/calls/recordings/bulk-delete',
      { callIds },
    );
    return response.data;
  }

  /**
   * Start an in-call recording. Any participant may start; the backend enforces a
   * single ACTIVE recording per call, so a concurrent start returns the existing
   * recording with `alreadyActive: true` instead of starting a second egress.
   */
  async startCallRecording(
    callId: string,
    recordingType: RecordingType,
    name?: string,
  ): Promise<StartRecordingResponse> {
    const response: AxiosResponse<StartRecordingResponse> = await apiInstance.post(
      `/calls/${callId}/recording/start`,
      { recordingType, ...(name ? { name } : {}) },
    );
    return response.data;
  }

  /**
   * Stop the call's active recording. Only the participant who started it may stop
   * it. `recordingId` defaults server-side to the call's active recording; `name`
   * renames the recording at stop (the rename popup).
   */
  async stopCallRecording(
    callId: string,
    opts?: { recordingId?: string; name?: string },
  ): Promise<void> {
    await apiInstance.post(`/calls/${callId}/recording/stop`, {
      ...(opts?.recordingId ? { recordingId: opts.recordingId } : {}),
      ...(opts?.name ? { name: opts.name } : {}),
    });
  }

  /** A call's recording sessions, newest first, minus soft-deleted ones. */
  async listCallRecordings(callId: string, signal?: AbortSignal): Promise<CallRecordingSession[]> {
    const response: AxiosResponse<{ recordings?: CallRecordingSession[] }> = await apiInstance.get(
      `/calls/${callId}/recordings`,
      { ...(signal ? { signal } : {}) },
    );
    return response.data.recordings ?? [];
  }

  /** Rename a recording (starter-only). */
  async renameCallRecording(callId: string, recordingId: string, name: string): Promise<void> {
    await apiInstance.post(`/calls/${callId}/recordings/${recordingId}/update`, { name });
  }

  /** Soft-delete a recording (starter-only). */
  async deleteCallRecording(callId: string, recordingId: string): Promise<void> {
    await apiInstance.post(`/calls/${callId}/recordings/${recordingId}/delete`);
  }

  /** Download a specific recording's file blob. */
  async downloadCallRecordingBlob(
    callId: string,
    recordingId: string,
    signal?: AbortSignal,
  ): Promise<Blob> {
    const response: AxiosResponse<Blob> = await apiInstance.get(
      `/calls/${callId}/recordings/${recordingId}/download`,
      { responseType: 'blob', ...(signal ? { signal } : {}) },
    );
    return response.data;
  }

  /**
   * Download the call's latest recording blob via the legacy single-recording
   * endpoint (used by the recordings list / headless player).
   * Pass the signal to abort the fetch when the component unmounts mid-download.
   */
  async downloadRecordingBlob(callId: string, signal?: AbortSignal): Promise<Blob> {
    const response: AxiosResponse<Blob> = await apiInstance.get(
      `/calls/${callId}/download-recording`,
      { responseType: 'blob', ...(signal ? { signal } : {}) },
    );
    return response.data;
  }
}

export const recordingService = new RecordingService();

/** One Google Meet chat message, as the transcription agent stored it from Xyne Automatic. */
export interface MeetChatMessage {
  id: string;
  sender: string;
  text: string;
  /** When it was sent, epoch seconds. */
  timestamp: number;
}

function parseMeetChatMessage(value: unknown): MeetChatMessage[] {
  if (!value || typeof value !== 'object') return [];
  const { id, sender, text, timestamp } = value as Record<string, unknown>;
  if (typeof id !== 'string' || typeof text !== 'string' || typeof timestamp !== 'number')
    return [];
  return [
    { id, sender: typeof sender === 'string' && sender ? sender : 'Unknown', text, timestamp },
  ];
}
