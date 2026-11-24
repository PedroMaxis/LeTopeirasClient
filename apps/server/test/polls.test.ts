import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthResponse, Message, Poll } from '@letopeiras/shared';
import { bearer, connect, createTestApp, type TestSocket } from './helpers';

let t: Awaited<ReturnType<typeof createTestApp>>;
let maria: AuthResponse;
let joao: AuthResponse;
let socket: TestSocket;
let other: TestSocket;
beforeEach(async () => {
  t = await createTestApp();
  maria = await t.register('maria');
  joao = await t.register('joao');
  socket = await connect(t.app, maria.token);
  other = await connect(t.app, joao.token);
});
afterEach(async () => {
  vi.useRealTimers();
  socket.close();
  other.close();
  await t.close();
});

const defaults = {
  channelId: 1,
  question: 'Que jogo hoje?',
  options: ['Valorant', 'Minecraft', 'Dormir'],
  multiple: false,
  durationHours: null as number | null,
};

const create = async (
  overrides: Partial<typeof defaults> = {},
): Promise<Message & { poll: Poll }> => {
  socket.send({ type: 'poll.create', data: { ...defaults, ...overrides } });
  return (await socket.next('message.created')).data.message as Message & { poll: Poll };
};

const vote = async (by: TestSocket, message: Message, optionIds: number[]): Promise<Poll> => {
  by.send({ type: 'poll.vote', data: { messageId: message.id, optionIds } });
  return (await by.next('message.poll')).data.poll;
};

const votes = (poll: Poll) => poll.options.map((o) => o.userIds);
const optionIds = (message: { poll: Poll }) => message.poll.options.map((o) => o.id);

describe('poll.create', () => {
  it('is a message everyone in the channel gets', async () => {
    const message = await create();
    expect(message).toMatchObject({ authorId: maria.user.id, channelId: 1 });
    expect(message.poll).toMatchObject({
      question: 'Que jogo hoje?',
      multiple: false,
      closesAt: null,
      closed: false,
    });
    expect(message.poll.options.map((o) => o.text)).toEqual(defaults.options);
    expect(votes(message.poll)).toEqual([[], [], []]);
    expect((await other.next('message.created')).data.message).toEqual(message);
  });

  it('keeps the question as text, for search, notifications and older apps', async () => {
    const message = await create();
    expect(message.content).toBe('📊 Que jogo hoje?');
    const res = await t.app.inject({
      method: 'GET',
      url: '/search?q=jogo',
      headers: bearer(joao.token),
    });
    expect(res.json().messages[0].poll.question).toBe('Que jogo hoje?');
  });

  it('comes with the history', async () => {
    const message = await create();
    await vote(other, message, [optionIds(message)[1] as number]);
    const res = await t.app.inject({
      method: 'GET',
      url: '/channels/1/messages',
      headers: bearer(maria.token),
    });
    expect(votes(res.json().messages[0].poll)).toEqual([[], [joao.user.id], []]);
  });

  it('ordinary messages have no poll', async () => {
    socket.send({ type: 'message.send', data: { channelId: 1, content: 'oi' } });
    expect((await socket.next('message.created')).data.message.poll).toBeNull();
  });

  it.each([
    ['one option', { options: ['só uma'] }],
    ['eleven options', { options: Array.from({ length: 11 }, (_, i) => `o${i}`) }],
    ['an empty option', { options: ['a', '  '] }],
    ['no question', { question: ' ' }],
    ['a huge question', { question: 'x'.repeat(201) }],
    ['a huge duration', { durationHours: 24 * 31 }],
  ])('refuses %s', async (_name, overrides) => {
    socket.send({ type: 'poll.create', data: { ...defaults, ...overrides } });
    expect((await socket.next('error')).data).toMatchObject({
      code: 'invalid_message',
      ref: 'poll.create',
    });
  });

  it('refuses repeated options', async () => {
    socket.send({ type: 'poll.create', data: { ...defaults, options: ['Sim', ' sim '] } });
    expect((await socket.next('error')).data.code).toBe('repeated_option');
  });

  it('refuses a channel they cannot open', async () => {
    t.db
      .prepare(
        `INSERT INTO channels (name, type, position, is_private, created_at)
         VALUES ('segredo', 'text', 9, 1, 0)`,
      )
      .run();
    socket.send({ type: 'poll.create', data: { ...defaults, channelId: 3 } });
    expect((await socket.next('error')).data.code).toBe('forbidden');
  });
});

describe('poll.vote', () => {
  it('counts one vote per person and tells everyone', async () => {
    const message = await create();
    const [a, b] = optionIds(message) as [number, number];
    expect(votes(await vote(socket, message, [a]))).toEqual([[maria.user.id], [], []]);
    const seen = await other.next('message.poll');
    expect(seen.data).toMatchObject({ channelId: 1, messageId: message.id });
    expect(votes(await vote(other, message, [b]))).toEqual([[maria.user.id], [joao.user.id], []]);
  });

  it('changes and takes back a vote', async () => {
    const message = await create();
    const [a, b] = optionIds(message) as [number, number];
    await vote(socket, message, [a]);
    expect(votes(await vote(socket, message, [b]))).toEqual([[], [maria.user.id], []]);
    expect(votes(await vote(socket, message, []))).toEqual([[], [], []]);
  });

  it('refuses more than one option unless the poll allows it', async () => {
    const single = await create();
    const ids = optionIds(single);
    socket.send({
      type: 'poll.vote',
      data: { messageId: single.id, optionIds: ids.slice(0, 2) },
    });
    expect((await socket.next('error')).data.code).toBe('single_choice');

    const multiple = await create({ multiple: true });
    const poll = await vote(socket, multiple, optionIds(multiple).slice(0, 2));
    expect(votes(poll)).toEqual([[maria.user.id], [maria.user.id], []]);
  });

  it('refuses an option of another poll', async () => {
    const first = await create();
    const second = await create();
    socket.send({
      type: 'poll.vote',
      data: { messageId: first.id, optionIds: [optionIds(second)[0]] },
    });
    expect((await socket.next('error')).data.code).toBe('unknown_option');
  });

  it('refuses a message without a poll', async () => {
    socket.send({ type: 'message.send', data: { channelId: 1, content: 'oi' } });
    const { id } = (await socket.next('message.created')).data.message;
    socket.send({ type: 'poll.vote', data: { messageId: id, optionIds: [] } });
    expect((await socket.next('error')).data.code).toBe('not_found');
  });

  it('says nothing when the vote is the same', async () => {
    const message = await create();
    const [a] = optionIds(message) as [number];
    await vote(socket, message, [a]);
    socket.send({ type: 'poll.vote', data: { messageId: message.id, optionIds: [a, a] } });
    expect(await socket.receives('message.poll')).toBe(false);
  });

  it('stops when the time is up', async () => {
    const message = await create({ durationHours: 1 });
    const [a] = optionIds(message) as [number];
    expect((message.poll.closesAt ?? 0) - message.createdAt).toBe(3_600_000);
    await vote(socket, message, [a]);
    vi.useFakeTimers({ now: Date.now() + 3_600_001, toFake: ['Date'] });
    other.send({ type: 'poll.vote', data: { messageId: message.id, optionIds: [a] } });
    expect((await other.next('error')).data.code).toBe('poll_closed');
  });
});

describe('poll.close', () => {
  it('is for the author, who then gets no more votes in', async () => {
    const message = await create();
    other.send({ type: 'poll.close', data: { messageId: message.id } });
    expect((await other.next('error')).data.code).toBe('forbidden');

    socket.send({ type: 'poll.close', data: { messageId: message.id } });
    expect((await other.next('message.poll')).data.poll.closed).toBe(true);
    other.send({
      type: 'poll.vote',
      data: { messageId: message.id, optionIds: [optionIds(message)[0]] },
    });
    expect((await other.next('error')).data.code).toBe('poll_closed');
  });

  it('is also for an admin', async () => {
    const message = await create();
    const admin = await connect(t.app, (await t.login('admin')).token);
    admin.send({ type: 'poll.close', data: { messageId: message.id } });
    expect((await admin.next('message.poll')).data.poll.closed).toBe(true);
    admin.close();
  });
});

describe('the poll message', () => {
  it('cannot be edited', async () => {
    const message = await create();
    socket.send({ type: 'message.edit', data: { messageId: message.id, content: 'outra' } });
    expect((await socket.next('error')).data.code).toBe('forbidden');
  });

  it('takes its options and votes when deleted', async () => {
    const message = await create();
    await vote(other, message, [optionIds(message)[0] as number]);
    socket.send({ type: 'message.delete', data: { messageId: message.id } });
    await socket.next('message.deleted');
    for (const table of ['polls', 'poll_options', 'poll_votes']) {
      expect(t.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
  });

  it('keeps its votes when pinned', async () => {
    const message = await create();
    await vote(other, message, [optionIds(message)[0] as number]);
    socket.send({ type: 'message.pin', data: { messageId: message.id } });
    const pinned = (await socket.next('message.updated')).data.message;
    expect(votes(pinned.poll as Poll)).toEqual([[joao.user.id], [], []]);
  });
});
