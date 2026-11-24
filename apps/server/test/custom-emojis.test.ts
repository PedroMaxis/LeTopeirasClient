import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LIMITS, type AuthResponse, type CustomEmoji } from '@letopeiras/shared';
import { bearer, connect, createTestApp, multipartFile } from './helpers';

let t: Awaited<ReturnType<typeof createTestApp>>;
let maria: AuthResponse;
beforeEach(async () => {
  t = await createTestApp();
  maria = await t.register('maria');
});
afterEach(() => t.close());

const png = (width = 300, height = 200) =>
  sharp({ create: { width, height, channels: 4, background: { r: 200, g: 80, b: 20, alpha: 1 } } })
    .png()
    .toBuffer();

const upload = async (
  name: string,
  {
    kind = 'emoji',
    token = maria.token,
    data,
  }: { kind?: string; token?: string; data?: Buffer } = {},
) => {
  const { payload, headers } = multipartFile(data ?? (await png()));
  return t.app.inject({
    method: 'POST',
    url: `/emojis?${new URLSearchParams({ name, kind })}`,
    headers: { ...headers, ...bearer(token) },
    payload,
  });
};

const remove = (id: number, token: string) =>
  t.app.inject({ method: 'DELETE', url: `/emojis/${id}`, headers: bearer(token) });

const storedFiles = () =>
  readdirSync(t.uploadsDir, { recursive: true }).filter((f) => String(f).endsWith('.webp'));

describe('POST /emojis', () => {
  it('stores the image and tells everyone', async () => {
    const admin = await connect(t.app, (await t.login('admin')).token);
    const res = await upload('Topeira_1');
    expect(res.statusCode).toBe(201);
    const emoji = res.json<CustomEmoji>();
    expect(emoji).toMatchObject({ name: 'topeira_1', kind: 'emoji', createdBy: maria.user.id });
    expect((await admin.next('emoji.created')).data.emoji).toEqual(emoji);

    const file = await t.app.inject({ method: 'GET', url: emoji.url });
    const meta = await sharp(file.rawPayload).metadata();
    expect(meta.format).toBe('webp');
    admin.close();
  });

  it('fits emojis in 128 px and stickers in 320 px, keeping the shape', async () => {
    const size = async (kind: string) => {
      const { url } = (await upload(`x_${kind}`, { kind })).json<CustomEmoji>();
      const { width, height } = await sharp(
        (await t.app.inject({ method: 'GET', url })).rawPayload,
      ).metadata();
      return [width, height];
    };
    expect(await size('emoji')).toEqual([128, 85]);
    expect(await size('sticker')).toEqual([300, 200]);
  });

  it('keeps animations', async () => {
    const frames = await Promise.all(
      ['#f00', '#0f0', '#00f'].map((background) =>
        sharp({ create: { width: 40, height: 40, channels: 3, background } })
          .png()
          .toBuffer(),
      ),
    );
    const gif = await sharp(frames, { join: { animated: true } })
      .gif()
      .toBuffer();
    const { url } = (await upload('danca', { data: gif })).json<CustomEmoji>();
    const meta = await sharp((await t.app.inject({ method: 'GET', url })).rawPayload).metadata();
    expect(meta.pages).toBe(3);
  });

  it('comes with ready', async () => {
    const emoji = (await upload('topeira')).json<CustomEmoji>();
    const socket = await connect(t.app, maria.token);
    expect(socket.ready?.emojis).toEqual([emoji]);
    socket.close();
  });

  it('refuses a name that is taken, also by a sticker', async () => {
    await upload('topeira', { kind: 'sticker' });
    const res = await upload('TOPEIRA');
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('emoji_name_taken');
  });

  it.each(['a', 'com espaço', 'tem-traço', 'x'.repeat(33), ''])(
    'refuses the name %j',
    async (n) => {
      const res = await upload(n);
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('validation_error');
    },
  );

  it('refuses what is not an image, storing nothing', async () => {
    const res = await upload('topeira', { data: Buffer.from('not an image') });
    expect(res.json().error.code).toBe('invalid_image');
    expect(existsSync(t.uploadsDir) ? storedFiles() : []).toEqual([]);
  });

  it(`stops at ${LIMITS.customEmojis} emojis (stickers are counted apart)`, async () => {
    const insert = t.db.prepare(
      `INSERT INTO custom_emojis (name, kind, hash, created_by, created_at)
       VALUES (?, 'emoji', 'x', NULL, 0)`,
    );
    for (let i = 0; i < LIMITS.customEmojis; i++) insert.run(`e${i}`);
    expect((await upload('mais_um')).json().error.code).toBe('too_many_emojis');
    expect((await upload('mais_um', { kind: 'sticker' })).statusCode).toBe(201);
  });

  it('needs a login', async () => {
    expect((await upload('topeira', { token: 'nope' })).statusCode).toBe(401);
  });
});

describe('DELETE /emojis/:id', () => {
  it('is for whoever made it, or an admin', async () => {
    const joao = await t.register('joao');
    const first = (await upload('um')).json<CustomEmoji>();
    const second = (await upload('dois')).json<CustomEmoji>();
    expect((await remove(first.id, joao.token)).statusCode).toBe(403);
    expect((await remove(first.id, maria.token)).statusCode).toBe(204);
    expect((await remove(second.id, (await t.login('admin')).token)).statusCode).toBe(204);
    expect((await remove(second.id, maria.token)).statusCode).toBe(404);
  });

  it('tells everyone and removes the file', async () => {
    const socket = await connect(t.app, maria.token);
    const emoji = (await upload('um')).json<CustomEmoji>();
    expect(storedFiles()).toHaveLength(1);
    await remove(emoji.id, maria.token);
    expect((await socket.next('emoji.deleted')).data).toEqual({ emojiId: emoji.id });
    expect(storedFiles()).toEqual([]);
    socket.close();
  });

  it('keeps a file another emoji uses', async () => {
    const data = await png();
    const first = (await upload('um', { data })).json<CustomEmoji>();
    await upload('dois', { data });
    await remove(first.id, maria.token);
    expect(storedFiles()).toHaveLength(1);
  });
});

describe('files', () => {
  it('the sweep keeps the files of emojis', async () => {
    const { url } = (await upload('um')).json<CustomEmoji>();
    await t.app.ctx.files.sweep(t.db, Date.now() + 10 * 60 * 60 * 1000);
    expect(existsSync(join(t.uploadsDir, url.slice(7, 9), url.slice(7)))).toBe(true);
  });
});

describe('reactions', () => {
  const reactWith = async (emoji: string) => {
    const socket = await connect(t.app, maria.token);
    socket.send({ type: 'message.send', data: { channelId: 1, content: 'oi' } });
    const { id } = (await socket.next('message.created')).data.message;
    socket.send({ type: 'reaction.add', data: { messageId: id, emoji } });
    return { socket, id };
  };

  it('accept a custom emoji', async () => {
    await upload('topeira');
    const { socket } = await reactWith(':topeira:');
    expect((await socket.next('message.reactions')).data.reactions).toEqual([
      { emoji: ':topeira:', userIds: [maria.user.id] },
    ]);
    socket.close();
  });

  it('accept the longest name', async () => {
    const name = 'x'.repeat(32);
    await upload(name);
    const { socket } = await reactWith(`:${name}:`);
    expect((await socket.next('message.reactions')).data.reactions).toHaveLength(1);
    socket.close();
  });

  it('refuse stickers and names nobody added', async () => {
    await upload('figurinha', { kind: 'sticker' });
    for (const emoji of [':figurinha:', ':nada:']) {
      const { socket } = await reactWith(emoji);
      expect((await socket.next('error')).data.code).toBe('invalid_emoji');
      socket.close();
    }
  });

  it('can be taken back after the emoji was deleted', async () => {
    const emoji = (await upload('topeira')).json<CustomEmoji>();
    const { socket, id } = await reactWith(':topeira:');
    await socket.next('message.reactions');
    await remove(emoji.id, maria.token);
    socket.send({ type: 'reaction.remove', data: { messageId: id, emoji: ':topeira:' } });
    expect((await socket.next('message.reactions')).data.reactions).toEqual([]);
    socket.close();
  });
});
