import type { Message } from '@letopeiras/shared';

/** A channel's pins after `message` changed (pinned, unpinned or edited), newest pin first. */
export function updatePins(pins: Message[], message: Message): Message[] {
  const others = pins.filter((p) => p.id !== message.id);
  if (message.pinnedAt === null) return others.length === pins.length ? pins : others;
  return [...others, message].sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0) || b.id - a.id);
}
