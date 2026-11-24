// Creates a one-time password reset code, for any account (the only way for an admin's own).
// Usage: pnpm --filter @letopeiras/server reset-password <username>
import { usernameSchema } from '@letopeiras/shared';
import { DEFAULT_DATABASE_PATH } from '../config';
import { openDatabase } from '../db';
import { createPasswordReset } from '../repo/password-resets';
import { findUserByUsername } from '../repo/users';

const username = usernameSchema.safeParse(process.argv[2]);
if (!username.success) {
  console.error('Usage: reset-password <username>');
  process.exit(1);
}

const db = openDatabase(process.env.DATABASE_PATH ?? DEFAULT_DATABASE_PATH);
const user = findUserByUsername(db, username.data);
if (!user || user.disabled) {
  console.error(`User "${username.data}" ${user ? 'was removed' : "doesn't exist"}`);
  process.exit(1);
}

const { code, expiresAt } = createPasswordReset(db, user.id);
db.close();

console.log(`Reset code for ${user.username} (${user.displayName}): ${code}`);
console.log(`Valid until ${new Date(expiresAt).toISOString()}, once.`);
console.log('Enter it in the app: login screen, "Esqueci minha senha".');
