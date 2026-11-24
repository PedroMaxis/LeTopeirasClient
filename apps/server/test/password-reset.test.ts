import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authResponseSchema, WsCloseCode, type PasswordResetResponse } from '@letopeiras/shared';
import { hashPassword } from '../src/lib/crypto';
import { createUser } from '../src/repo/users';
import { bearer, connect, createTestApp, PASSWORD } from './helpers';

const NEW_PASSWORD = 'a brand new password';

let t: Awaited<ReturnType<typeof createTestApp>>;
let adminToken: string;
beforeEach(async () => {
  t = await createTestApp();
  adminToken = (await t.login('admin')).token;
});
afterEach(async () => {
  vi.useRealTimers();
  await t.close();
});

const requestCode = (userId: number, token = adminToken) =>
  t.app.inject({
    method: 'POST',
    url: `/users/${userId}/password-reset`,
    headers: bearer(token),
  });

const codeFor = async (userId: number) => {
  const res = await requestCode(userId);
  expect(res.statusCode).toBe(201);
  return res.json<PasswordResetResponse>().code;
};

const reset = (code: string, password = NEW_PASSWORD) =>
  t.app.inject({ method: 'POST', url: '/auth/reset-password', payload: { code, password } });

const tryLogin = (username: string, password: string) =>
  t.app.inject({ method: 'POST', url: '/auth/login', payload: { username, password } });

describe('POST /users/:id/password-reset', () => {
  it('gives the admin a code that expires in 24 hours', async () => {
    const { user } = await t.register('maria');
    const res = await requestCode(user.id);
    expect(res.statusCode).toBe(201);
    const body = res.json<PasswordResetResponse>();
    expect(body.code).toMatch(/^[A-Z2-9]{10}$/);
    const hours = (body.expiresAt - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
  });

  it('is forbidden for members', async () => {
    const maria = await t.register('maria');
    const joao = await t.register('joao');
    expect((await requestCode(joao.user.id, maria.token)).statusCode).toBe(403);
  });

  it('answers 404 for an unknown user', async () => {
    const res = await requestCode(9999);
    expect(res.statusCode).toBe(404);
    expect(res.json().error.message).toBe('Usuário não encontrado');
  });

  it('refuses admin accounts, so one admin cannot take over another', async () => {
    const other = createUser(t.db, {
      username: 'boss',
      displayName: 'Boss',
      passwordHash: await hashPassword(PASSWORD),
      isAdmin: true,
    });
    expect((await requestCode(other.id)).statusCode).toBe(403);
  });

  it('stores only a hash of the code', async () => {
    const { user } = await t.register('maria');
    const code = await codeFor(user.id);
    const rows = t.db.prepare('SELECT * FROM password_resets').all();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(code);
  });

  it('leaves the old password and sessions working until the code is used', async () => {
    const maria = await t.register('maria');
    await codeFor(maria.user.id);
    expect((await tryLogin('maria', PASSWORD)).statusCode).toBe(200);
    const socket = await connect(t.app, maria.token);
    expect(socket.ready?.user.username).toBe('maria');
    socket.close();
  });
});

describe('POST /auth/reset-password', () => {
  it('sets the new password and logs the person in', async () => {
    const { user } = await t.register('maria');
    const res = await reset(await codeFor(user.id));
    expect(res.statusCode).toBe(200);
    const body = authResponseSchema.parse(res.json());
    expect(body.user).toMatchObject({ id: user.id, username: 'maria' });

    const socket = await connect(t.app, body.token);
    expect(socket.ready?.user.id).toBe(user.id);
    socket.close();
    expect((await tryLogin('maria', NEW_PASSWORD)).statusCode).toBe(200);
    expect((await tryLogin('maria', PASSWORD)).statusCode).toBe(401);
  });

  it('accepts the code in lowercase and with spaces around it', async () => {
    const { user } = await t.register('maria');
    const code = await codeFor(user.id);
    expect((await reset(`  ${code.toLowerCase()} `)).statusCode).toBe(200);
  });

  it('works only once', async () => {
    const { user } = await t.register('maria');
    const code = await codeFor(user.id);
    expect((await reset(code)).statusCode).toBe(200);
    const again = await reset(code, 'yet another password');
    expect(again.statusCode).toBe(400);
    expect(again.json().error.code).toBe('invalid_reset_code');
    expect((await tryLogin('maria', NEW_PASSWORD)).statusCode).toBe(200);
  });

  it('rejects an unknown code', async () => {
    const res = await reset('AAAAAAAAAA');
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('invalid_reset_code');
  });

  it('rejects an expired code', async () => {
    const { user } = await t.register('maria');
    const code = await codeFor(user.id);
    vi.useFakeTimers({ now: Date.now() + 24 * 3_600_000 + 1, toFake: ['Date'] });
    expect((await reset(code)).json().error.code).toBe('invalid_reset_code');
  });

  it('a new code replaces the previous one', async () => {
    const { user } = await t.register('maria');
    const first = await codeFor(user.id);
    const second = await codeFor(user.id);
    expect((await reset(first)).json().error.code).toBe('invalid_reset_code');
    expect((await reset(second)).statusCode).toBe(200);
  });

  it('is cancelled when the person changes the password on their own', async () => {
    const maria = await t.register('maria');
    const code = await codeFor(maria.user.id);
    const changed = await t.app.inject({
      method: 'POST',
      url: '/users/me/password',
      headers: bearer(maria.token),
      payload: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
    });
    expect(changed.statusCode).toBe(204);
    expect((await reset(code)).json().error.code).toBe('invalid_reset_code');
  });

  it("does not burn the code when the new password isn't valid", async () => {
    const { user } = await t.register('maria');
    const code = await codeFor(user.id);
    const short = await reset(code, 'short');
    expect(short.statusCode).toBe(400);
    expect(short.json().error.code).toBe('validation_error');
    expect((await reset(code)).statusCode).toBe(200);
  });

  it('logs out the devices that were connected, and nobody else', async () => {
    const maria = await t.register('maria');
    const joao = await t.register('joao');
    const mariaSocket = await connect(t.app, maria.token);
    const joaoSocket = await connect(t.app, joao.token);

    expect((await reset(await codeFor(maria.user.id))).statusCode).toBe(200);

    expect(await mariaSocket.closed).toBe(WsCloseCode.SessionRevoked);
    const stale = await t.app.inject({
      method: 'PATCH',
      url: '/users/me',
      headers: bearer(maria.token),
      payload: { displayName: 'Maria' },
    });
    expect(stale.statusCode).toBe(401);
    const other = await t.app.inject({
      method: 'PATCH',
      url: '/users/me',
      headers: bearer(joao.token),
      payload: { displayName: 'Joao' },
    });
    expect(other.statusCode).toBe(200);
    joaoSocket.close();
  });

  it('is rate limited per IP', async () => {
    for (let i = 0; i < 10; i++) expect((await reset('AAAAAAAAAA')).statusCode).toBe(400);
    expect((await reset('AAAAAAAAAA')).statusCode).toBe(429);
  });
});
