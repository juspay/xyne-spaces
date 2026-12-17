import { Prisma, PrismaClient } from '@prisma/client';
import { UnreadableString, UnreadableStringMisuse, redactUnreadable } from '@xyne/spec';

jest.mock('@/config/env', () => ({ config: { enc: { enableDbEncryption: false, enableDbDecryption: false }, otel: { serviceName: 'test' } } }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('@/services/encryption', () => ({ getEncryptionProvider: jest.fn() }));

import { installUnreadableWrites, unreadableReads } from '../unreadableLayer';
import { UNREADABLE_PRISMA_COLUMNS, unreadableColumnsProblems } from '../unreadablePrismaColumns';

/**
 * No database. Built as client.ts builds `db`: the layer on the base client first, then the
 * other extensions. The one extension here stands in for the encryption extension and the
 * engine: it records the args it is handed (what encryption would see) and answers with the
 * rows the test gives, which Prisma then passes through the layer's read part.
 */
function client(rows: unknown = null) {
  const seen: { model?: string; operation: string; args: unknown }[] = [];
  const base = new PrismaClient({ datasources: { db: { url: 'postgresql://test@localhost:1/test' } } });
  installUnreadableWrites(base);
  const db = base.$extends(unreadableReads).$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args }) {
          seen.push({ model, operation, args });
          return rows;
        },
      },
    },
  });
  return { db, seen };
}

const box = (value: string) => UnreadableString.make(value);
const lastArgs = (seen: { args: unknown }[]) => seen[seen.length - 1].args as Record<string, any>;

describe('unreadableLayer: reads', () => {
  it('returns the sealed columns as UnreadableString, null as null, and every other column as it is', async () => {
    const { db } = client({ messageId: 'm1', conversationId: 'v1', content: 'hello', link_preview_md: null });
    const message = await db.message.findUnique({ where: { messageId: 'm1' } });

    // The read types change with the extension: content is the box, not a string.
    const content: UnreadableString = message!.content;
    const preview: UnreadableString | null = message!.link_preview_md;
    expect(content).toBeInstanceOf(UnreadableString);
    // Turned into text, it throws; logged, it is redacted.
    expect(() => JSON.stringify(message)).toThrow(UnreadableStringMisuse);
    expect(JSON.stringify(redactUnreadable(message))).toContain('"content":"<redacted>"');
    expect(preview).toBeNull();
    expect(message!.conversationId).toBe('v1');
  });

  it('seals every row of a list', async () => {
    const { db } = client([{ content: 'a' }, { content: 'b' }]);
    const messages = await db.message.findMany();
    expect(messages.map((m) => m.content instanceof UnreadableString)).toEqual([true, true]);
  });

  it('leaves every activity value plain (it carries no text)', async () => {
    const { db } = client([
      { activityType: 'DESCRIPTION', value: { field: 'description' } },
      { activityType: 'CUSTOM_FIELD', value: { field: 'customField', change: 'updated' } },
      { activityType: 'METADATA', value: { field: 'customField' } },
    ]);
    const activities = await db.ticketActivity.findMany();
    expect(activities.map((a) => a.value instanceof UnreadableString)).toEqual([false, false, false]);
  });

  it('seals rows reached through include and nested select', async () => {
    const { db } = client({
      id: 'v1',
      initial_message_md: 'first',
      messages: [{ id: 'm1', content: 'reply', sender: { id: 'u1', statusContent: 'away' } }],
    });
    const conversation = await db.conversation.findFirst({
      include: { messages: { include: { sender: { select: { id: true, statusContent: true } } } } },
    });

    expect(conversation!.initial_message_md).toBeInstanceOf(UnreadableString);
    expect(conversation!.messages[0].content).toBeInstanceOf(UnreadableString);
    expect(conversation!.messages[0].sender.statusContent).toBeInstanceOf(UnreadableString);
    expect(conversation!.messages[0].sender.id).toBe('u1');
  });

  it('seals a model in the non_zero schema too', async () => {
    const { db } = client({ id: 's1', title: 'standup', messageContent: 'notes' });
    const scheduled = await db.scheduledMessage.findFirst();
    expect(scheduled!.title).toBeInstanceOf(UnreadableString);
    expect(scheduled!.messageContent).toBeInstanceOf(UnreadableString);
  });

  it('seals the row a create returns', async () => {
    const { db } = client({ id: 'm1', content: 'hello' });
    const created = await db.message.create({ data: { content: 'hello' } as never });
    expect(created.content).toBeInstanceOf(UnreadableString);
  });
});

describe('unreadableLayer: writes', () => {
  it('hands on the value a box holds, and a plain string as it is', async () => {
    const { db, seen } = client({});
    await db.message.create({ data: { content: box('secret'), conversationId: 'v1' } as never });
    expect(lastArgs(seen).data).toEqual({ content: 'secret', conversationId: 'v1' });

    await db.message.create({ data: { content: 'plain' } as never });
    expect(lastArgs(seen).data).toEqual({ content: 'plain' });
  });

  it('unwraps createMany rows, update `{ set }`, and both sides of an upsert', async () => {
    const { db, seen } = client({});
    await db.message.createMany({ data: [{ content: box('a') }, { content: box('b') }] as never });
    expect(lastArgs(seen).data).toEqual([{ content: 'a' }, { content: 'b' }]);

    await db.message.update({ where: { messageId: 'm1' }, data: { content: { set: box('c') } } as never });
    expect(lastArgs(seen).data).toEqual({ content: 'c' });

    await db.message.upsert({ where: { messageId: 'm1' }, create: { content: box('d') } as never, update: { content: box('e') } as never });
    expect(lastArgs(seen).create).toEqual({ content: 'd' });
    expect(lastArgs(seen).update).toEqual({ content: 'e' });
  });

  it('unwraps nested relation writes, by the nested model', async () => {
    const { db, seen } = client({});
    await db.conversation.create({
      data: {
        initial_message_md: box('first'),
        messages: { create: [{ content: box('m1') }], createMany: { data: [{ content: box('m2') }] } },
        createdByUser: { update: { statusContent: box('busy') } },
      } as never,
    });
    expect(lastArgs(seen).data).toEqual({
      initial_message_md: 'first',
      messages: { create: [{ content: 'm1' }], createMany: { data: [{ content: 'm2' }] } },
      createdByUser: { update: { statusContent: 'busy' } },
    });
  });

  it('refuses a box in a column that is not sealed, or inside a JSON value', async () => {
    const { db } = client({});
    await expect(db.message.create({ data: { senderId: box('u1') } as never })).rejects.toThrow(
      'Message.senderId is not an unreadable column',
    );
    await expect(db.message.create({ data: { metadata: { note: box('x') } } as never })).rejects.toThrow(
      'Message.metadata.note is an UnreadableString inside a value',
    );
  });

  it('leaves reads and deletes untouched', async () => {
    const { db, seen } = client(null);
    const where = { messageId: 'm1' };
    await db.message.findUnique({ where });
    expect(lastArgs(seen)).toEqual({ where });
  });
});

describe('SEALED_COLUMNS', () => {
  it('covers every column the Zero list seals', () => {
    expect(unreadableColumnsProblems()).toEqual([]);
  });

  it('covers what the encryption service encrypts at rest (migrations on private main)', () => {
    expect(
      unreadableColumnsProblems({
        messages: { fields: ['content', 'link_preview_md'] },
        conversations: { fields: ['replies_md', 'initial_message_md', 'parent_message_md'] },
        delayed_messages: { fields: ['content'] },
        scheduled_messages: { fields: ['title', 'messageContent'] },
        calls: { fields: ['title', 'aiSummary'] },
      }),
    ).toEqual([]);
  });

  it('reports an encrypted column the list misses', () => {
    expect(unreadableColumnsProblems({ messages: { fields: ['content', 'summary'] } })).toEqual([
      'encrypted_field_configs: messages.summary is not in UNREADABLE_PRISMA_COLUMNS.Message',
    ]);
  });

  it('names only models that exist', () => {
    const models = new Set<string>(Object.values(Prisma.ModelName));
    expect(Object.keys(UNREADABLE_PRISMA_COLUMNS).filter((model) => !models.has(model))).toEqual([]);
  });
});

describe('UnreadableString as text', () => {
  const secret = UnreadableString.make('secret');

  it('throws on every way of turning it into text', () => {
    expect(() => `${secret as unknown as string}`).toThrow(UnreadableStringMisuse);
    expect(() => 'x' + (secret as unknown as string)).toThrow(UnreadableStringMisuse);
    expect(() => String(secret)).toThrow(UnreadableStringMisuse);
    expect(() => JSON.stringify({ nested: [{ secret }] })).toThrow(UnreadableStringMisuse);
  });

  it('redacts it for a log entry, deep, keeping symbol keys and leaving the original as it was', () => {
    const level = Symbol.for('level');
    const entry = { message: 'saved', [level]: 'info', row: { id: 'm1', content: secret, list: [secret] } };
    const redacted = redactUnreadable(entry);
    expect(redacted.message).toBe('saved');
    expect(redacted.row).toEqual({ id: 'm1', content: '<redacted>', list: ['<redacted>'] });
    expect(redacted[level]).toBe('info');
    expect(entry.row.content).toBe(secret);
    const plain = { id: 'm1' };
    expect(redactUnreadable(plain)).toBe(plain);
  });
});
