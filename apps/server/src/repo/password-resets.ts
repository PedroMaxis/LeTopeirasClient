import type { Db } from '../db';
import { generateInviteCode, hashToken } from '../lib/crypto';

export interface PasswordReset {
  code: string;
  expiresAt: number;
}

export const PASSWORD_RESET_TTL_MS = 24 * 60 * 60 * 1000;

/** Creates the user's reset code (shown once), replacing any previous one. */
export function createPasswordReset(db: Db, userId: number): PasswordReset {
  const reset = { code: generateInviteCode(), expiresAt: Date.now() + PASSWORD_RESET_TTL_MS };
  db.prepare(
    `INSERT INTO password_resets (user_id, code_hash, expires_at) VALUES (?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE
       SET code_hash = excluded.code_hash, expires_at = excluded.expires_at`,
  ).run(userId, hashToken(reset.code), reset.expiresAt);
  return reset;
}

/** Uses up a valid code and returns whose it was; undefined if it is unknown or expired. */
export function consumePasswordReset(db: Db, code: string): number | undefined {
  return db
    .prepare<[string, number], { user_id: number }>(
      'DELETE FROM password_resets WHERE code_hash = ? AND expires_at > ? RETURNING user_id',
    )
    .get(hashToken(code.toUpperCase()), Date.now())?.user_id;
}

export function deletePasswordReset(db: Db, userId: number): void {
  db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(userId);
}
