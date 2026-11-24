import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WsCloseCode, type AuthResponse, type User } from '@letopeiras/shared';
import { hashPassword } from '../src/lib/crypto';
import { createPasswordReset } from '../src/repo/password-resets';
import { createUser } from '../src/repo/users';
import { bearer, connect, createTestApp, PASSWORD } from './helpers';

let t: Awaited<ReturnType<typeof createTestApp>>;
let admin: AuthResponse;
let maria: AuthResponse;
beforeEach(async () => {
  t = await createTestApp();
  admin = await t.login('admin');
  maria = await t.register('maria');
});
afterEach(() => t.close());

const remove = (userId: number, token = admin.token) =>
  t.app.inject({ method: 'DELETE', url: `/users/${userId}`, headers: bearer(token) });

const restore = (userId: number, token = admin.token) =>
  t.app.inject({ method: 'POST', url: `/users/${userId}/restore`, headers: bearer(token) });

const tryLogin = () =>
  t.app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { username: 'maria', password: PASSWORD },
  });

describe('DELETE /users/:id', () => {
  it('logs the person out everywhere and refuses new logins', async () => {
    const socket = await connect(t.app, maria.token);
    expect((await remove(maria.user.id)).statusCode).toBe(204);

    expect(await socket.closed).toBe(WsCloseCode.SessionRevoked);
    const res = await tryLogin();
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('account_removed');
  });

  it('does not tell a removed account apart from any other without the password', async () => {
    await remove(maria.user.id);
    const res = await t.app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { username: 'maria', password: 'wrong password' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('keeps their messages and tells everyone else', async () => {
    const mariaSocket = await connect(t.app, maria.token);
    mariaSocket.send({ type: 'message.send', data: { channelId: 1, content: 'oi gente' } });
    await mariaSocket.next('message.created');
    const adminSocket = await connect(t.app, admin.token);

    await remove(maria.user.id);

    const { user } = (await adminSocket.next('user.updated')).data;
    expect(user).toMatchObject({ id: maria.user.id, disabled: true });
    const history = await t.app.inject({
      method: 'GET',
      url: '/channels/1/messages',
      headers: bearer(admin.token),
    });
    expect(history.json().messages).toMatchObject([
      { content: 'oi gente', authorId: maria.user.id },
    ]);
    adminSocket.close();
  });

  it('still lists them, marked as removed, so old messages keep their author', async () => {
    await remove(maria.user.id);
    const socket = await connect(t.app, admin.token);
    expect(socket.ready?.users.find((u) => u.id === maria.user.id)?.disabled).toBe(true);
    expect(socket.ready?.users.find((u) => u.id === admin.user.id)?.disabled).toBe(false);
    socket.close();
  });

  it('takes them out of the voice room', async () => {
    t.app.ctx.voice.join(2, maria.user.id);
    const socket = await connect(t.app, admin.token);
    await remove(maria.user.id);
    expect((await socket.next('voice.state')).data).toEqual({ channelId: 2, participants: [] });
    socket.close();
  });

  it('stops mentions from reaching them', async () => {
    await remove(maria.user.id);
    const socket = await connect(t.app, admin.token);
    socket.send({ type: 'message.send', data: { channelId: 1, content: 'cadê @maria' } });
    expect((await socket.next('message.created')).data.message.mentionIds).toEqual([]);
    socket.close();
  });

  it('cancels a password reset code', async () => {
    const { code } = createPasswordReset(t.db, maria.user.id);
    await remove(maria.user.id);
    const res = await t.app.inject({
      method: 'POST',
      url: '/auth/reset-password',
      payload: { code, password: 'a brand new password' },
    });
    expect(res.json().error.code).toBe('invalid_reset_code');
  });

  it('refuses a reset code made after the removal', async () => {
    await remove(maria.user.id);
    const asked = await t.app.inject({
      method: 'POST',
      url: `/users/${maria.user.id}/password-reset`,
      headers: bearer(admin.token),
    });
    expect(asked.statusCode).toBe(404);
    // The CLI writes straight to the database.
    const { code } = createPasswordReset(t.db, maria.user.id);
    const res = await t.app.inject({
      method: 'POST',
      url: '/auth/reset-password',
      payload: { code, password: 'a brand new password' },
    });
    expect(res.json().error.code).toBe('invalid_reset_code');
  });

  it('is only for admins, and never for an admin account', async () => {
    const joao = await t.register('joao');
    expect((await remove(joao.user.id, maria.token)).statusCode).toBe(403);
    expect((await remove(admin.user.id)).statusCode).toBe(403);
    const boss = createUser(t.db, {
      username: 'boss',
      displayName: 'Boss',
      passwordHash: await hashPassword(PASSWORD),
      isAdmin: true,
    });
    expect((await remove(boss.id)).statusCode).toBe(403);
    const unknown = await remove(9999);
    expect(unknown.json().error.message).toBe('Usuário não encontrado');
  });
});

describe('POST /users/:id/restore', () => {
  it('lets the person log in again with the same password and tags', async () => {
    const role = await t.app.inject({
      method: 'POST',
      url: '/roles',
      headers: bearer(admin.token),
      payload: { name: 'Topeira', color: '#f0782a' },
    });
    await t.app.inject({
      method: 'PUT',
      url: `/users/${maria.user.id}/roles`,
      headers: bearer(admin.token),
      payload: { roleIds: [role.json().id] },
    });
    await remove(maria.user.id);
    const socket = await connect(t.app, admin.token);

    const res = await restore(maria.user.id);
    expect(res.statusCode).toBe(200);
    expect(res.json<User>()).toMatchObject({ disabled: false, roleIds: [role.json().id] });
    expect((await socket.next('user.updated')).data.user.disabled).toBe(false);
    expect((await tryLogin()).statusCode).toBe(200);
    socket.close();
  });

  it('is only for admins', async () => {
    const joao = await t.register('joao');
    await remove(maria.user.id);
    expect((await restore(maria.user.id, joao.token)).statusCode).toBe(403);
  });
});
