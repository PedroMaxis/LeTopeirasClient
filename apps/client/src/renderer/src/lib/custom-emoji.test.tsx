import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CustomEmoji } from '@letopeiras/shared';
import { customEntries, stickerIn } from './custom-emoji';
import { quickReactions, searchEmojis, type EmojiEntry } from './emoji';
import { renderMarkdown } from './markdown';

const emoji = (name: string, kind: CustomEmoji['kind'] = 'emoji'): CustomEmoji => ({
  id: name.length,
  name,
  kind,
  url: `/files/${name}.webp`,
  createdBy: 1,
});

describe('renderMarkdown with custom emojis', () => {
  const html = (text: string) =>
    renderToStaticMarkup(
      <>
        {renderMarkdown(
          text,
          () => null,
          (name, key) => (name.startsWith('topeira') ? <img key={key} alt={name} /> : null),
        )}
      </>,
    );

  it('shows the known ones, inside text and emphasis', () => {
    expect(html('oi :topeira: **:topeira_2:**')).toBe(
      'oi <img alt="topeira"/> <strong><img alt="topeira_2"/></strong>',
    );
  });

  it('leaves unknown names as they were typed', () => {
    expect(html('às 10:30:45 :nada: e :_x_:')).toBe('às 10:30:45 :nada: e :<em>x</em>:');
  });

  it('finds a known one after something that only looks like one', () => {
    expect(html('10:30:topeira:')).toBe('10:30<img alt="topeira"/>');
  });

  it('leaves code and links alone', () => {
    expect(html('`:topeira:`')).toBe('<code class="md-code">:topeira:</code>');
    expect(html('https://x.com/:topeira:')).not.toContain('<img');
  });
});

describe('stickerIn', () => {
  const byName = { gato: emoji('gato', 'sticker'), topeira: emoji('topeira') };

  it('is the sticker when the message is only it', () => {
    expect(stickerIn(' :gato: ', byName)?.name).toBe('gato');
  });

  it('is nothing for text around it, an emoji or an unknown name', () => {
    expect(stickerIn('olha :gato:', byName)).toBeNull();
    expect(stickerIn(':topeira:', byName)).toBeNull();
    expect(stickerIn(':nada:', byName)).toBeNull();
  });
});

describe('customEntries', () => {
  const entries = customEntries([emoji('topeira'), emoji('gato', 'sticker')], 'emoji');

  it('only has the asked kind, written as :name:', () => {
    expect(entries.map((e) => e.emoji)).toEqual([':topeira:']);
    expect(entries[0]?.url).toBe('/files/topeira.webp');
  });

  it('come before the built-in ones in a search', () => {
    const builtIn: EmojiEntry = {
      emoji: '🐹',
      name: 'topeira',
      group: 2,
      order: 1,
      nameKey: 'topeira',
      tagKeys: [],
      shortcodes: ['topeira'],
    };
    expect(searchEmojis([builtIn, ...entries], 'topei').map((e) => e.emoji)).toEqual([
      ':topeira:',
      '🐹',
    ]);
  });
});

describe('quickReactions', () => {
  it('skips custom emojis that were deleted', () => {
    const usage = { ':nada:': { count: 9, last: 0 }, ':topeira:': { count: 5, last: 0 } };
    const available = (e: string) => e !== ':nada:';
    expect(quickReactions(usage, 0, 2, available)).toEqual([':topeira:', '👍']);
  });
});
