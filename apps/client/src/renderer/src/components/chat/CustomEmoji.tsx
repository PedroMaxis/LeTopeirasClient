import type { ReactNode } from 'react';
import { customEmojiName } from '@letopeiras/shared';
import { fileUrl } from '../../lib/attachments';
import type { CustomEmojis } from '../../lib/custom-emoji';
import type { EmojiEntry } from '../../lib/emoji';
import { useStore } from '../../lib/store';
import { useSession } from '../../state/session';

/** An image sized like the text around it. */
export function EmojiImage({ name, url }: { name: string; url: string }) {
  return (
    <img
      className="custom-emoji"
      src={fileUrl(url)}
      alt={`:${name}:`}
      title={`:${name}:`}
      draggable={false}
    />
  );
}

/** A catalog entry's emoji (no store lookup: the picker draws almost two thousand of them). */
export const entryGlyph = (entry: EmojiEntry): ReactNode =>
  entry.url ? <EmojiImage name={entry.name} url={entry.url} /> : entry.emoji;

/** An emoji as text or, for one of the group's own (`:name:`), its image. */
export function EmojiGlyph({ emoji }: { emoji: string }) {
  const { chat } = useSession();
  const name = customEmojiName(emoji);
  const custom = useStore(chat.store, (s) => (name === null ? undefined : s.emojis[name]));
  return custom ? <EmojiImage name={custom.name} url={custom.url} /> : <>{emoji}</>;
}

/** `renderMarkdown`'s emoji renderer: an image for the group's emojis, null for anything else. */
export const emojiRenderer =
  (emojis: CustomEmojis) =>
  (name: string, key: string): ReactNode | null => {
    const custom = emojis[name];
    return custom ? <EmojiImage key={key} name={custom.name} url={custom.url} /> : null;
  };
