// WebSocket protocol. Every frame is JSON: { type, data }.
import { z } from 'zod';
import { LIMITS } from './constants';
import {
  categorySchema,
  channelSchema,
  customEmojiSchema,
  idSchema,
  messageSchema,
  musicChannelStateSchema,
  pollSchema,
  presenceStatusSchema,
  reactionSchema,
  readStateSchema,
  roleSchema,
  userSchema,
  voiceChannelStateSchema,
} from './entities';

const messageContentSchema = z.string().trim().min(1).max(LIMITS.messageMax);
// Sending may have no text when images are attached (checked by the server).
const sentContentSchema = z.string().trim().max(LIMITS.messageMax);
// An emoji, or a custom one as `:name:`.
const reactionEmojiSchema = z.string().max(LIMITS.customEmojiNameMax + 2);

// ---------------------------------------------------------------------------
// Client → server

export const clientEventSchema = z.discriminatedUnion('type', [
  /** Must be the first frame after connecting. */
  z.object({ type: z.literal('auth'), data: z.object({ token: z.string().min(1).max(256) }) }),
  z.object({
    type: z.literal('message.send'),
    data: z.object({
      channelId: idSchema,
      content: sentContentSchema,
      /** Echoed back in message.created so the sender can match its optimistic copy. */
      nonce: z.string().max(64).optional(),
      /** Answering a message of the same channel. */
      replyToId: idSchema.optional(),
      /** Whether the reply mentions the original author (default true, like Discord). */
      replyPing: z.boolean().optional(),
      /** Uploads (POST /uploads) to send with it, in order. */
      attachmentIds: z.array(idSchema).max(LIMITS.attachmentsPerMessage).optional(),
    }),
  }),
  z.object({
    type: z.literal('reaction.add'),
    data: z.object({ messageId: idSchema, emoji: reactionEmojiSchema }),
  }),
  z.object({
    type: z.literal('reaction.remove'),
    data: z.object({ messageId: idSchema, emoji: reactionEmojiSchema }),
  }),
  z.object({
    type: z.literal('message.edit'),
    data: z.object({ messageId: idSchema, content: messageContentSchema }),
  }),
  z.object({ type: z.literal('message.delete'), data: z.object({ messageId: idSchema }) }),
  /** Answered with `message.updated` to everyone who sees the channel. */
  z.object({ type: z.literal('message.pin'), data: z.object({ messageId: idSchema }) }),
  z.object({ type: z.literal('message.unpin'), data: z.object({ messageId: idSchema }) }),
  /** Answered with `message.created` (no nonce: polls have no optimistic copy). */
  z.object({
    type: z.literal('poll.create'),
    data: z.object({
      channelId: idSchema,
      question: z.string().trim().min(1).max(LIMITS.pollQuestionMax),
      options: z
        .array(z.string().trim().min(1).max(LIMITS.pollOptionMax))
        .min(LIMITS.pollOptionsMin)
        .max(LIMITS.pollOptionsMax),
      multiple: z.boolean(),
      /** null = until closed by hand. */
      durationHours: z.number().int().min(1).max(LIMITS.pollMaxHours).nullable(),
    }),
  }),
  /** All the options voted for (replaces the previous vote; empty takes it back). */
  z.object({
    type: z.literal('poll.vote'),
    data: z.object({
      messageId: idSchema,
      optionIds: z.array(idSchema).max(LIMITS.pollOptionsMax),
    }),
  }),
  z.object({ type: z.literal('poll.close'), data: z.object({ messageId: idSchema }) }),
  z.object({ type: z.literal('typing.start'), data: z.object({ channelId: idSchema }) }),
  z.object({
    type: z.literal('channel.read'),
    data: z.object({ channelId: idSchema, messageId: idSchema }),
  }),
  /** "Ausente" after a while without input on the PC, "online" when back. */
  z.object({
    type: z.literal('presence.update'),
    data: z.object({ status: z.enum(['online', 'idle']) }),
  }),
  /** Self mute/deafen; LiveKit doesn't know about deafen, so the client reports both. */
  z.object({
    type: z.literal('voice.update'),
    data: z.object({
      muted: z.boolean(),
      deafened: z.boolean(),
      watching: z.array(idSchema).max(50).optional(),
    }),
  }),
  // "Ouvir junto": anyone in the voice room controls its music.
  z.object({
    type: z.literal('music.add'),
    data: z.object({ channelId: idSchema, videoId: z.string().regex(/^[\w-]{6,20}$/) }),
  }),
  z.object({
    type: z.literal('music.remove'),
    data: z.object({ channelId: idSchema, trackId: idSchema }),
  }),
  z.object({ type: z.literal('music.play'), data: z.object({ channelId: idSchema }) }),
  z.object({ type: z.literal('music.pause'), data: z.object({ channelId: idSchema }) }),
  z.object({
    type: z.literal('music.seek'),
    data: z.object({ channelId: idSchema, positionMs: z.number().int().nonnegative() }),
  }),
  z.object({ type: z.literal('music.skip'), data: z.object({ channelId: idSchema }) }),
  z.object({ type: z.literal('music.clear'), data: z.object({ channelId: idSchema }) }),
  /** The player reached the end of `trackId` (the server ignores it when too early). */
  z.object({
    type: z.literal('music.ended'),
    data: z.object({ channelId: idSchema, trackId: idSchema }),
  }),
  /** The player could not play `trackId` (embedding blocked, removed…). */
  z.object({
    type: z.literal('music.failed'),
    data: z.object({ channelId: idSchema, trackId: idSchema }),
  }),
]);
export type ClientEvent = z.infer<typeof clientEventSchema>;
export type ClientEventInput = z.input<typeof clientEventSchema>;
export type ClientEventType = ClientEvent['type'];

// ---------------------------------------------------------------------------
// Server → client

export const readyEventDataSchema = z.object({
  user: userSchema,
  users: z.array(userSchema),
  channels: z.array(channelSchema),
  categories: z.array(categorySchema),
  roles: z.array(roleSchema),
  /** Users currently connected (anyone missing is offline). */
  presence: z.array(z.object({ userId: idSchema, status: z.enum(['online', 'idle']) })),
  voiceStates: z.array(voiceChannelStateSchema),
  readStates: z.array(readStateSchema),
  /** Unread messages that mention you, per channel (channels with none are left out). */
  mentions: z.array(z.object({ channelId: idSchema, count: z.number().int().positive() })),
  /** Music playing in the voice rooms (rooms with nothing are left out). */
  music: z.array(musicChannelStateSchema).default([]),
  /** The group's own emojis and stickers, by name. */
  emojis: z.array(customEmojiSchema).default([]),
});
export type ReadyEventData = z.infer<typeof readyEventDataSchema>;

export const serverEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready'), data: readyEventDataSchema }),
  z.object({
    type: z.literal('message.created'),
    data: z.object({ message: messageSchema, nonce: z.string().optional() }),
  }),
  z.object({ type: z.literal('message.updated'), data: z.object({ message: messageSchema }) }),
  z.object({
    type: z.literal('message.deleted'),
    data: z.object({ channelId: idSchema, messageId: idSchema }),
  }),
  /** A message's reactions changed (the whole list, in order). */
  z.object({
    type: z.literal('message.reactions'),
    data: z.object({
      channelId: idSchema,
      messageId: idSchema,
      reactions: z.array(reactionSchema),
    }),
  }),
  /** Someone voted, or the poll was closed. */
  z.object({
    type: z.literal('message.poll'),
    data: z.object({ channelId: idSchema, messageId: idSchema, poll: pollSchema }),
  }),
  z.object({
    type: z.literal('presence.updated'),
    data: z.object({ userId: idSchema, status: presenceStatusSchema }),
  }),
  z.object({
    type: z.literal('typing'),
    data: z.object({ channelId: idSchema, userId: idSchema }),
  }),
  z.object({ type: z.literal('voice.state'), data: voiceChannelStateSchema }),
  z.object({ type: z.literal('music.state'), data: musicChannelStateSchema }),
  /** The song could not be played and was skipped. */
  z.object({
    type: z.literal('music.failed'),
    data: z.object({ channelId: idSchema, title: z.string() }),
  }),
  z.object({ type: z.literal('user.created'), data: z.object({ user: userSchema }) }),
  /** Display name or tags changed. */
  z.object({ type: z.literal('user.updated'), data: z.object({ user: userSchema }) }),
  z.object({ type: z.literal('emoji.created'), data: z.object({ emoji: customEmojiSchema }) }),
  z.object({ type: z.literal('emoji.deleted'), data: z.object({ emojiId: idSchema }) }),
  z.object({ type: z.literal('category.created'), data: z.object({ category: categorySchema }) }),
  z.object({ type: z.literal('category.updated'), data: z.object({ category: categorySchema }) }),
  z.object({ type: z.literal('category.deleted'), data: z.object({ categoryId: idSchema }) }),
  z.object({ type: z.literal('role.created'), data: z.object({ role: roleSchema }) }),
  z.object({ type: z.literal('role.updated'), data: z.object({ role: roleSchema }) }),
  z.object({ type: z.literal('channel.created'), data: z.object({ channel: channelSchema }) }),
  z.object({ type: z.literal('channel.updated'), data: z.object({ channel: channelSchema }) }),
  z.object({ type: z.literal('channel.deleted'), data: z.object({ channelId: idSchema }) }),
  /** Read position changed from another of the user's own sessions. */
  z.object({ type: z.literal('channel.read'), data: readStateSchema }),
  /** A client event was rejected. `ref` is the client event type. */
  z.object({
    type: z.literal('error'),
    data: z.object({ code: z.string(), message: z.string(), ref: z.string().optional() }),
  }),
]);
export type ServerEvent = z.infer<typeof serverEventSchema>;
export type ServerEventType = ServerEvent['type'];
export type ServerEventOf<T extends ServerEventType> = Extract<ServerEvent, { type: T }>;
