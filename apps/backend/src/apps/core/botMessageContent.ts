import { mergeSlackMentionIds, type CustomEmojiRef, type SlackMentionIds } from '@xyne/transform';
import {
  appFlowMessageTemplate,
  botMessageContentTemplate,
  markdownContentTemplate,
  type ComposeInputs,
  type ComposeTemplate,
} from '@xyne/spec';
import { mutatorContracts, type FieldFacts, type UnreadableString } from '@xyne/spec';
import { config } from '@/config/env';
import { CustomEmojiRepository } from '@/database/repositories/customEmojiRepository';
import { resolveBlockKitIdMaps } from '@/integrations/adapters/slack-webhook-tickets/utils/slackBlockKitToFlowJSON';
import { resolveSlackMentionTargets } from '@/integrations/adapters/slack-webhook-tickets/utils/slackUserResolver';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { deriveRowFacts } from '@/zero/unreadableTransaction';
import { resolveSlackHandleReplacements } from '../platform-adapters/slack/request-transformers/handleMentions';

/**
 * A Xyne Apps bot's message content, built by compose from the `text` / `markdownText` the
 * backend holds encrypted (UnreadableString): by the encryption service while client encryption
 * is on, here otherwise. The backend never reads the text, nor the `blocks` / `attachments` the
 * bot sent sealed whole (JSON): every lookup here is from plain ids and names and from the facts
 * derived from the text and parts (`slackMention*`, `blockKit*`, `emojiShortcodes`). Returns the
 * content sealed, to be opened only
 * at its exit (unwrapForWrite before it is saved, openForSocket before an ephemeral one is sent).
 */

/** Custom emojis for the shortcode names found (facts of the text, blocks and attachments). */
async function lookUpEmojis(names: readonly string[]): Promise<CustomEmojiRef[]> {
  const unique = [...new Set(names)];
  if (unique.length === 0) return [];
  const emojis = await new CustomEmojiRepository().findManyByNames(unique);
  return emojis.map((emoji) => ({ name: emoji.name, id: emoji.id }));
}

async function composed<T extends ComposeTemplate>(template: T, inputs: ComposeInputs<T>, workspaceId: string): Promise<UnreadableString> {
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
  text: UnreadableString | undefined;
  /** Sealed whole (JSON text); read only through `partFacts`. */
  attachments?: UnreadableString;
  blocks?: UnreadableString;
  mrkdwn?: boolean;
  textFacts: FieldFacts | undefined;
  /** Facts of `blocks` / `attachments` (slackPartFacts). */
  partFacts?: { blocks?: FieldFacts; attachments?: FieldFacts };
  workspaceId: string;
  /** Slack postMessage: rewrite legacy handle mentions (`<@harry.sharma>`). */
  resolveHandles?: boolean;
  /** Slack postEphemeral: the card's capability, minted by deliverEphemeralMessage. */
  ephemeral?: { appId: string; token: string } | null;
}): Promise<UnreadableString> {
  const facts = input.textFacts ?? {};
  // The facts of each part the bot sent (blocks / attachments), sealed whole.
  const parts = [
    ...(input.blocks ? [input.partFacts?.blocks ?? {}] : []),
    ...(input.attachments ? [input.partFacts?.attachments ?? {}] : []),
  ];
  const idsOf = (f: FieldFacts): SlackMentionIds => ({
    users: f.slackMentionUserIds ?? [],
    groups: f.slackMentionGroupIds ?? [],
    channels: f.slackMentionChannels ?? [],
  });
  const textIds = idsOf(facts);
  const found = mergeSlackMentionIds([textIds, ...parts.map(idsOf)]);

  // Legacy handle mentions first, as the Slack adapter's transformPostMessage did: a handle that
  // names one user becomes `<@xyneUserId>`, which is then looked up like any id.
  const handles =
    input.style === 'slack' && input.resolveHandles
      ? await resolveSlackHandleReplacements([...textIds.users, ...parts.flatMap((f) => f.slackMentionTokens ?? [])], input.workspaceId)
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

  const [mentions, idMaps, emojis] = await Promise.all([
    resolveSlackMentionTargets(ids, config.slackBotToken, input.workspaceId),
    input.style === 'slack' && parts.length
      ? resolveBlockKitIdMaps(
          {
            userIds: [...new Set([...users, ...parts.flatMap((f) => f.blockKitUserIds ?? [])])],
            groupIds: [...new Set([...ids.groups, ...parts.flatMap((f) => f.blockKitGroupIds ?? [])])],
          },
          config.slackBotToken,
          input.workspaceId,
        )
      : Promise.resolve({ users: {}, groups: {} }),
    lookUpEmojis([...(facts.emojiShortcodes ?? []), ...parts.flatMap((f) => f.emojiShortcodes ?? [])]),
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

/**
 * The facts the message insert side effects read (conversations.send's content facts), of the
 * content as saved: by the encryption service while client encryption is on, here otherwise
 * (deriveRowFacts, as tx.read gets them).
 */
export async function storedContentFacts(content: string | UnreadableString, workspaceId: string): Promise<FieldFacts> {
  const spec = { content: mutatorContracts['conversations.send'].sourceToDerived.content };
  const [row] = await deriveRowFacts('messages', [{ content }], spec, workspaceId);
  return row?.content ?? {};
}

/**
 * A bot's v2 Flow UI card, sent sealed whole (JSON text), as the stored content or (`output:
 * 'json'`) the flow itself, built by compose (appFlowMessage). The caller has checked it with
 * the `flowErrors` fact first (flowCheck).
 */
export async function buildBotFlow(
  flow: UnreadableString,
  options: { appId: string; flowId: string; complete: boolean; idFromScreen: boolean; token: string | null; output: 'content' | 'json' },
  workspaceId: string,
): Promise<UnreadableString> {
  return composed(appFlowMessageTemplate, { flow, ...options }, workspaceId);
}

/** What is wrong with a sealed flow card, by its `flowErrors` fact: null when it is valid. */
export function flowCheck(facts: FieldFacts | undefined): string[] | null {
  // No facts: nothing checked the card, so it is not trusted to be valid.
  if (!facts || !('flowErrors' in facts)) return ['flow: could not be checked'];
  return facts.flowErrors ?? null;
}

/** Markdown content (`markdownText`, or `text` with contentFormat markdown): sanitized, emojis inlined. */
export async function buildBotMarkdown(markdown: UnreadableString, facts: FieldFacts | undefined, workspaceId: string): Promise<UnreadableString> {
  const emojis = await lookUpEmojis(facts?.emojiShortcodes ?? []);
  return composed(markdownContentTemplate, { markdown, emojis }, workspaceId);
}
