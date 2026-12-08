import { applyCustomEmojis, collectShortcodeNames } from '@xyne/transform';
import { CustomEmojiRepository } from '@/database/repositories/customEmojiRepository';

/**
 * Replace custom emoji shortcodes (e.g. :test:) with inline <img> tags
 * if the emoji exists in DB (`customEmoji` table). The shortcode scan and the
 * replacement are @xyne/shared's (utils/customEmoji), which the transformer
 * also runs for content the backend holds encrypted.
 */
export async function replaceCustomEmojiShortcodesWithImg(content: string): Promise<string> {
  if (!content) return content;

  const names = collectShortcodeNames(content);

  if (names.length === 0) return content;

  const repo = new CustomEmojiRepository();
  const emojis = await repo.findManyByNames(names);

  if (emojis.length === 0) return content;

  return applyCustomEmojis(content, emojis);
}
