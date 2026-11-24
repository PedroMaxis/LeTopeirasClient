import type { CustomEmoji } from '@letopeiras/shared';
import { expectRow, type Db } from '../db';

interface CustomEmojiRow {
  id: number;
  name: string;
  kind: CustomEmoji['kind'];
  hash: string;
  created_by: number | null;
}

const toCustomEmoji = (row: CustomEmojiRow): CustomEmoji => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  url: `/files/${row.hash}.webp`,
  createdBy: row.created_by,
});

export function createCustomEmoji(
  db: Db,
  input: { name: string; kind: CustomEmoji['kind']; hash: string; createdBy: number },
): CustomEmoji {
  const row = db
    .prepare<[string, string, string, number, number], CustomEmojiRow>(
      `INSERT INTO custom_emojis (name, kind, hash, created_by, created_at)
       VALUES (?, ?, ?, ?, ?) RETURNING *`,
    )
    .get(input.name, input.kind, input.hash, input.createdBy, Date.now());
  return toCustomEmoji(expectRow(row));
}

export function listCustomEmojis(db: Db): CustomEmoji[] {
  return db
    .prepare<[], CustomEmojiRow>('SELECT * FROM custom_emojis ORDER BY name')
    .all()
    .map(toCustomEmoji);
}

export function findCustomEmoji(db: Db, id: number): CustomEmoji | undefined {
  const row = db
    .prepare<[number], CustomEmojiRow>('SELECT * FROM custom_emojis WHERE id = ?')
    .get(id);
  return row && toCustomEmoji(row);
}

export function findCustomEmojiByName(db: Db, name: string): CustomEmoji | undefined {
  const row = db
    .prepare<[string], CustomEmojiRow>('SELECT * FROM custom_emojis WHERE name = ?')
    .get(name);
  return row && toCustomEmoji(row);
}

export function countCustomEmojis(db: Db, kind: CustomEmoji['kind']): number {
  return expectRow(
    db
      .prepare<[string], { n: number }>('SELECT COUNT(*) AS n FROM custom_emojis WHERE kind = ?')
      .get(kind),
  ).n;
}

export function deleteCustomEmoji(db: Db, id: number): void {
  db.prepare('DELETE FROM custom_emojis WHERE id = ?').run(id);
}
