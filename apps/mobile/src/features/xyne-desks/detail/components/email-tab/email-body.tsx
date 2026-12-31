import { memo, useCallback, useMemo } from 'react';
import { Alert, Linking, Platform, Text, View } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { type LinkPressEvent, type MarkdownStyle } from 'react-native-enriched-markdown';
import { useCSSVariable } from 'uniwind';
import { EmailType } from '@xyne/shared';

import { ALTERNATE_PUBLIC_DEEP_LINK_ORIGINS, PUBLIC_DEEP_LINK_ORIGIN } from '@/src/config';
import { useAuth } from '@/src/contexts/AuthContext';
import { ConversationComposerMarkdownBody } from '@/src/features/chat/v2/components/conversation-composer/conversation-composer-markdown-body';
import { buildComposerMarkdownStyle } from '@/src/features/chat/v2/components/conversation-composer/utils/markdownStyle';
import { hasMarkdownTable } from '@/src/utils/markdownTable';
import { useCustomEmojis } from '@/src/hooks/useCustomEmojis';
import { replaceEmojiShortcodesWithMarkdown } from '@/src/utils/flowJsonMarkdown';
import { mentionLinksToLabels } from '@/src/utils/mentionHtmlToMarkdown';
import { isSafeExternalUrl, isSafeExternalWebViewUrl } from '@/src/utils/webViewSecurity';

import { emailHtmlToMarkdown } from '../../utils/email-html-to-markdown';

type EmailBodyProps = {
  body: string | null;
  type: string | null;
};

/** Mail from outside is stored as DEFAULT, so any other or missing type counts as from outside. */
const isSentFromDesk = (type: string | null): boolean =>
  type === EmailType.REPLY || type === EmailType.REPLY_ALL || type === EmailType.COMPOSE;

/** Where the earlier mail starts that the server adds under a Gmail reply. */
const QUOTED_MAIL = /<(?:div|blockquote)\b[^<>]*\bgmail_quote\b/i;

/** Mentions stay only in what was written at the desk: anyone can write one into a mail to us. */
const emailMarkdown = (body: string, type: string | null): string => {
  const quoteStart = body.search(QUOTED_MAIL);
  const ownLength = !isSentFromDesk(type) ? 0 : quoteStart < 0 ? body.length : quoteStart;
  return [
    emailHtmlToMarkdown(body.slice(0, ownLength)),
    mentionLinksToLabels(emailHtmlToMarkdown(body.slice(ownLength))),
  ]
    .filter(Boolean)
    .join('\n\n');
};

const OWN_HOSTS = [PUBLIC_DEEP_LINK_ORIGIN, ...ALTERNATE_PUBLIC_DEEP_LINK_ORIGINS].map(
  origin => new URL(origin).hostname,
);

/**
 * Anyone can write to a desk, and a link's text can name another place, so its address is shown
 * first. It goes only to the browser (or mail, phone), never through the app's own link handling,
 * where a link to our site can start a chat with whoever it names, or join a call.
 */
const openMailLink = (url: string): void => {
  if (!isSafeExternalUrl(url)) return;
  const { href, hostname } = new URL(url);
  const open = (): void => {
    // Android would give a link to our own site back to this app.
    const isOwnOnAndroid = Platform.OS === 'android' && OWN_HOSTS.includes(hostname);
    const opened = isOwnOnAndroid ? WebBrowser.openBrowserAsync(href) : Linking.openURL(href);
    void opened.catch(() => undefined);
  };
  if (!isSafeExternalWebViewUrl(url)) return open();
  Alert.alert('Open this link?', href, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Open', onPress: open },
  ]);
};

const customEmojiMapCache = new WeakMap<object, Map<string, { id: string; name: string }>>();

function catalogToCustomEmojiMap(
  emojis: readonly { id: string; name: string }[],
): Map<string, { id: string; name: string }> {
  const cached = customEmojiMapCache.get(emojis);
  if (cached) return cached;
  const map = new Map(emojis.map(emoji => [emoji.name, { id: emoji.id, name: emoji.name }]));
  customEmojiMapCache.set(emojis, map);
  return map;
}

/**
 * Same pipeline as chat messages: email HTML → markdown → composer body
 * (hydrates custom emoji placeholders the inline/md4c paths would print as `:name:`).
 */
export const EmailBody = memo(function EmailBody({ body, type }: EmailBodyProps) {
  const { user } = useAuth();
  const currentUserId = user?.user_id ?? undefined;
  const customEmojis = useCustomEmojis();

  const foreground = useCSSVariable('--color-foreground') as string;
  const foregroundMuted = useCSSVariable('--color-secondary-foreground') as string;
  const cardBg = useCSSVariable('--color-card') as string;
  const brand = useCSSVariable('--color-brand') as string;
  const linkColor = useCSSVariable('--color-primary') as string;
  const tableHeaderBg = useCSSVariable('--color-tertiary-bg') as string;
  const tableBorder = useCSSVariable('--color-border') as string;

  const markdown = useMemo(() => {
    const converted = emailMarkdown(body ?? '', type);
    if (!converted || customEmojis.data.length === 0) return converted;
    return replaceEmojiShortcodesWithMarkdown(converted, {
      customEmojis: catalogToCustomEmojiMap(customEmojis.data),
    });
  }, [body, type, customEmojis.data]);

  const markdownStyle = useMemo<MarkdownStyle>(() => {
    const base = buildComposerMarkdownStyle({
      foreground: resolveColor(foreground, '#202124'),
      foregroundMuted: resolveColor(foregroundMuted, '#5f6368'),
      cardBg: resolveColor(cardBg, '#ffffff'),
      brand: resolveColor(brand, '#1B8755'),
      linkColor: resolveColor(linkColor, '#1a73e8'),
      tableHeaderBackground: resolveColor(tableHeaderBg, '#f4f4f4'),
      tableBorderColor: resolveColor(tableBorder, '#d6dce6'),
      variant: 'quoted',
    });
    return {
      ...base,
      paragraph: {
        ...base.paragraph,
        marginBottom: 6,
      },
    };
  }, [foreground, foregroundMuted, cardBg, brand, linkColor, tableHeaderBg, tableBorder]);

  const onLinkPress = useCallback((event: LinkPressEvent) => openMailLink(event.url), []);

  if (!markdown.trim()) {
    return <Text className='mt-3 text-[14px] italic text-secondary-foreground'>No content</Text>;
  }

  return (
    <View className='mt-3'>
      <ConversationComposerMarkdownBody
        markdown={markdown}
        markdownStyle={markdownStyle}
        onLinkPress={onLinkPress}
        selectable
        {...(currentUserId ? { currentUserId } : {})}
        isOwnMessage={false}
        {...(hasMarkdownTable(markdown) ? { flavor: 'github' as const } : {})}
      />
    </View>
  );
});

function resolveColor(value: string | undefined, fallback: string): string {
  if (typeof value === 'string' && value.trim().length > 0 && !value.startsWith('var(')) {
    return value;
  }
  return fallback;
}
