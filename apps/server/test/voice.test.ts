import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { voiceTokenResponseSchema } from '@letopeiras/shared';
import { AccessToken, TokenVerifier } from 'livekit-server-sdk';
import { bearer, connect, createTestApp, testConfig } from './helpers';

const { apiKey, apiSecret } = testConfig.livekit;

let t: Awaited<ReturnType<typeof createTestApp>>;
beforeEach(async () => (t = await createTestApp()));
afterEach(() => t.close());

describe('POST /voice/token', () => {
  const requestToken = (token: string, channelId: number) =>
    t.app.inject({
      method: 'POST',
      url: '/voice/token',
      headers: bearer(token),
      payload: { channelId },
    });

  it('issues a LiveKit token for the voice room with the user as identity', async () => {
    const member = await t.register('maria');
    const res = await requestToken(member.token, 2);
    expect(res.statusCode).toBe(200);
    const body = voiceTokenResponseSchema.parse(res.json());
    expect(body.url).toBe(testConfig.livekit.url);

    const claims = await new TokenVerifier(apiKey, apiSecret).verify(body.token);
    expect(claims.sub).toBe(String(member.user.id));
    expect(claims.name).toBe(member.user.displayName);
    expect(claims.video).toMatchObject({
      room: 'voice:2',
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
    });
  });

  it('lets members publish every kind of track (the soundboard has no source of its own)', async () => {
    const member = await t.register('maria');
    const body = voiceTokenResponseSchema.parse((await requestToken(member.token, 2)).json());
    const claims = await new TokenVerifier(apiKey, apiSecret).verify(body.token);
    // A list of sources would leave the soundboard's "unknown" out.
    expect(claims.video?.canPublishSources).toBeUndefined();
  });

  it('expires within minutes, so a kept token stops working soon after losing access', async () => {
    const member = await t.register('maria');
    const body = voiceTokenResponseSchema.parse((await requestToken(member.token, 2)).json());
    const claims = await new TokenVerifier(apiKey, apiSecret).verify(body.token);
    const ttlSeconds = (claims.exp ?? 0) - (claims.nbf ?? 0);
    expect(ttlSeconds).toBeGreaterThan(0);
    expect(ttlSeconds).toBeLessThanOrEqual(10 * 60);
  });

  it('only works for existing voice channels', async () => {
    const { token } = await t.login('admin');
    expect((await requestToken(token, 1)).json().error.code).toBe('not_voice_channel');
    expect((await requestToken(token, 999)).statusCode).toBe(404);
  });

  it('requires a session', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/voice/token',
      payload: { channelId: 2 },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('POST /livekit/webhook', () => {
  const signedWebhook = async (event: object, secret = apiSecret) => {
    const body = JSON.stringify(event);
    const at = new AccessToken(apiKey, secret);
    at.sha256 = createHash('sha256').update(body).digest('base64');
    return t.app.inject({
      method: 'POST',
      url: '/livekit/webhook',
      headers: { 'content-type': 'application/webhook+json', authorization: await at.toJwt() },
      payload: body,
    });
  };
  const joined = (room: string, identity: string) => ({
    event: 'participant_joined',
    room: { name: room },
    participant: { identity },
  });

  const trackPublished = (room: string, identity: string, source: string) => ({
    event: 'track_published',
    room: { name: room },
    participant: { identity },
    track: { source },
  });

  it('tracks cameras on and off', async () => {
    const admin = await t.login('admin');
    const ws = await connect(t.app, admin.token);
    const identity = String(admin.user.id);
    await signedWebhook(joined('voice:2', identity));
    await ws.next('voice.state');
    await signedWebhook(trackPublished('voice:2', identity, 'CAMERA'));
    expect((await ws.next('voice.state')).data.participants[0]).toMatchObject({
      camera: true,
      screenSharing: false,
    });
    await signedWebhook({
      event: 'track_unpublished',
      room: { name: 'voice:2' },
      participant: { identity },
      track: { source: 'CAMERA' },
    });
    expect((await ws.next('voice.state')).data.participants[0]?.camera).toBe(false);
    ws.close();
  });

  it('shows who watches each share, ignoring ids that are not sharing in the room', async () => {
    const admin = await t.login('admin');
    const maria = await t.register('maria');
    const ws = await connect(t.app, admin.token);
    const mws = await connect(t.app, maria.token);
    await signedWebhook(joined('voice:2', String(admin.user.id)));
    await signedWebhook(joined('voice:2', String(maria.user.id)));
    await signedWebhook(trackPublished('voice:2', String(admin.user.id), 'SCREEN_SHARE'));
    // drain
    while (await ws.receives('voice.state')) continue;

    mws.send({
      type: 'voice.update',
      data: { muted: false, deafened: false, watching: [admin.user.id, 999, maria.user.id] },
    });
    const state = (await ws.next('voice.state')).data;
    const m = state.participants.find((p) => p.userId === maria.user.id);
    expect(m?.watching).toEqual([admin.user.id]);
    ws.close();
    mws.close();
  });

  it('tracks joins, screen shares and leaves, broadcasting voice.state', async () => {
    const member = await t.register('maria');
    const ws = await connect(t.app, member.token);
    const identity = String(member.user.id);
    const room = { name: 'voice:2' };

    expect((await signedWebhook(joined('voice:2', identity))).statusCode).toBe(200);
    expect((await ws.next('voice.state')).data).toEqual({
      channelId: 2,
      participants: [
        {
          userId: member.user.id,
          muted: false,
          deafened: false,
          screenSharing: false,
          camera: false,
          watching: [],
        },
      ],
    });

    await signedWebhook({
      event: 'track_published',
      room,
      participant: { identity },
      track: { source: 'SCREEN_SHARE' },
    });
    expect((await ws.next('voice.state')).data.participants[0]?.screenSharing).toBe(true);

    ws.send({ type: 'voice.update', data: { muted: true, deafened: false } });
    expect((await ws.next('voice.state')).data.participants[0]?.muted).toBe(true);

    await signedWebhook({ event: 'participant_left', room, participant: { identity } });
    expect((await ws.next('voice.state')).data.participants).toEqual([]);
    ws.close();
  });

  it('ignores rooms and identities that are not ours', async () => {
    const member = await t.register('maria');
    const ws = await connect(t.app, member.token);
    // #geral is a text channel, 999 is not a user, "other" is not a voice room.
    await signedWebhook(joined('voice:1', String(member.user.id)));
    await signedWebhook(joined('voice:2', '999'));
    await signedWebhook(joined('other', String(member.user.id)));
    expect(await ws.receives('voice.state')).toBe(false);
    expect(t.app.ctx.voice.all()).toEqual([]);
    ws.close();
  });

  it('drops joins and screen shares from people without access to the channel', async () => {
    const member = await t.register('maria');
    const { token: adminToken } = await t.login('admin');
    const ws = await connect(t.app, adminToken);
    // Private with no tags: only admins may be in it.
    const res = await t.app.inject({
      method: 'PATCH',
      url: '/channels/2',
      headers: bearer(adminToken),
      payload: { isPrivate: true },
    });
    expect(res.statusCode).toBe(200);

    const identity = String(member.user.id);
    expect((await signedWebhook(joined('voice:2', identity))).statusCode).toBe(200);
    await signedWebhook({
      event: 'track_published',
      room: { name: 'voice:2' },
      participant: { identity },
      track: { source: 'SCREEN_SHARE' },
    });
    expect(await ws.receives('voice.state')).toBe(false);
    expect(t.app.ctx.voice.all()).toEqual([]);

    // The admin still gets in.
    await signedWebhook(joined('voice:2', String(t.admin.id)));
    expect((await ws.next('voice.state')).data.participants.map((p) => p.userId)).toEqual([
      t.admin.id,
    ]);
    ws.close();
  });

  it('rejects unsigned or wrongly signed webhooks', async () => {
    const event = joined('voice:2', String(t.admin.id));
    const wrongSecret = await signedWebhook(event, 'wrong-secret-that-is-long-enough-for-hs256');
    expect(wrongSecret.statusCode).toBe(401);
    const unsigned = await t.app.inject({
      method: 'POST',
      url: '/livekit/webhook',
      headers: { 'content-type': 'application/webhook+json' },
      payload: JSON.stringify(event),
    });
    expect(unsigned.statusCode).toBe(401);
    expect(t.app.ctx.voice.all()).toEqual([]);
  });
});
