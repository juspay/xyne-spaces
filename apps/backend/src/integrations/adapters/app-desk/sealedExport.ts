/**
 * A history export page that came through the egress gateway: every string of the app's answer is
 * sealed, its structure is not. The install's field mapping is applied to that structure, and the
 * encryption service turns the result into facts (ids, dates, cursor, addresses) and stored values
 * (subject, body, file names, form text), so the backend never reads the messages.
 */
import { emailTicketTitleTemplate, type UnreadableString } from '@xyne/spec';
import {
  AppFetchConfigError,
  readPath,
  type AppFetchResponseMapping,
  type MappedExportAttachment,
} from '@/apps/core/appFetchConfig';
import { composeBatch } from '@/services/encryption/unreadableBuilder';
import { gatewayAnswerUnreadable } from '@/services/callAi/gatewayLlm';
import { SealedFormValue } from '@/services/ticketCustomFieldService';
import type { AppDeskExportMessage, AppDeskExportPage } from './types';

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** The entries of `record` that hold text: only those are sealed, so only those can be asked about. */
const texts = (record: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(record).filter(([, value]) => isText(value)));

/** A value the answer holds as a number or true/false is not sealed: it is read as it came. */
const plain = (value: unknown): string | undefined =>
  typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined;

export async function mapSealedExportPage(
  raw: unknown,
  mapping: AppFetchResponseMapping,
  pagination: 'cursor' | 'offset',
  workspaceId: string,
): Promise<AppDeskExportPage> {
  const rows = readPath(raw, mapping.messagesPath);
  if (!Array.isArray(rows)) {
    throw new AppFetchConfigError(
      `expected an array of messages at ${mapping.messagesPath ? `path "${mapping.messagesPath}"` : 'the response root'}`,
    );
  }
  const f = mapping.fields;

  const laidOut = rows.map(row => {
    const at = (path: string) => readPath(row, path);
    const list = (path: string) => {
      const value = at(path);
      return Array.isArray(value) ? value : [];
    };
    const record = at(f.additionalFormFields);
    // One entry per value, so a multi-value field is several entries under one name.
    const fields = (record && typeof record === 'object' && !Array.isArray(record) ? Object.entries(record) : []).flatMap(
      ([name, value]) =>
        (Array.isArray(value) ? value : [value]).map(item => ({ name, item, many: Array.isArray(value) })),
    );
    const attachments = list(f.attachments).map(entry => ({
      fileName: readPath(entry, 'fileName'),
      fileUrl: readPath(entry, 'fileUrl'),
      mimeType: readPath(entry, 'mimeType'),
      size: readPath(entry, 'size'),
    }));
    return {
      source: {
        externalId: at(f.externalId),
        externalThreadId: at(f.externalThreadId),
        sentAt: at(f.sentAt),
        subject: at(f.subject),
        body: at(f.body),
        senderEmail: at(f.senderEmail),
        senderName: at(f.senderName),
      },
      recipients: list(f.recipients).filter(isText),
      attachments,
      fields,
    };
  });

  const cursor = pagination === 'cursor' ? readPath(raw, mapping.nextCursorPath) : undefined;
  const { facts, sealed } = await gatewayAnswerUnreadable(
    'appDeskExportPage',
    {
      status: 200,
      viaGateway: true,
      body: {
        ...(isText(cursor) && { nextCursor: cursor }),
        messages: laidOut.map(row => ({
          ...texts(row.source),
          recipients: row.recipients,
          attachments: row.attachments.map(({ fileName, fileUrl, mimeType }) => texts({ fileName, fileUrl, mimeType })),
          fields: row.fields.map(({ item }) => texts({ value: item })),
        })),
      },
    },
    workspaceId,
  );

  const messages: AppDeskExportMessage[] = [];
  const invalidRows: string[] = [];

  laidOut.forEach((row, index) => {
    const prefix = `messages[${index}]`;
    const fact = (path: string) => facts[`${prefix}.${path}`];
    const box = (path: string): UnreadableString | undefined => sealed[`${prefix}.${path}`];
    const token = (path: string, value: unknown) => fact(path)?.token ?? plain(value);

    const { source } = row;
    const sentAtText = plain(source.sentAt);
    const sentAt = fact('sentAt')?.timestampMs ?? (sentAtText ? Date.parse(sentAtText) : Number.NaN);
    if (!Number.isFinite(sentAt)) {
      invalidRows.push(`row ${index}: no valid timestamp at "${f.sentAt}"`);
      return;
    }
    const externalId = token('externalId', source.externalId);
    if (!externalId) {
      invalidRows.push(`row ${index}: no id without spaces at "${f.externalId}"`);
      return;
    }

    const attachments = row.attachments.flatMap((entry, i): MappedExportAttachment[] => {
      const at = `attachments[${i}]`;
      const fileUrl = fact(`${at}.fileUrl`)?.token;
      const sealedName = box(`${at}.fileName`);
      if (!fileUrl || !sealedName) return [];
      const extension = fact(`${at}.fileName`)?.fileExtension;
      return [
        {
          // A stand-in, one per file: the saved file is matched back to its sealed name by it.
          fileName: extension ? `attachment-${i + 1}.${extension}` : `attachment-${i + 1}`,
          sealedName,
          extension: extension ?? null,
          fileUrl,
          mimeType: fact(`${at}.mimeType`)?.token ?? undefined,
          ...(typeof entry.size === 'number' && Number.isFinite(entry.size) && { size: entry.size }),
        },
      ];
    });

    const formFields = new Map<string, unknown>();
    row.fields.forEach(({ name, item, many }, i) => {
      const value = box(`fields[${i}].value`);
      const read = fact(`fields[${i}].value`);
      // A list is a choice field's: only its short values. A single text stays sealed for a text field.
      const next = !value ? item : many ? (read?.shortText ?? read?.token) : new SealedFormValue(value, read?.textHash ?? null, read?.shortText ?? read?.token ?? null);
      formFields.set(name, many ? [...((formFields.get(name) as unknown[]) ?? []), next] : next);
    });

    const hasText = (path: string) => fact(path)?.textIsEmpty === false;
    messages.push({
      externalId,
      externalThreadId: token('externalThreadId', source.externalThreadId),
      subject: hasText('subject') ? box('subject') : undefined,
      subjectPriority: fact('subject')?.subjectPriority ?? undefined,
      body: (hasText('body') ? box('body') : undefined) ?? '',
      sender: {
        email: fact('senderEmail')?.emailAddress ?? '',
        name: fact('senderName')?.shortText ?? undefined,
      },
      recipients: row.recipients.flatMap((_, i) => fact(`recipients[${i}]`)?.token ?? []),
      sentAt: new Date(sentAt).toISOString(),
      ...(formFields.size > 0 && { additionalFormFields: Object.fromEntries(formFields) }),
      ...(attachments.length > 0 && { attachments }),
    });
  });

  // A sealed subject's ticket title is composed from it, sealed.
  const titled = messages.filter(message => message.subject);
  if (titled.length > 0) {
    const titles = await composeBatch(
      titled.map(message => ({ template: emailTicketTitleTemplate, inputs: { subject: message.subject as UnreadableString } })),
      { workspaceId },
    );
    titled.forEach((message, i) => {
      const title = titles[i];
      if (!title || title.unchanged) throw new Error('compose answered no ticket title');
      message.ticketTitle = title.value;
    });
  }

  const nextCursor = facts.nextCursor?.token ?? plain(cursor);
  if (isText(cursor) && !nextCursor) {
    throw new AppFetchConfigError(`the next page cursor at "${mapping.nextCursorPath}" holds spaces or is too long`);
  }
  return { messages, invalidRows, ...(nextCursor && { nextCursor }) };
}
