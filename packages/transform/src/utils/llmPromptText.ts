/**
 * Pure text helpers for AI prompts built from sealed values: the AI prompt builds in
 * src/compose.ts (and composeHelpers.ts) use them. They run next to the plaintext, inside the
 * encryption service, so the backend never reads the text they shape.
 */

/**
 * HTML to plain text: block ends and line breaks become spaces, tags go, the common entities
 * are decoded, whitespace is collapsed and trimmed. Same as joinText's 'stripHtml' step.
 */
export function stripHtmlText(text: string): string {
  return decodeEntities(stripTags(text.replace(/<\/(p|div|li|h[1-6])>|<br\s*\/?>/gi, ' ')))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Tags removed until none is left, so `<<b>script>` cannot rebuild a tag from what is left. */
function stripTags(text: string): string {
  let previous: string;
  let current = text;
  do {
    previous = current;
    current = current.replace(/<[^>]*>/g, '');
  } while (current !== previous);
  return current;
}

/** The common entities as text; `&amp;` last, so `&amp;lt;` stays `&lt;` and is not decoded twice. */
function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** The summariser's HTML stripping (agents/summariser): tags go, entities decoded, whitespace collapsed. */
export function stripHtmlForSummary(content: string): string {
  return decodeEntities(stripTags(content)).replace(/\s+/g, ' ').trim();
}

/** A UTC time as IST (UTC+5:30) ISO text, as the summariser shows message times. */
export function toIstIso(epochMs: number): string {
  const istOffset = 5.5 * 60 * 60 * 1000;
  return new Date(epochMs + istOffset).toISOString().replace('Z', '+05:30');
}

export type SummaryKind = 'thread' | 'channel' | 'searchMessage' | 'recap' | 'emailThread';

export interface SummaryPromptMessage {
  authorName: string;
  createdAtMs: number;
  hasAttachment?: boolean;
  /** The message text (HTML or plain). */
  content: string;
}

/**
 * The summariser's user message: an intro for the kind of summary, then the numbered messages
 * (HTML stripped). Moved from agents/summariser formatMessagesForAgent, unchanged.
 */
export function formatSummaryPrompt(
  messages: readonly SummaryPromptMessage[],
  summarizationType: SummaryKind = 'thread',
  searchQuery?: string,
): string {
  const formattedMessages = messages
    .map((msg, index) => {
      const timestamp = toIstIso(msg.createdAtMs);
      const cleanContent = stripHtmlForSummary(msg.content);
      const attachmentNote = msg.hasAttachment ? ' [has attachment]' : '';

      // Skip empty messages (attachment-only messages with no text)
      if (!cleanContent && msg.hasAttachment) {
        return `[${index + 1}] ${msg.authorName} (${timestamp})${attachmentNote}`;
      }

      return `[${index + 1}] ${msg.authorName} (${timestamp})${attachmentNote}:\n${cleanContent}`;
    })
    .join('\n\n');

  let contextLabel: string;
  let endLabel: string;
  let introText: string;

  if (summarizationType === 'searchMessage') {
    contextLabel = 'SEARCH RESULTS';
    endLabel = 'END OF SEARCH RESULTS';
    introText = `Please summarize the following search results for the query: "${searchQuery}"

Focus on information that is relevant to what the user was searching for.
Provide a detailed summary including context and nuances.`;
  } else if (summarizationType === 'channel' || summarizationType === 'recap') {
    contextLabel = 'CHANNEL MESSAGES';
    endLabel = 'END OF CHANNEL MESSAGES';
    introText = `Please summarize the following channel conversation:

Provide a detailed summary including context and nuances.`;
  } else if (summarizationType === 'emailThread') {
    contextLabel = 'EMAIL THREAD';
    endLabel = 'END OF EMAIL THREAD';
    introText = `Please summarize the following email thread. Focus on:
- Actions taken and decisions made
- Current status of the issue or request
- Any pending items or next steps
- Who is responsible for what
- Key findings or data from any attached files (PDF reports, diagnostic documents, screenshots)

IMPORTANT: If documents or images are attached after the email thread, read them carefully and include relevant details from those files in your summary. Do not ignore attachments.
Ignore email signatures, disclaimers, and quoted reply chains.`;
  } else {
    contextLabel = 'THREAD MESSAGES';
    endLabel = 'END OF THREAD';
    introText = `Please summarize the following thread conversation:

Provide a detailed summary including context and nuances.`;
  }

  return `
${introText}

---
${contextLabel} (${messages.length} total):
---

${formattedMessages}

---
${endLabel}
---

Provide a structured summary as specified.
`;
}

/**
 * The email priority prompt with the email filled in (emailClassificationService): the desk's
 * own prompt when it has text, with {{subject}}/{{body}}/{subject}/{body} replaced everywhere,
 * else the default prompt with its first {subject} and {body} replaced. Moved unchanged.
 */
export function fillPriorityPrompt(
  customPrompt: string | null | undefined,
  defaultPrompt: string,
  emailSubject: string,
  emailBody: string,
): string {
  return customPrompt?.trim()
    ? customPrompt
        .replace(/\{\{subject\}\}/gi, emailSubject)
        .replace(/\{\{body\}\}/gi, emailBody)
        .replace(/\{subject\}/gi, emailSubject)
        .replace(/\{body\}/gi, emailBody)
    : defaultPrompt.replace('{subject}', emailSubject).replace('{body}', emailBody);
}

