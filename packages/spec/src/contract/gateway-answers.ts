import { z } from 'zod';
import { defineRequestContract } from '../core/define.js';
import { derive } from '../core/extractors.js';
import { unreadableString } from '../core/unreadable-string.js';

/**
 * What the backend may learn from an egress gateway answer. The gateway encrypts every string of
 * an answer for the backend's lane (GEK); the backend never opens it. It has the encryption
 * service turn the answer into facts (transformRequest on the egress lane, apps manifest rule
 * `POST <path>`), with the narrow answer extractors only (externalId, httpsUrl, ...), so no free
 * text comes back. Numbers and booleans in an answer are never encrypted and need no fact.
 *
 * One entry per gateway caller that reads its answer: `path` names the manifest rule, `contract`
 * lists the answer fields and the facts wanted from each.
 */
/** An AI answer's contract: the model's reply `content`, and the facts parsed from it. */
function aiAnswer<D extends Record<string, unknown>>(path: string, facts: D) {
  return {
    path,
    contract: defineRequestContract({ schema: z.object({ content: unreadableString() }), sourceToDerived: { content: facts } }),
  };
}

/** The Xyne keys of a calendar event's extended properties: the only ones read. */
const calendarXyneProperties = z
  .object({
    xyneManaged: unreadableString().optional(),
    xyneCallId: unreadableString().optional(),
    xyneRoomLink: unreadableString().optional(),
    xyneChannelId: unreadableString().optional(),
    xyneOrigin: unreadableString().optional(),
  })
  .optional();

/** A Google Calendar event as the sync reads it (googleCalendarEvents, googleCalendarEventFull). */
const calendarEventSchema = z.object({
  id: unreadableString().optional(),
  etag: unreadableString().optional(),
  summary: unreadableString().optional(),
  description: unreadableString().optional(),
  status: unreadableString().optional(),
  eventType: unreadableString().optional(),
  recurringEventId: unreadableString().optional(),
  htmlLink: unreadableString().optional(),
  hangoutLink: unreadableString().optional(),
  start: z.object({ dateTime: unreadableString().optional(), date: unreadableString().optional(), timeZone: unreadableString().optional() }).optional(),
  end: z.object({ dateTime: unreadableString().optional(), date: unreadableString().optional(), timeZone: unreadableString().optional() }).optional(),
  organizer: z.object({ email: unreadableString().optional(), self: z.boolean().optional() }).optional(),
  attendees: z.array(z.object({ email: unreadableString().optional(), responseStatus: unreadableString().optional(), self: z.boolean().optional() })).optional(),
  conferenceData: z.object({ entryPoints: z.array(z.object({ uri: unreadableString().optional(), entryPointType: unreadableString().optional() })).optional() }).optional(),
  extendedProperties: z.object({
    private: calendarXyneProperties,
    shared: calendarXyneProperties,
  }).optional(),
});

/** A People API person as the desk contacts list reads it: names and email addresses. */
const peoplePersonSchema = z.object({
  names: z.array(z.object({ displayName: unreadableString().optional() })).optional(),
  emailAddresses: z.array(z.object({ value: unreadableString().optional() })).optional(),
});

/** A Meet conference record (one sitting): its name, start and end. */
const meetRecordSchema = z.object({
  name: unreadableString().optional(),
  startTime: unreadableString().optional(),
  endTime: unreadableString().optional(),
});

export const GATEWAY_ANSWERS = {
  /** Google Calendar event insert / patch (`fields=id,htmlLink`). */
  googleCalendarEvent: {
    path: '/internal/gateway-answers/google-calendar-event',
    contract: defineRequestContract({
      schema: z.object({ id: unreadableString().optional(), htmlLink: unreadableString().optional() }),
      sourceToDerived: { id: { externalId: derive.externalId }, htmlLink: { httpsUrl: derive.httpsUrl } },
    }),
  },
  /** A desk app's ack of an outbound reply (`{ externalId }`): the app's id for the message. */
  appWebhookAck: {
    path: '/internal/gateway-answers/app-webhook-ack',
    contract: defineRequestContract({
      schema: z.object({ externalId: unreadableString().optional() }),
      sourceToDerived: { externalId: { externalId: derive.externalId } },
    }),
  },
  /** A Slack Web API answer (`{ ok, error, ts }`): `ok` is a boolean, read as it is; the error code and a posted message's `ts` are facts. */
  slackApiResult: {
    path: '/internal/gateway-answers/slack-api-result',
    contract: defineRequestContract({
      schema: z.object({ error: unreadableString().optional(), ts: unreadableString().optional() }),
      sourceToDerived: { error: { externalId: derive.externalId }, ts: { externalId: derive.externalId } },
    }),
  },
  /** Gmail `messages.send` (`{ id, threadId }`). */
  gmailSendResult: {
    path: '/internal/gateway-answers/gmail-send-result',
    contract: defineRequestContract({
      schema: z.object({ id: unreadableString().optional(), threadId: unreadableString().optional() }),
      sourceToDerived: { id: { externalId: derive.externalId }, threadId: { externalId: derive.externalId } },
    }),
  },
  // ── A desk mailbox's Gmail (deskGmailApi.ts), all factsOnly: ids, label ids, cursors and addresses.
  /** `GET users/me/history`: each added message's id, thread and labels, the new historyId, the next page. */
  gmailHistory: {
    path: '/internal/gateway-answers/gmail-history',
    contract: defineRequestContract({
      schema: z.object({
        history: z
          .array(
            z.object({
              messagesAdded: z
                .array(z.object({ message: z.object({ id: unreadableString().optional(), threadId: unreadableString().optional(), labelIds: z.array(unreadableString()).optional() }).optional() }))
                .optional(),
            }),
          )
          .optional(),
        historyId: unreadableString().optional(),
        nextPageToken: unreadableString().optional(),
      }),
      sourceToDerived: {
        'history[].messagesAdded[].message.id': { externalId: derive.externalId },
        'history[].messagesAdded[].message.threadId': { externalId: derive.externalId },
        'history[].messagesAdded[].message.labelIds[]': { externalId: derive.externalId },
        historyId: { externalId: derive.externalId },
        nextPageToken: { pageToken: derive.pageToken },
      },
    }),
  },
  /** `GET users/me/messages`: each message's id and thread, the next page. */
  gmailMessageList: {
    path: '/internal/gateway-answers/gmail-message-list',
    contract: defineRequestContract({
      schema: z.object({
        messages: z.array(z.object({ id: unreadableString().optional(), threadId: unreadableString().optional() })).optional(),
        nextPageToken: unreadableString().optional(),
      }),
      sourceToDerived: {
        'messages[].id': { externalId: derive.externalId },
        'messages[].threadId': { externalId: derive.externalId },
        nextPageToken: { pageToken: derive.pageToken },
      },
    }),
  },
  /** `GET users/me/profile`: the mailbox's address and current historyId. */
  gmailProfile: {
    path: '/internal/gateway-answers/gmail-profile',
    contract: defineRequestContract({
      schema: z.object({ emailAddress: unreadableString().optional(), historyId: unreadableString().optional() }),
      sourceToDerived: { emailAddress: { emailAddress: derive.emailAddress }, historyId: { externalId: derive.externalId } },
    }),
  },
  /** `POST users/me/watch`: the historyId it starts from and its expiry (ms since 1970, as text). */
  gmailWatch: {
    path: '/internal/gateway-answers/gmail-watch',
    contract: defineRequestContract({
      schema: z.object({ historyId: unreadableString().optional(), expiration: unreadableString().optional() }),
      sourceToDerived: { historyId: { externalId: derive.externalId }, expiration: { externalId: derive.externalId } },
    }),
  },
  /** `GET users/me/messages/{id}?format=metadata`: the Message-Id and References headers a reply threads on. */
  gmailThreadingHeaders: {
    path: '/internal/gateway-answers/gmail-threading-headers',
    contract: defineRequestContract({
      schema: z.object({ payload: z.object({ headers: z.array(z.object({ name: unreadableString().optional(), value: unreadableString().optional() })).optional() }).optional() }),
      sourceToDerived: {
        'payload.headers[].name': { externalId: derive.externalId },
        'payload.headers[].value': { messageRef: derive.messageRef, messageRefs: derive.messageRefs },
      },
    }),
  },
  /**
   * `GET users/me/messages/{id}` (format full), answered whole as one sealed text (`replyAsText`, wrapped as
   * `{ text }`): the message kept sealed for compose (`gmailMessageText`: subject, body, sender name,
   * attachment names and inline bytes), and its facts (fact `gmailMessage`: ids, labels, dates, addresses,
   * threading headers, subject hash and priority, Meet links, attachment shapes) for the desk pipeline.
   */
  gmailMessage: {
    path: '/internal/gateway-answers/gmail-message',
    contract: defineRequestContract({
      schema: z.object({ text: unreadableString() }),
      sourceToDerived: { text: { gmailMessage: derive.gmailMessage } },
    }),
  },
  /**
   * A page of an app's history export (App Desk), laid out by the backend from the app's still
   * sealed answer by the install's field mapping. Subject, body, file names and form values stay
   * sealed; the rest comes back only as shaped facts.
   */
  appDeskExportPage: {
    path: '/internal/gateway-answers/app-desk-export-page',
    contract: defineRequestContract({
      schema: z.object({
        nextCursor: unreadableString().optional(),
        messages: z.array(
          z.object({
            externalId: unreadableString().optional(),
            externalThreadId: unreadableString().optional(),
            sentAt: unreadableString().optional(),
            subject: unreadableString().optional(),
            body: unreadableString().optional(),
            senderEmail: unreadableString().optional(),
            senderName: unreadableString().optional(),
            recipients: z.array(unreadableString()).optional(),
            attachments: z.array(z.object({ fileName: unreadableString().optional(), fileUrl: unreadableString().optional(), mimeType: unreadableString().optional() })).optional(),
            fields: z.array(z.object({ value: unreadableString().optional() })).optional(),
          }),
        ),
      }),
      sourceToDerived: {
        nextCursor: { token: derive.token },
        'messages[].externalId': { token: derive.token },
        'messages[].externalThreadId': { token: derive.token },
        'messages[].sentAt': { timestampMs: derive.timestampMs },
        'messages[].subject': { textIsEmpty: derive.textIsEmpty, subjectPriority: derive.subjectPriority },
        'messages[].body': { textIsEmpty: derive.textIsEmpty },
        'messages[].senderEmail': { emailAddress: derive.emailAddress },
        'messages[].senderName': { shortText: derive.shortText },
        'messages[].recipients[]': { token: derive.token },
        'messages[].attachments[].fileName': { fileExtension: derive.fileExtension },
        'messages[].attachments[].fileUrl': { token: derive.token },
        'messages[].attachments[].mimeType': { token: derive.token },
        'messages[].fields[].value': { shortText: derive.shortText, textHash: derive.textHash },
      },
    }),
  },
  /** A Google API error answer: its status and reasons (rateLimitExceeded, …), for retries; the message is dropped. */
  googleApiError: {
    path: '/internal/gateway-answers/google-api-error',
    contract: defineRequestContract({
      schema: z.object({ error: z.object({ status: unreadableString().optional(), errors: z.array(z.object({ reason: unreadableString().optional() })).optional() }).optional() }),
      sourceToDerived: { 'error.status': { externalId: derive.externalId }, 'error.errors[].reason': { externalId: derive.externalId } },
    }),
  },
  /** Microsoft Graph `createReply` (a reply draft): its ids, as the desk stores them for threading. */
  outlookDraft: {
    path: '/internal/gateway-answers/outlook-draft',
    contract: defineRequestContract({
      schema: z.object({
        id: unreadableString().optional(),
        internetMessageId: unreadableString().optional(),
        conversationId: unreadableString().optional(),
      }),
      sourceToDerived: {
        id: { messageRef: derive.messageRef },
        internetMessageId: { messageRef: derive.messageRef },
        conversationId: { messageRef: derive.messageRef },
      },
    }),
  },
  /** Microsoft Graph `createUploadSession` (`{ uploadUrl }`): the pre-authenticated link the chunks go to. */
  outlookUploadSession: {
    path: '/internal/gateway-answers/outlook-upload-session',
    contract: defineRequestContract({
      schema: z.object({ uploadUrl: unreadableString().optional() }),
      sourceToDerived: { uploadUrl: { httpsUrl: derive.httpsUrl } },
    }),
  },
  /**
   * FCM `messages:send` refused (`{ error: { status, details: [{ errorCode }] } }`): the error codes,
   * which tell a dead device token (UNREGISTERED, NOT_FOUND) from the rest. The message is not read.
   */
  fcmSendError: {
    path: '/internal/gateway-answers/fcm-send-error',
    contract: defineRequestContract({
      schema: z.object({
        error: z
          .object({
            status: unreadableString().optional(),
            details: z.array(z.object({ errorCode: unreadableString().optional() })).optional(),
          })
          .optional(),
      }),
      sourceToDerived: {
        'error.status': { externalId: derive.externalId },
        'error.details[].errorCode': { externalId: derive.externalId },
      },
    }),
  },
  // ── GitHub REST (SDLC, PR validation, release): names and ids as facts; numbers and booleans are read as they are ──
  /** `GET /user`: the login (the commit author name and noreply email use it, with the numeric `id`). */
  githubUser: {
    path: '/internal/gateway-answers/github-user',
    contract: defineRequestContract({
      schema: z.object({ login: unreadableString().optional() }),
      sourceToDerived: { login: { resourceName: derive.resourceName } },
    }),
  },
  /** `GET /user/repos` (a list, sent as `{ repos }`): each repository's name and owner. */
  githubRepos: {
    path: '/internal/gateway-answers/github-repos',
    contract: defineRequestContract({
      schema: z.object({
        repos: z.array(z.object({ name: unreadableString().optional(), owner: z.object({ login: unreadableString().optional() }).optional() })),
      }),
      sourceToDerived: {
        'repos[].name': { resourceName: derive.resourceName },
        'repos[].owner.login': { resourceName: derive.resourceName },
      },
    }),
  },
  /** `GET /repos/{owner}/{repo}`: its names, default branch and visibility. */
  githubRepo: {
    path: '/internal/gateway-answers/github-repo',
    contract: defineRequestContract({
      schema: z.object({
        name: unreadableString().optional(),
        full_name: unreadableString().optional(),
        default_branch: unreadableString().optional(),
        visibility: unreadableString().optional(),
        owner: z.object({ login: unreadableString().optional() }).optional(),
      }),
      sourceToDerived: {
        name: { resourceName: derive.resourceName },
        full_name: { resourceName: derive.resourceName },
        default_branch: { resourceName: derive.resourceName },
        visibility: { externalId: derive.externalId },
        'owner.login': { resourceName: derive.resourceName },
      },
    }),
  },
  /** A pull request (`POST` / `GET /repos/{owner}/{repo}/pulls[/{n}]`): its link, state and branches. */
  githubPullRequest: {
    path: '/internal/gateway-answers/github-pull-request',
    contract: defineRequestContract({
      schema: z.object({
        html_url: unreadableString().optional(),
        state: unreadableString().optional(),
        merged_at: unreadableString().nullable().optional(),
        head: z.object({ ref: unreadableString().optional() }).optional(),
        base: z.object({ ref: unreadableString().optional() }).optional(),
      }),
      sourceToDerived: {
        html_url: { httpsUrl: derive.httpsUrl },
        state: { externalId: derive.externalId },
        merged_at: { externalId: derive.externalId },
        'head.ref': { resourceName: derive.resourceName },
        'base.ref': { resourceName: derive.resourceName },
      },
    }),
  },
  /** `GET /repos/{owner}/{repo}/git/ref/heads/{branch}`: the branch head's SHA. */
  githubBranchRef: {
    path: '/internal/gateway-answers/github-branch-ref',
    contract: defineRequestContract({
      schema: z.object({ object: z.object({ sha: unreadableString().optional() }).optional() }),
      sourceToDerived: { 'object.sha': { externalId: derive.externalId } },
    }),
  },
  /** `GET /repos/{owner}/{repo}/commits/{sha}/statuses` (a list, sent as `{ statuses }`): each context's hash. */
  githubCommitStatuses: {
    path: '/internal/gateway-answers/github-commit-statuses',
    contract: defineRequestContract({
      schema: z.object({ statuses: z.array(z.object({ context: unreadableString().optional() })) }),
      sourceToDerived: { 'statuses[].context': { textHash: derive.textHash } },
    }),
  },
  // ── Bitbucket Server REST (SDLC, PR analytics, release repo test): names and ids as facts; numbers and booleans as they are ──
  /** `GET /rest/api/1.0/users?filter=`: each user's login and email. */
  bitbucketUsers: {
    path: '/internal/gateway-answers/bitbucket-users',
    contract: defineRequestContract({
      schema: z.object({ values: z.array(z.object({ name: unreadableString().optional(), emailAddress: unreadableString().optional() })).optional() }),
      sourceToDerived: {
        'values[].name': { resourceName: derive.resourceName },
        'values[].emailAddress': { emailAddress: derive.emailAddress },
      },
    }),
  },
  /** A page of repositories (`GET /rest/api/1.0/repos`): each one's slug and project key. */
  bitbucketRepos: {
    path: '/internal/gateway-answers/bitbucket-repos',
    contract: defineRequestContract({
      schema: z.object({ values: z.array(z.object({ slug: unreadableString().optional(), project: z.object({ key: unreadableString().optional() }).optional() })).optional() }),
      sourceToDerived: {
        'values[].slug': { resourceName: derive.resourceName },
        'values[].project.key': { resourceName: derive.resourceName },
      },
    }),
  },
  /** `POST /rest/search/latest/search`: the repositories found, each one's slug and project key. */
  bitbucketRepoSearch: {
    path: '/internal/gateway-answers/bitbucket-repo-search',
    contract: defineRequestContract({
      schema: z.object({ repositories: z.object({ values: z.array(z.object({ slug: unreadableString().optional(), project: z.object({ key: unreadableString().optional() }).optional() })).optional() }).optional() }),
      sourceToDerived: {
        'repositories.values[].slug': { resourceName: derive.resourceName },
        'repositories.values[].project.key': { resourceName: derive.resourceName },
      },
    }),
  },
  /** `GET /rest/api/1.0/projects/{key}/repos/{slug}`: its slug and project key. */
  bitbucketRepo: {
    path: '/internal/gateway-answers/bitbucket-repo',
    contract: defineRequestContract({
      schema: z.object({ slug: unreadableString().optional(), project: z.object({ key: unreadableString().optional() }).optional() }),
      sourceToDerived: {
        slug: { resourceName: derive.resourceName },
        'project.key': { resourceName: derive.resourceName },
      },
    }),
  },
  /** `GET …/branches/default`: the default branch's name. */
  bitbucketDefaultBranch: {
    path: '/internal/gateway-answers/bitbucket-default-branch',
    contract: defineRequestContract({
      schema: z.object({ displayId: unreadableString().optional() }),
      sourceToDerived: { displayId: { resourceName: derive.resourceName } },
    }),
  },
  /** `GET …/branches?filterText=`: each branch's name and head commit. */
  bitbucketBranches: {
    path: '/internal/gateway-answers/bitbucket-branches',
    contract: defineRequestContract({
      schema: z.object({ values: z.array(z.object({ displayId: unreadableString().optional(), latestCommit: unreadableString().optional() })).optional() }),
      sourceToDerived: {
        'values[].displayId': { resourceName: derive.resourceName },
        'values[].latestCommit': { externalId: derive.externalId },
      },
    }),
  },
  /** One pull request (`POST` / `GET …/pull-requests[/{id}]`): its state, branches and link. */
  bitbucketPullRequest: {
    path: '/internal/gateway-answers/bitbucket-pull-request',
    contract: defineRequestContract({
      schema: z.object({
  state: unreadableString().optional(),
  fromRef: z.object({ displayId: unreadableString().optional() }).optional(),
  toRef: z.object({ displayId: unreadableString().optional() }).optional(),
  links: z.object({ self: z.array(z.object({ href: unreadableString().optional() })).optional() }).optional(),
}),
      sourceToDerived: {
        state: { externalId: derive.externalId },
        'fromRef.displayId': { resourceName: derive.resourceName },
        'toRef.displayId': { resourceName: derive.resourceName },
        'links.self[].href': { httpsUrl: derive.httpsUrl },
      },
    }),
  },
  /** A page of pull requests (`GET …/pull-requests?state=ALL`): each one's state, branches and link. */
  bitbucketPullRequests: {
    path: '/internal/gateway-answers/bitbucket-pull-requests',
    contract: defineRequestContract({
      schema: z.object({ values: z.array(z.object({
  state: unreadableString().optional(),
  fromRef: z.object({ displayId: unreadableString().optional() }).optional(),
  toRef: z.object({ displayId: unreadableString().optional() }).optional(),
  links: z.object({ self: z.array(z.object({ href: unreadableString().optional() })).optional() }).optional(),
})).optional() }),
      sourceToDerived: {
        'values[].state': { externalId: derive.externalId },
        'values[].fromRef.displayId': { resourceName: derive.resourceName },
        'values[].toRef.displayId': { resourceName: derive.resourceName },
        'values[].links.self[].href': { httpsUrl: derive.httpsUrl },
      },
    }),
  },
  /** `GET /rest/api/1.0/application-properties`: the server version. */
  bitbucketVersion: {
    path: '/internal/gateway-answers/bitbucket-version',
    contract: defineRequestContract({
      schema: z.object({ version: unreadableString().optional() }),
      sourceToDerived: { version: { externalId: derive.externalId } },
    }),
  },
  // ── Google Meet REST API (Meet's own transcript): resource names, states and times as facts;
  //    speaker names and entry texts sealed (composed into the call's sealed transcript) ──
  /** `GET spaces/{code}` / `PATCH {space}`: the space, its sitting in progress and its auto-transcription setting. */
  meetSpace: {
    path: '/internal/gateway-answers/meet-space',
    contract: defineRequestContract({
      schema: z.object({
        name: unreadableString().optional(),
        activeConference: z.object({ conferenceRecord: unreadableString().optional() }).optional(),
        config: z
          .object({
            artifactConfig: z
              .object({ transcriptionConfig: z.object({ autoTranscriptionGeneration: unreadableString().optional() }).optional() })
              .optional(),
          })
          .optional(),
      }),
      sourceToDerived: {
        name: { resourceName: derive.resourceName },
        'activeConference.conferenceRecord': { resourceName: derive.resourceName },
        'config.artifactConfig.transcriptionConfig.autoTranscriptionGeneration': { externalId: derive.externalId },
      },
    }),
  },
  /** `GET conferenceRecords?filter=`: the sittings, each one's name and start and end. */
  meetConferenceRecords: {
    path: '/internal/gateway-answers/meet-conference-records',
    contract: defineRequestContract({
      schema: z.object({ conferenceRecords: z.array(meetRecordSchema).optional(), nextPageToken: unreadableString().optional() }),
      sourceToDerived: {
        'conferenceRecords[].name': { resourceName: derive.resourceName },
        'conferenceRecords[].startTime': { isoDateTime: derive.isoDateTime },
        'conferenceRecords[].endTime': { isoDateTime: derive.isoDateTime },
        nextPageToken: { pageToken: derive.pageToken },
      },
    }),
  },
  /** `GET conferenceRecords/{id}`: one sitting. */
  meetConferenceRecord: {
    path: '/internal/gateway-answers/meet-conference-record',
    contract: defineRequestContract({
      schema: meetRecordSchema,
      sourceToDerived: {
        name: { resourceName: derive.resourceName },
        startTime: { isoDateTime: derive.isoDateTime },
        endTime: { isoDateTime: derive.isoDateTime },
      },
    }),
  },
  /** `GET {record}/transcripts`: each transcript's name and state. */
  meetTranscripts: {
    path: '/internal/gateway-answers/meet-transcripts',
    contract: defineRequestContract({
      schema: z.object({
        transcripts: z.array(z.object({ name: unreadableString().optional(), state: unreadableString().optional() })).optional(),
        nextPageToken: unreadableString().optional(),
      }),
      sourceToDerived: {
        'transcripts[].name': { resourceName: derive.resourceName },
        'transcripts[].state': { externalId: derive.externalId },
        nextPageToken: { pageToken: derive.pageToken },
      },
    }),
  },
  /** `GET {record}/participants`: each participant's name, display names sealed. */
  meetParticipants: {
    path: '/internal/gateway-answers/meet-participants',
    contract: defineRequestContract({
      schema: z.object({
        participants: z
          .array(
            z.object({
              name: unreadableString().optional(),
              signedinUser: z.object({ displayName: unreadableString().optional() }).optional(),
              anonymousUser: z.object({ displayName: unreadableString().optional() }).optional(),
              phoneUser: z.object({ displayName: unreadableString().optional() }).optional(),
            }),
          )
          .optional(),
        nextPageToken: unreadableString().optional(),
      }),
      sourceToDerived: {
        'participants[].name': { resourceName: derive.resourceName },
        'participants[].signedinUser.displayName': { textIsEmpty: derive.textIsEmpty },
        'participants[].anonymousUser.displayName': { textIsEmpty: derive.textIsEmpty },
        'participants[].phoneUser.displayName': { textIsEmpty: derive.textIsEmpty },
        nextPageToken: { pageToken: derive.pageToken },
      },
    }),
  },
  /** `GET {transcript}/entries`: each entry's speaker, start and text (sealed). */
  meetTranscriptEntries: {
    path: '/internal/gateway-answers/meet-transcript-entries',
    contract: defineRequestContract({
      schema: z.object({
        transcriptEntries: z
          .array(z.object({ participant: unreadableString().optional(), text: unreadableString().optional(), startTime: unreadableString().optional() }))
          .optional(),
        nextPageToken: unreadableString().optional(),
      }),
      sourceToDerived: {
        'transcriptEntries[].participant': { resourceName: derive.resourceName },
        'transcriptEntries[].text': { textIsEmpty: derive.textIsEmpty },
        'transcriptEntries[].startTime': { isoDateTime: derive.isoDateTime },
        nextPageToken: { pageToken: derive.pageToken },
      },
    }),
  },
  /** A web page fetched for its link preview: the HTML, one sealed value (composed by linkPreview). */
  linkPreviewPage: {
    path: '/internal/gateway-answers/link-preview-page',
    contract: defineRequestContract({
      schema: z.object({ html: unreadableString().optional() }),
      sourceToDerived: { html: { textIsEmpty: derive.textIsEmpty } },
    }),
  },
  // ── Google People API (desk contacts list): emails as facts, names passed through sealed ──
  /** `GET people/me/connections`: each contact's names (sealed, for the picker) and emails. */
  googlePeopleConnections: {
    path: '/internal/gateway-answers/google-people-connections',
    contract: defineRequestContract({
      schema: z.object({ connections: z.array(peoplePersonSchema).optional(), nextPageToken: unreadableString().optional() }),
      sourceToDerived: {
        'connections[].names[].displayName': { textIsEmpty: derive.textIsEmpty },
        'connections[].emailAddresses[].value': { emailAddress: derive.emailAddress },
        nextPageToken: { pageToken: derive.pageToken },
      },
    }),
  },
  /** `GET otherContacts`: as googlePeopleConnections, for the "other contacts" Gmail keeps. */
  googleOtherContacts: {
    path: '/internal/gateway-answers/google-other-contacts',
    contract: defineRequestContract({
      schema: z.object({ otherContacts: z.array(peoplePersonSchema).optional(), nextPageToken: unreadableString().optional() }),
      sourceToDerived: {
        'otherContacts[].names[].displayName': { textIsEmpty: derive.textIsEmpty },
        'otherContacts[].emailAddresses[].value': { emailAddress: derive.emailAddress },
        nextPageToken: { pageToken: derive.pageToken },
      },
    }),
  },
  // ── Google Calendar sync (read): the title and description stored sealed, the rest as facts ──
  /** A page of events (`GET …/calendars/primary/events`): each event, and the next page and sync tokens. */
  googleCalendarEvents: {
    path: '/internal/gateway-answers/google-calendar-events',
    contract: defineRequestContract({
      schema: z.object({
        items: z.array(calendarEventSchema).optional(),
        nextPageToken: unreadableString().optional(),
        nextSyncToken: unreadableString().optional(),
      }),
      sourceToDerived: {
        'items[].id': { externalId: derive.externalId },
        'items[].etag': { httpEtag: derive.httpEtag },
        'items[].summary': { textDigest: derive.textDigest },
        'items[].description': { textIsEmpty: derive.textIsEmpty, allUrls: derive.allUrls, hrefUrls: derive.hrefUrls },
        'items[].status': { externalId: derive.externalId },
        'items[].eventType': { externalId: derive.externalId },
        'items[].recurringEventId': { externalId: derive.externalId },
        'items[].htmlLink': { httpsUrl: derive.httpsUrl },
        'items[].hangoutLink': { httpsUrl: derive.httpsUrl },
        'items[].start.dateTime': { isoDateTime: derive.isoDateTime },
        'items[].start.date': { isoDateTime: derive.isoDateTime },
        'items[].start.timeZone': { resourceName: derive.resourceName },
        'items[].end.dateTime': { isoDateTime: derive.isoDateTime },
        'items[].end.date': { isoDateTime: derive.isoDateTime },
        'items[].end.timeZone': { resourceName: derive.resourceName },
        'items[].organizer.email': { emailAddress: derive.emailAddress },
        'items[].attendees[].email': { emailAddress: derive.emailAddress },
        'items[].attendees[].responseStatus': { externalId: derive.externalId },
        'items[].conferenceData.entryPoints[].uri': { httpsUrl: derive.httpsUrl },
        'items[].conferenceData.entryPoints[].entryPointType': { externalId: derive.externalId },
        'items[].extendedProperties.private.xyneManaged': { externalId: derive.externalId },
        'items[].extendedProperties.private.xyneCallId': { externalId: derive.externalId },
        'items[].extendedProperties.private.xyneRoomLink': { httpsUrl: derive.httpsUrl },
        'items[].extendedProperties.private.xyneChannelId': { externalId: derive.externalId },
        'items[].extendedProperties.private.xyneOrigin': { externalId: derive.externalId },
        'items[].extendedProperties.shared.xyneManaged': { externalId: derive.externalId },
        'items[].extendedProperties.shared.xyneCallId': { externalId: derive.externalId },
        'items[].extendedProperties.shared.xyneRoomLink': { httpsUrl: derive.httpsUrl },
        'items[].extendedProperties.shared.xyneChannelId': { externalId: derive.externalId },
        'items[].extendedProperties.shared.xyneOrigin': { externalId: derive.externalId },
        nextPageToken: { pageToken: derive.pageToken },
        nextSyncToken: { pageToken: derive.pageToken },
      },
    }),
  },
  /** One event, whole (`GET` / `PATCH …/events/{id}`), as googleCalendarEvents reads each. */
  googleCalendarEventFull: {
    path: '/internal/gateway-answers/google-calendar-event-full',
    contract: defineRequestContract({
      schema: calendarEventSchema,
      sourceToDerived: {
        'id': { externalId: derive.externalId },
        'etag': { httpEtag: derive.httpEtag },
        'summary': { textDigest: derive.textDigest },
        'description': { textIsEmpty: derive.textIsEmpty, allUrls: derive.allUrls, hrefUrls: derive.hrefUrls },
        'status': { externalId: derive.externalId },
        'eventType': { externalId: derive.externalId },
        'recurringEventId': { externalId: derive.externalId },
        'htmlLink': { httpsUrl: derive.httpsUrl },
        'hangoutLink': { httpsUrl: derive.httpsUrl },
        'start.dateTime': { isoDateTime: derive.isoDateTime },
        'start.date': { isoDateTime: derive.isoDateTime },
        'start.timeZone': { resourceName: derive.resourceName },
        'end.dateTime': { isoDateTime: derive.isoDateTime },
        'end.date': { isoDateTime: derive.isoDateTime },
        'end.timeZone': { resourceName: derive.resourceName },
        'organizer.email': { emailAddress: derive.emailAddress },
        'attendees[].email': { emailAddress: derive.emailAddress },
        'attendees[].responseStatus': { externalId: derive.externalId },
        'conferenceData.entryPoints[].uri': { httpsUrl: derive.httpsUrl },
        'conferenceData.entryPoints[].entryPointType': { externalId: derive.externalId },
        'extendedProperties.private.xyneManaged': { externalId: derive.externalId },
        'extendedProperties.private.xyneCallId': { externalId: derive.externalId },
        'extendedProperties.private.xyneRoomLink': { httpsUrl: derive.httpsUrl },
        'extendedProperties.private.xyneChannelId': { externalId: derive.externalId },
        'extendedProperties.private.xyneOrigin': { externalId: derive.externalId },
        'extendedProperties.shared.xyneManaged': { externalId: derive.externalId },
        'extendedProperties.shared.xyneCallId': { externalId: derive.externalId },
        'extendedProperties.shared.xyneRoomLink': { httpsUrl: derive.httpsUrl },
        'extendedProperties.shared.xyneChannelId': { externalId: derive.externalId },
        'extendedProperties.shared.xyneOrigin': { externalId: derive.externalId },
      },
    }),
  },
  // ── Google's OAuth token endpoint: tokens stored sealed, the ID token read only as checked facts ──
  /**
   * `POST https://oauth2.googleapis.com/token` (an authorization code, or a refresh): the access, refresh and ID
   * tokens come back as the workspace stores them (ExternalSource's sealed columns), never as text; the ID token's
   * identity is a fact only when its signature, issuer, audience and expiry check out (verifiedIdToken, with Google's
   * keys as extractorParams). `expires_in` is a number, plain.
   */
  googleOAuthToken: {
    path: '/internal/gateway-answers/google-oauth-token',
    contract: defineRequestContract({
      schema: z.object({
        access_token: unreadableString().optional(),
        refresh_token: unreadableString().optional(),
        id_token: unreadableString().optional(),
        expires_in: z.number().optional(),
      }),
      sourceToDerived: {
        id_token: { verifiedIdToken: derive.verifiedIdToken },
      },
    }),
  },
  /**
   * `POST https://oauth2.googleapis.com/token` for a sign-in: only the ID token's checked identity, as facts
   * (verifiedIdToken). The manifest rule is `factsOnly`: every token in the answer is dropped after its facts, so
   * nothing of it comes back, and no workspace key is needed (a sign-in has no workspace yet).
   */
  googleSignInToken: {
    path: '/internal/gateway-answers/google-sign-in-token',
    contract: defineRequestContract({
      // `error`: an error answer's code (`invalid_grant` when the user revoked access, …), its description dropped;
      // read for any token-endpoint error, so a revoked mailbox or calendar is marked disconnected.
      schema: z.object({ id_token: unreadableString().optional(), error: unreadableString().optional() }),
      sourceToDerived: { id_token: { verifiedIdToken: derive.verifiedIdToken }, error: { externalId: derive.externalId } },
    }),
  },
  /**
   * Google's ID token signing keys (JWKS, `GET …/oauth2/v3/certs`), public: each key's id, algorithm, type, modulus and
   * exponent as facts (id- and base64url-shaped), for the `verifiedIdToken` fact's `extractorParams`.
   */
  googleSigningKeys: {
    path: '/internal/gateway-answers/google-signing-keys',
    contract: defineRequestContract({
      schema: z.object({
        keys: z
          .array(
            z.object({
              kid: unreadableString().optional(),
              alg: unreadableString().optional(),
              kty: unreadableString().optional(),
              n: unreadableString().optional(),
              e: unreadableString().optional(),
            }),
          )
          .optional(),
      }),
      sourceToDerived: {
        'keys[].kid': { externalId: derive.externalId },
        'keys[].alg': { externalId: derive.externalId },
        'keys[].kty': { externalId: derive.externalId },
        'keys[].n': { pageToken: derive.pageToken },
        'keys[].e': { pageToken: derive.pageToken },
      },
    }),
  },
  /** A watch channel (`POST …/events/watch`): its id, resource id and expiry (ms since 1970, as text). */
  googleCalendarChannel: {
    path: '/internal/gateway-answers/google-calendar-channel',
    contract: defineRequestContract({
      schema: z.object({ id: unreadableString().optional(), resourceId: unreadableString().optional(), expiration: unreadableString().optional() }),
      sourceToDerived: {
        id: { externalId: derive.externalId },
        resourceId: { externalId: derive.externalId },
        expiration: { externalId: derive.externalId },
      },
    }),
  },
  /** An external bot's streamed (SSE) reply, as one text: stored sealed, its message built by compose (botStreamText). */
  botStreamReply: {
    path: '/internal/gateway-answers/bot-stream-reply',
    contract: defineRequestContract({ schema: z.object({ content: unreadableString() }), sourceToDerived: { content: {} } }),
  },
  /** An external bot's JSON reply: its text field (the first of content, message, response, text) is stored sealed. */
  botJsonReply: {
    path: '/internal/gateway-answers/bot-json-reply',
    contract: defineRequestContract({
      schema: z.object({
        content: unreadableString().optional(),
        message: unreadableString().optional(),
        response: unreadableString().optional(),
        text: unreadableString().optional(),
      }),
      sourceToDerived: { content: {}, message: {}, response: {}, text: {} },
    }),
  },
  // ── AI answers: the model's reply (`content`), read as bounded facts parsed from its JSON ──
  /** An LLM decision (llmDecision): per question, probability / level / option. */
  llmDecision: aiAnswer('/internal/gateway-answers/llm-decision', { decisionAnswers: derive.decisionAnswers }),
  /** A summary template selection (Call AI): the chosen template's id. */
  summaryTemplate: aiAnswer('/internal/gateway-answers/summary-template', { templateChoice: derive.templateChoice }),
  /** Message classification: thread type names and the message ids each cites. */
  threadTypes: aiAnswer('/internal/gateway-answers/thread-types', { threadTypeCitations: derive.threadTypeCitations }),
  /** A summariser reply (thread / recap): stored, sealed, built into its JSON by compose; no facts. */
  summary: aiAnswer('/internal/gateway-answers/summary', {}),
  /** A ticket description (description generator, demerge): stored, sealed, taken out of its JSON by compose; no facts. */
  ticketDescription: aiAnswer('/internal/gateway-answers/ticket-description', {}),
  /** Duplicate ticket analysis: the verdict, without the model's reason. */
  ticketDuplicate: aiAnswer('/internal/gateway-answers/ticket-duplicate', { duplicateVerdict: derive.duplicateVerdict }),
  /** Ticket board suggestion: the chosen board's id, one of the candidates sent. */
  ticketBoard: aiAnswer('/internal/gateway-answers/ticket-board', { chosenId: derive.chosenId }),
  /** AI tag generation: the picked category and tag names; each reason is stored sealed (compose replyJsonText). */
  tags: aiAnswer('/internal/gateway-answers/tags', { tagPicks: derive.tagPicks }),
  /** A ticket title and type: the type as a fact; the title is sealed (compose replyJsonText). */
  ticketTitle: aiAnswer('/internal/gateway-answers/ticket-title', { ticketTitleReply: derive.ticketTitleReply }),
  // ── LiveKit's server API (livekitGateway.ts), all factsOnly but the room metadata: the backend reads
  // ids, statuses and counts it or LiveKit made; names, metadata and messages are dropped. Enums come as
  // their names (`externalId` shape).
  /** RoomService ListRooms: each room's name (the call id). `numParticipants` is a number (not encrypted). */
  livekitRooms: {
    path: '/internal/gateway-answers/livekit-rooms',
    contract: defineRequestContract({
      schema: z.object({
        rooms: z.array(z.object({ name: unreadableString().optional(), sid: unreadableString().optional(), numParticipants: z.number().optional() })).optional(),
      }),
      sourceToDerived: { 'rooms[].name': { externalId: derive.externalId }, 'rooms[].sid': { externalId: derive.externalId } },
    }),
  },
  /** One room's metadata, sealed for the call's workspace: merged by compose jsonMerge, never read. */
  livekitRoomMetadata: {
    path: '/internal/gateway-answers/livekit-room-metadata',
    contract: defineRequestContract({
      schema: z.object({ rooms: z.array(z.object({ name: unreadableString().optional(), metadata: unreadableString().optional() })).optional() }),
      sourceToDerived: { 'rooms[].name': { externalId: derive.externalId }, 'rooms[].metadata': {} },
    }),
  },
  /** RoomService ListParticipants: identity (user, agent or bot id), kind, and each track's sid, source and mute (a boolean). */
  livekitParticipants: {
    path: '/internal/gateway-answers/livekit-participants',
    contract: defineRequestContract({
      schema: z.object({
        participants: z
          .array(
            z.object({
              identity: unreadableString().optional(),
              kind: unreadableString().optional(),
              tracks: z.array(z.object({ sid: unreadableString().optional(), source: unreadableString().optional(), muted: z.boolean().optional() })).optional(),
            }),
          )
          .optional(),
      }),
      sourceToDerived: {
        'participants[].identity': { externalId: derive.externalId },
        'participants[].kind': { externalId: derive.externalId },
        'participants[].tracks[].sid': { externalId: derive.externalId },
        'participants[].tracks[].source': { externalId: derive.externalId },
      },
    }),
  },
  /** AgentDispatchService CreateDispatch: the dispatch's id, agent, and its jobs' worker and participant. */
  livekitDispatch: {
    path: '/internal/gateway-answers/livekit-dispatch',
    contract: defineRequestContract({
      schema: z.object({
        id: unreadableString().optional(),
        agentName: unreadableString().optional(),
        state: z.object({ jobs: z.array(z.object({ state: z.object({ workerId: unreadableString().optional(), participantIdentity: unreadableString().optional() }).optional() })).optional() }).optional(),
      }),
      sourceToDerived: {
        id: { externalId: derive.externalId },
        agentName: { externalId: derive.externalId },
        'state.jobs[].state.workerId': { externalId: derive.externalId },
        'state.jobs[].state.participantIdentity': { externalId: derive.externalId },
      },
    }),
  },
  /** AgentDispatchService ListDispatch (also behind getDispatch): each dispatch, as livekitDispatch. */
  livekitDispatches: {
    path: '/internal/gateway-answers/livekit-dispatches',
    contract: defineRequestContract({
      schema: z.object({
        agentDispatches: z
          .array(
            z.object({
              id: unreadableString().optional(),
              agentName: unreadableString().optional(),
              state: z.object({ jobs: z.array(z.object({ state: z.object({ workerId: unreadableString().optional(), participantIdentity: unreadableString().optional() }).optional() })).optional() }).optional(),
            }),
          )
          .optional(),
      }),
      sourceToDerived: {
        'agentDispatches[].id': { externalId: derive.externalId },
        'agentDispatches[].agentName': { externalId: derive.externalId },
        'agentDispatches[].state.jobs[].state.workerId': { externalId: derive.externalId },
        'agentDispatches[].state.jobs[].state.participantIdentity': { externalId: derive.externalId },
      },
    }),
  },
  /** A Twirp error answer: its code (not_found, …), for isLiveKitNotFoundError. The message is dropped. */
  livekitError: {
    path: '/internal/gateway-answers/livekit-error',
    contract: defineRequestContract({
      schema: z.object({ code: unreadableString().optional() }),
      sourceToDerived: { code: { externalId: derive.externalId } },
    }),
  },
  /**
   * A workflow step's outside call (the workflow worker's API adapter): every string of the
   * answer, wherever it sat, as numbered fields ("0", "1", ...: the lane opens no string inside
   * an array). Each becomes workspace ciphertext and goes back to its place in the step's
   * output, which the run stores; no facts.
   */
  workflowHttpReply: {
    path: '/internal/gateway-answers/workflow-http-reply',
    contract: defineRequestContract({ schema: z.object({}).catchall(unreadableString()), sourceToDerived: {} }),
  },
} as const;

export type GatewayAnswerName = keyof typeof GATEWAY_ANSWERS;
