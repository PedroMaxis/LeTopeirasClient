import type { Message, Poll, User } from '@letopeiras/shared';
import { expectRow, type Db } from '../db';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { createMessage, findMessage } from '../repo/messages';
import { closePoll, createPoll, requirePoll, setVotes } from '../repo/polls';
import { markRead } from '../repo/read-state';
import { requireMessage, requireTextChannel } from './messages';

const HOUR_MS = 60 * 60 * 1000;

const isOver = (poll: Poll) =>
  poll.closed || (poll.closesAt !== null && poll.closesAt <= Date.now());

/** A poll is a message; its text is the question, for search, quotes and older apps. */
export function sendPoll(
  db: Db,
  author: User,
  input: {
    channelId: number;
    question: string;
    options: string[];
    multiple: boolean;
    durationHours: number | null;
  },
): Message {
  requireTextChannel(db, author, input.channelId);
  if (new Set(input.options.map((o) => o.toLowerCase())).size !== input.options.length) {
    throw badRequest('Tem opções repetidas na enquete', 'repeated_option');
  }
  return db.transaction(() => {
    const { id, createdAt } = createMessage(db, {
      channelId: input.channelId,
      authorId: author.id,
      content: `📊 ${input.question}`,
    });
    createPoll(db, id, {
      question: input.question,
      options: input.options,
      multiple: input.multiple,
      closesAt: input.durationHours === null ? null : createdAt + input.durationHours * HOUR_MS,
    });
    markRead(db, author.id, input.channelId, id);
    return expectRow(findMessage(db, id));
  })();
}

/** The message and its poll, if `user` can see it. */
function requirePollMessage(db: Db, user: User, messageId: number): Message & { poll: Poll } {
  const message = requireMessage(db, user, messageId);
  if (!message.poll) throw notFound('Essa mensagem não é uma enquete');
  return { ...message, poll: message.poll };
}

/** Replaces the user's votes. Returns the message and its poll now, or null if nothing changed. */
export function votePoll(
  db: Db,
  user: User,
  messageId: number,
  optionIds: number[],
): { message: Message; poll: Poll } | null {
  const message = requirePollMessage(db, user, messageId);
  const { poll } = message;
  if (isOver(poll)) throw badRequest('Essa enquete já foi encerrada', 'poll_closed');
  const chosen = [...new Set(optionIds)];
  if (chosen.some((id) => !poll.options.some((o) => o.id === id))) {
    throw badRequest('Essa opção não é dessa enquete', 'unknown_option');
  }
  if (chosen.length > 1 && !poll.multiple) {
    throw badRequest('Essa enquete aceita só uma opção', 'single_choice');
  }
  const current = poll.options.filter((o) => o.userIds.includes(user.id)).map((o) => o.id);
  if (current.length === chosen.length && current.every((id) => chosen.includes(id))) return null;
  setVotes(db, messageId, user.id, chosen);
  return { message, poll: requirePoll(db, messageId) };
}

/** Ends a poll early: its author or an admin. Null if it was already closed. */
export function endPoll(
  db: Db,
  user: User,
  messageId: number,
): { message: Message; poll: Poll } | null {
  const message = requirePollMessage(db, user, messageId);
  if (message.authorId !== user.id && !user.isAdmin) {
    throw forbidden('Só quem criou a enquete (ou um admin) pode encerrar');
  }
  return closePoll(db, messageId) ? { message, poll: requirePoll(db, messageId) } : null;
}
