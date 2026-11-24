import type { Poll } from '@letopeiras/shared';
import { expectRow, type Db } from '../db';

interface PollRow {
  message_id: number;
  question: string;
  multiple: 0 | 1;
  closes_at: number | null;
  closed_at: number | null;
}

const marks = (ids: number[]) => ids.map(() => '?').join(',');

/** The polls of these messages, with everyone's votes (in the order they voted). */
export function pollsOf(db: Db, messageIds: number[]): Map<number, Poll> {
  const polls = new Map<number, Poll>();
  if (messageIds.length === 0) return polls;
  const rows = db
    .prepare<number[], PollRow>(`SELECT * FROM polls WHERE message_id IN (${marks(messageIds)})`)
    .all(...messageIds);
  if (rows.length === 0) return polls;
  for (const row of rows) {
    polls.set(row.message_id, {
      question: row.question,
      multiple: row.multiple === 1,
      closesAt: row.closes_at,
      closed: row.closed_at !== null,
      options: [],
    });
  }
  const ids = rows.map((r) => r.message_id);
  const options = new Map<number, Poll['options'][number]>();
  for (const row of db
    .prepare<number[], { id: number; message_id: number; text: string }>(
      `SELECT id, message_id, text FROM poll_options
       WHERE message_id IN (${marks(ids)}) ORDER BY message_id, position`,
    )
    .all(...ids)) {
    const option = { id: row.id, text: row.text, userIds: [] as number[] };
    options.set(row.id, option);
    polls.get(row.message_id)?.options.push(option);
  }
  for (const row of db
    .prepare<number[], { option_id: number; user_id: number }>(
      `SELECT v.option_id, v.user_id FROM poll_votes v
       JOIN poll_options o ON o.id = v.option_id
       WHERE o.message_id IN (${marks(ids)}) ORDER BY v.created_at, v.rowid`,
    )
    .all(...ids)) {
    options.get(row.option_id)?.userIds.push(row.user_id);
  }
  return polls;
}

export function findPoll(db: Db, messageId: number): Poll | undefined {
  return pollsOf(db, [messageId]).get(messageId);
}

export function createPoll(
  db: Db,
  messageId: number,
  input: { question: string; options: string[]; multiple: boolean; closesAt: number | null },
): void {
  db.prepare(
    'INSERT INTO polls (message_id, question, multiple, closes_at) VALUES (?, ?, ?, ?)',
  ).run(messageId, input.question, input.multiple ? 1 : 0, input.closesAt);
  const insert = db.prepare(
    'INSERT INTO poll_options (message_id, position, text) VALUES (?, ?, ?)',
  );
  input.options.forEach((text, position) => insert.run(messageId, position, text));
}

/** Replaces the user's votes in a poll. `optionIds` must be options of that poll. */
export function setVotes(db: Db, messageId: number, userId: number, optionIds: number[]): void {
  db.transaction(() => {
    db.prepare(
      `DELETE FROM poll_votes WHERE user_id = ?
       AND option_id IN (SELECT id FROM poll_options WHERE message_id = ?)`,
    ).run(userId, messageId);
    const insert = db.prepare(
      'INSERT INTO poll_votes (option_id, user_id, created_at) VALUES (?, ?, ?)',
    );
    for (const optionId of optionIds) insert.run(optionId, userId, Date.now());
  })();
}

/** False if it was already closed. */
export function closePoll(db: Db, messageId: number): boolean {
  return (
    db
      .prepare('UPDATE polls SET closed_at = ? WHERE message_id = ? AND closed_at IS NULL')
      .run(Date.now(), messageId).changes === 1
  );
}

export const requirePoll = (db: Db, messageId: number): Poll => expectRow(findPoll(db, messageId));
