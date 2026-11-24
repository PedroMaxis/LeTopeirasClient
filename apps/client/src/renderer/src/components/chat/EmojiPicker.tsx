import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { customEntries } from '../../lib/custom-emoji';
import { EMOJI_GROUPS, searchEmojis, type EmojiEntry } from '../../lib/emoji';
import { recordEmojiUse, useEmojiCatalog, useFrequentEmojis } from '../../lib/emoji-data';
import { useStore } from '../../lib/store';
import { useSession } from '../../state/session';
import { entryGlyph } from './CustomEmoji';

const FREQUENT_COUNT = 24;
const GROUP_ICONS = ['😀', '🧑', '🐻', '🍔', '🚗', '⚽', '💡', '🔣', '🏁'];

interface Props {
  onPick(emoji: string): void;
  /** Also offers the group's stickers; gets the sticker's name. */
  onSticker?(name: string): void;
  onClose(): void;
  /** Overrides the default placement (above the composer's button). */
  style?: CSSProperties | undefined;
}

interface Section {
  key: string;
  label: string;
  icon: string;
  entries: EmojiEntry[];
  stickers?: boolean;
}

export function EmojiPicker({ onPick, onSticker, onClose, style }: Props) {
  const { chat } = useSession();
  const catalog = useEmojiCatalog();
  const emojis = useStore(chat.store, (s) => s.emojis);
  const custom = useMemo(() => customEntries(Object.values(emojis), 'emoji'), [emojis]);
  const withStickers = onSticker !== undefined;
  const stickers = useMemo(
    () => (withStickers ? customEntries(Object.values(emojis), 'sticker') : []),
    [emojis, withStickers],
  );
  const frequent = useFrequentEmojis(FREQUENT_COUNT);
  const [query, setQuery] = useState('');
  const [hovered, setHovered] = useState<EmojiEntry | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const byEmoji = useMemo(
    () => new Map([...(catalog ?? []), ...custom].map((e) => [e.emoji, e])),
    [catalog, custom],
  );

  const sections = useMemo<Section[]>(() => {
    if (!catalog) return [];
    const trimmed = query.trim();
    const stickerSection = (entries: EmojiEntry[]): Section => ({
      key: 'stickers',
      label: 'FIGURINHAS',
      icon: '🖼️',
      entries,
      stickers: true,
    });
    if (trimmed) {
      return [
        {
          key: 'search',
          label: 'RESULTADOS',
          icon: '🔍',
          entries: searchEmojis([...custom, ...catalog], trimmed),
        },
        stickerSection(searchEmojis(stickers, trimmed)),
      ];
    }
    const used = frequent.flatMap((emoji) => byEmoji.get(emoji) ?? []);
    const groups = EMOJI_GROUPS.map((label, group): Section => ({
      key: label,
      label: label.toUpperCase(),
      icon: GROUP_ICONS[group] ?? '🙂',
      entries: catalog.filter((e) => e.group === group),
    }));
    return [
      { key: 'frequent', label: 'FREQUENTES', icon: '🕒', entries: used },
      { key: 'custom', label: 'DO GRUPO', icon: '⭐', entries: custom },
      stickerSection(stickers),
      ...groups,
    ].filter((section) => section.entries.length > 0);
  }, [catalog, byEmoji, custom, stickers, frequent, query]);

  const pick = (entry: EmojiEntry, sticker = false) => {
    if (sticker) {
      onSticker?.(entry.name);
      return;
    }
    recordEmojiUse(entry.emoji);
    onPick(entry.emoji);
  };

  const jumpTo = (key: string) => {
    const box = scroller.current;
    const target = box?.querySelector<HTMLElement>(`[data-section="${key}"]`);
    if (box && target) box.scrollTop = target.offsetTop - box.offsetTop;
  };

  const found = query.trim() ? sections.find((s) => s.entries.length > 0) : undefined;
  const first = found?.entries[0];

  return (
    <>
      <div className="context-backdrop" onMouseDown={onClose} />
      <div className="emoji-picker" role="dialog" aria-label="Emojis" style={style}>
        <input
          className="input emoji-search"
          placeholder="Buscar emoji"
          aria-label="Buscar emoji"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && first) {
              e.preventDefault();
              pick(first, found?.stickers);
            }
          }}
        />
        {!query.trim() && (
          <div className="emoji-tabs">
            {sections.map((section) => (
              <button
                type="button"
                key={section.key}
                className="emoji-tab"
                title={section.label.charAt(0) + section.label.slice(1).toLowerCase()}
                onClick={() => jumpTo(section.key)}
              >
                {section.icon}
              </button>
            ))}
          </div>
        )}
        <div className="emoji-scroll" ref={scroller}>
          {!catalog && <div className="emoji-empty">Carregando…</div>}
          {catalog && query.trim() && !first && (
            <div className="emoji-empty">Nenhum emoji encontrado.</div>
          )}
          {sections.map(
            (section) =>
              section.entries.length > 0 && (
                <div key={section.key} data-section={section.key} className="emoji-section">
                  <div className="emoji-group">{section.label}</div>
                  <div className={`emoji-grid ${section.stickers ? 'stickers' : ''}`}>
                    {section.entries.map((entry) => (
                      <button
                        type="button"
                        key={entry.emoji}
                        className="emoji"
                        aria-label={entry.name}
                        onMouseDown={(e) => e.preventDefault()}
                        onMouseEnter={() => setHovered(entry)}
                        onClick={() => pick(entry, section.stickers)}
                      >
                        {entryGlyph(entry)}
                      </button>
                    ))}
                  </div>
                </div>
              ),
          )}
        </div>
        <div className="emoji-footer">
          {hovered ? (
            <>
              <span className="emoji-footer-emoji">{entryGlyph(hovered)}</span>
              <span className="emoji-footer-name">{hovered.name}</span>
              {hovered.shortcodes[0] && (
                <span className="emoji-footer-code">:{hovered.shortcodes[0]}:</span>
              )}
            </>
          ) : (
            <span className="emoji-footer-name">Passe o mouse para ver o nome</span>
          )}
        </div>
      </div>
    </>
  );
}
