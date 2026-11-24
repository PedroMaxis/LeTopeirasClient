import { customEmojiName, type CustomEmoji } from '@letopeiras/shared';
import type { EmojiEntry } from './emoji';

/** The group's emojis (or stickers) by name. */
export type CustomEmojis = Record<string, CustomEmoji>;

/** Before the first built-in emoji, so ours come first in a search. */
const FIRST_ORDER = -1000;

/** Picker and autocomplete entries, inserted as `:name:`. */
export function customEntries(emojis: CustomEmoji[], kind: CustomEmoji['kind']): EmojiEntry[] {
  return emojis
    .filter((e) => e.kind === kind)
    .map((e, i) => ({
      emoji: `:${e.name}:`,
      name: e.name,
      group: -1,
      order: FIRST_ORDER + i,
      nameKey: e.name,
      tagKeys: [],
      shortcodes: [e.name],
      url: e.url,
    }));
}

/** The sticker a message consists of (shown large), if that's all it has. */
export function stickerIn(content: string, byName: CustomEmojis): CustomEmoji | null {
  const name = customEmojiName(content.trim());
  const found = name === null ? undefined : byName[name];
  return found?.kind === 'sticker' ? found : null;
}

/** Whether `emoji` can still be shown: built-in, or a custom one that wasn't deleted. */
export function isEmojiAvailable(emoji: string, byName: CustomEmojis): boolean {
  const name = customEmojiName(emoji);
  return name === null || byName[name]?.kind === 'emoji';
}
