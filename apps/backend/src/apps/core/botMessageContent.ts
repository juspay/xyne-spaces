import {
  botMessageContentTemplate,
  collectAllSlackGroupIds,
  collectAllSlackUserIds,
  collectShortcodeNames,
  findSlackMentionIds,
  findSlackMentionTokens,
  markdownContentTemplate,
  mergeSlackMentionIds,
  mutatorContracts,
  type ComposeInputs,
  type ComposeOutput,
  type ComposeTemplate,
  type CustomEmojiRef,
  type FieldFacts,
  type Unreadable,
} from '@xyne/shared';
import { config } from '@/config/env';
import { CustomEmojiRepository } from '@/database/repositories/customEmojiRepository';
import { resolveBlockKitIdMaps } from '@/integrations/adapters/slack-webhook-tickets/utils/slackBlockKitToFlowJSON';
import { resolveSlackMentionTargets } from '@/integrations/adapters/slack-webhook-tickets/utils/slackUserResolver';
import { composeSafe } from '@/services/encryption/compose';
import { deriveRowFacts, unwrapForWrite } from '@/zero/unreadableTransaction';
import { resolveSlackHandleReplacements } from '../platform-adapters/slack/request-transformers/handleMentions';

/**
 * A Xyne Apps bot's message content, built by compose from the `text` / `markdownText` the
 * backend holds encrypted (Unreadable): by the encryption service while client encryption
 * is on, here otherwise. The backend never reads the text: every lookup here is from plain ids
 * and names, from the facts the encryption service extracted (`slackMention*`, `emojiShortcodes`)
 * and from the plaintext `blocks` / `attachments`. Returns the content sealed, to be opened only
 * at its exit (unwrapForWrite before it is saved, openForSocket before an ephemeral one is sent).
 */

/** Custom emojis for the shortcode names found (facts of the text, and the plaintext blocks/attachments). */
async function lookUpEmojis(names: readonly string[]): Promise<CustomEmojiRef[]> {
  const unique = [...new Set(names)];
  if (unique.length === 0) return [];
  const emojis = await new CustomEmojiRepository().findManyByNames(unique);
  return emojis.map((emoji) => ({ name: emoji.name, id: emoji.id }));
}

async function composed<T extends ComposeTemplate>(template: T, inputs: ComposeInputs<T>, workspaceId: string): Promise<Unreadable<ComposeOutput<T>>> {
  const result = await composeSafe({ template, inputs }, { workspaceId });
  if (result.unchanged) throw new Error(`compose ${template.name}: no current value, yet unchanged`);
  return result.value;
}

/**
 * A Slack-format message (`text` in mrkdwn, `attachments`, `blocks`), with `style` the API's own
 * rules: `apps` for the native chat API (ChatController), `slack` for the Slack-compatible API
 * (legacy handle mentions when `resolveHandles`, flow cards from blocks / attachments).
 */
export async function buildBotMessage(input: {
  style: 'apps' | 'slack';
  text: Unreadable<string> | undefined;
  attachments?: unknown[];
  blocks?: unknown[];
  mrkdwn?: boolean;
  textFacts: FieldFacts | undefined;
  workspaceId: string;
  /** Slack postMessage: rewrite legacy handle mentions (`<@harry.sharma>`). */
  resolveHandles?: boolean;
  /** Slack postEphemeral: the card's capability, minted by deliverEphemeralMessage. */
  ephemeral?: { appId: string; token: string } | null;
}): Promise<Unreadable<string>> {
  const facts = input.textFacts ?? {};
  // blocks and attachments are plaintext (the proxy encrypts top-level strings only): read here.
  const json = [input.blocks, input.attachments].filter((v): v is unknown[] => !!v?.length).map((v) => JSON.stringify(v));
  const textIds = {
    users: facts.slackMentionUserIds ?? [],
    groups: facts.slackMentionGroupIds ?? [],
    channels: facts.slackMentionChannels ?? [],
  };
  const found = mergeSlackMentionIds([textIds, ...json.map(findSlackMentionIds)]);

  // Legacy handle mentions first, as the Slack adapter's transformPostMessage did: a handle that
  // names one user becomes `<@xyneUserId>`, which is then looked up like any id.
  const handles =
    input.style === 'slack' && input.resolveHandles
      ? await resolveSlackHandleReplacements([...textIds.users, ...json.flatMap(findSlackMentionTokens)], input.workspaceId)
      : {};
  const users = [
    ...new Set(
      found.users.flatMap((id) => {
        const replacement = handles[id];
        if (replacement === undefined) return [id];
        const rewritten = /^<@(.+)>$/.exec(replacement);
        return rewritten ? [rewritten[1]] : [];
      }),
    ),
  ];
  const ids = { ...found, users };
  const structured = { blocks: input.blocks as never, attachments: input.attachments as never };

  const [mentions, idMaps, emojis] = await Promise.all([
    resolveSlackMentionTargets(ids, config.slackBotToken, input.workspaceId),
    input.style === 'slack' && json.length
      ? resolveBlockKitIdMaps(
          {
            userIds: [...new Set([...users, ...collectAllSlackUserIds(structured)])],
            groupIds: [...new Set([...ids.groups, ...collectAllSlackGroupIds(structured)])],
          },
          config.slackBotToken,
          input.workspaceId,
        )
      : Promise.resolve({ users: {}, groups: {} }),
    lookUpEmojis([...(facts.emojiShortcodes ?? []), ...json.flatMap(collectShortcodeNames)]),
  ]);

  return composed(
    botMessageContentTemplate,
    {
      style: input.style,
      text: input.text ?? null,
      attachments: input.attachments ?? null,
      blocks: input.blocks ?? null,
      mrkdwn: input.mrkdwn ?? null,
      handles,
      mentions,
      idMaps,
      screenId: crypto.randomUUID(),
      ephemeral: input.ephemeral ?? null,
      emojis,
    },
    input.workspaceId,
  );
}

/** The content as it is saved: opened at the write boundary (unwrapForWrite, messages.content). */
export function forStorage(content: Unreadable<string>): string {
  return (unwrapForWrite('messages', { content }) as { content: string }).content;
}

/**
 * The facts the message insert side effects read (conversations.send's content facts), of the
 * content as saved: by the encryption service while client encryption is on, here otherwise
 * (deriveRowFacts, as tx.read gets them).
 */
export async function storedContentFacts(content: string, workspaceId: string): Promise<FieldFacts> {
  const spec = { content: mutatorContracts['conversations.send'].sourceToDerived.content };
  const [row] = await deriveRowFacts('messages', [{ content }], spec, workspaceId);
  return row?.content ?? {};
}

/** Markdown content (`markdownText`, or `text` with contentFormat markdown): sanitized, emojis inlined. */
export async function buildBotMarkdown(markdown: Unreadable<string>, facts: FieldFacts | undefined, workspaceId: string): Promise<Unreadable<string>> {
  const emojis = await lookUpEmojis(facts?.emojiShortcodes ?? []);
  return composed(markdownContentTemplate, { markdown, emojis }, workspaceId);
}
