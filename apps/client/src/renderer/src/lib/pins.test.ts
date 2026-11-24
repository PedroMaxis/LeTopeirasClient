import { describe, expect, it } from 'vitest';
import { messageSchema, type Message } from '@letopeiras/shared';
import { updatePins } from './pins';

const message = (id: number, pinnedAt: number | null, content = `m${id}`): Message =>
  messageSchema.parse({
    id,
    channelId: 1,
    authorId: 1,
    content,
    createdAt: id,
    editedAt: null,
    mentionIds: [],
    mentionsEveryone: false,
    pinnedAt,
  });

const ids = (list: Message[]) => list.map((m) => m.id);

describe('updatePins', () => {
  it('adds a new pin where it belongs, newest pin first', () => {
    const pins = [message(1, 300), message(2, 100)];
    expect(ids(updatePins(pins, message(9, 200)))).toEqual([1, 9, 2]);
  });

  it('drops an unpinned message', () => {
    expect(ids(updatePins([message(1, 300), message(2, 100)], message(1, null)))).toEqual([2]);
  });

  it('replaces a pinned message that was edited', () => {
    const [pin] = updatePins([message(1, 300)], message(1, 300, 'novo texto'));
    expect(pin?.content).toBe('novo texto');
  });

  it('returns the same list when the message has nothing to do with it', () => {
    const pins = [message(1, 300)];
    expect(updatePins(pins, message(5, null))).toBe(pins);
  });
});
