import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LIMITS, type AuthResponse, type Message } from '@letopeiras/shared';
import { createMessage } from '../src/repo/messages';
import { bearer, connect, createTestApp, type TestSocket } from './helpers';

let t: Awaited<ReturnType<typeof createTestApp>>;
let maria: AuthResponse;
let socket: TestSocket;
beforeEach(async () => {
  t = await createTestApp();
  maria = await t.register('maria');
  socket = await connect(t.app, maria.token);
});
afterEach(async () => {
  socket.close();
  await t.close();
});

const post = (content: string, channelId = 1) =>
  createMessage(t.db, { channelId, authorId: t.admin.id, content });

const pin = async (messageId: number): Promise<Message> => {
  socket.send({ type: 'message.pin', data: { messageId } });
  return (await socket.next('message.updated')).data.message;
};

const pins = async (channelId = 1, token = maria.token) => {
  const res = await t.app.inject({
    method: 'GET',
    url: `/channels/${channelId}/pins`,
    headers: bearer(token),
  });
  return { status: res.statusCode, messages: res.json<{ messages: Message[] }>().messages };
};

describe('pinned messages', () => {
  it('starts with nothing pinned', async () => {
    expect(post('oi').pinnedAt).toBeNull();
    expect((await pins()).messages).toEqual([]);
  });

  it('anyone who sees the channel can pin, and everyone is told', async () => {
    const admin = await connect(t.app, (await t.login('admin')).token);
    const message = post('o link do mapa');

    const before = Date.now();
    const pinned = await pin(message.id);

    expect(pinned).toMatchObject({ id: message.id, content: 'o link do mapa', editedAt: null });
    expect(pinned.pinnedAt).toBeGreaterThanOrEqual(before);
    expect((await admin.next('message.updated')).data.message.id).toBe(message.id);
    admin.close();
  });

  it('lists the newest pin first, whatever the order of the messages', async () => {
    const first = post('primeira');
    const second = post('segunda');
    await pin(second.id);
    await new Promise((r) => setTimeout(r, 5));
    await pin(first.id);
    expect((await pins()).messages.map((m) => m.content)).toEqual(['primeira', 'segunda']);
  });

  it('only lists the pins of that channel', async () => {
    t.db
      .prepare(
        `INSERT INTO channels (name, type, position, created_at) VALUES ('outro', 'text', 9, 0)`,
      )
      .run();
    await pin(post('outro canal', 3).id);
    expect((await pins(1)).messages).toEqual([]);
    expect((await pins(3)).messages).toHaveLength(1);
  });

  it('unpins', async () => {
    const message = post('oi');
    await pin(message.id);
    socket.send({ type: 'message.unpin', data: { messageId: message.id } });
    expect((await socket.next('message.updated')).data.message.pinnedAt).toBeNull();
    expect((await pins()).messages).toEqual([]);
  });

  it('says nothing when the message is already in that state', async () => {
    const message = post('oi');
    socket.send({ type: 'message.unpin', data: { messageId: message.id } });
    expect(await socket.receives('message.updated')).toBe(false);
    const { pinnedAt } = await pin(message.id);
    socket.send({ type: 'message.pin', data: { messageId: message.id } });
    expect(await socket.receives('message.updated')).toBe(false);
    expect((await pins()).messages[0]?.pinnedAt).toBe(pinnedAt);
  });

  it('keeps the reactions of the message it announces', async () => {
    const message = post('oi');
    socket.send({ type: 'reaction.add', data: { messageId: message.id, emoji: '👍' } });
    await socket.next('message.reactions');
    expect((await pin(message.id)).reactions).toEqual([{ emoji: '👍', userIds: [maria.user.id] }]);
  });

  it(`stops at ${LIMITS.pinsPerChannel} per channel`, async () => {
    const ids = Array.from({ length: LIMITS.pinsPerChannel + 1 }, (_, i) => post(`m${i}`).id);
    const last = ids.pop() as number;
    t.db.prepare(`UPDATE messages SET pinned_at = 1 WHERE id IN (${ids.join(',')})`).run();
    socket.send({ type: 'message.pin', data: { messageId: last } });
    expect((await socket.next('error')).data).toMatchObject({
      code: 'too_many_pins',
      ref: 'message.pin',
    });
  });

  it('is hidden from people without access to a private channel', async () => {
    t.db
      .prepare(
        `INSERT INTO channels (name, type, position, is_private, created_at)
         VALUES ('segredo', 'text', 9, 1, 0)`,
      )
      .run();
    const message = post('segredo', 3);
    socket.send({ type: 'message.pin', data: { messageId: message.id } });
    expect((await socket.next('error')).data.code).toBe('forbidden');
    expect((await pins(3)).status).toBe(403);
  });

  it('goes away with the message', async () => {
    const message = post('oi');
    await pin(message.id);
    const admin = await connect(t.app, (await t.login('admin')).token);
    admin.send({ type: 'message.delete', data: { messageId: message.id } });
    await socket.next('message.deleted');
    expect((await pins()).messages).toEqual([]);
    admin.close();
  });
});
