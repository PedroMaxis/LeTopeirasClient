// Versioned schema migrations, applied in order at startup (see src/db/migrate.ts).
// Never edit a migration that has shipped; add a new one instead.

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const migrations: Migration[] = [
  {
    version: 1,
    name: 'initial',
    sql: `
      CREATE TABLE users (
        id            INTEGER PRIMARY KEY,
        username      TEXT    NOT NULL UNIQUE,
        display_name  TEXT    NOT NULL,
        password_hash TEXT    NOT NULL,
        avatar_url    TEXT,
        is_admin      INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
        created_at    INTEGER NOT NULL
      );

      CREATE TABLE invites (
        code       TEXT    PRIMARY KEY,
        created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        used_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE channels (
        id         INTEGER PRIMARY KEY,
        name       TEXT    NOT NULL,
        type       TEXT    NOT NULL CHECK (type IN ('text', 'voice')),
        position   INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE messages (
        id         INTEGER PRIMARY KEY,
        channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        author_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        content    TEXT    NOT NULL,
        created_at INTEGER NOT NULL,
        edited_at  INTEGER
      );
      CREATE INDEX messages_channel_id_id ON messages(channel_id, id);

      CREATE TABLE sessions (
        id         INTEGER PRIMARY KEY,
        user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT    NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE read_state (
        user_id              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        channel_id           INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        last_read_message_id INTEGER NOT NULL,
        PRIMARY KEY (user_id, channel_id)
      );

      INSERT INTO channels (name, type, position, created_at) VALUES
        ('geral', 'text', 0, unixepoch() * 1000),
        ('Geral', 'voice', 1, unixepoch() * 1000);
    `,
  },
  {
    version: 2,
    name: 'categories-roles-private-channels',
    sql: `
      CREATE TABLE categories (
        id         INTEGER PRIMARY KEY,
        name       TEXT    NOT NULL,
        position   INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      ALTER TABLE channels ADD COLUMN category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL;
      ALTER TABLE channels ADD COLUMN topic TEXT;
      ALTER TABLE channels ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0 CHECK (is_private IN (0, 1));

      CREATE TABLE roles (
        id         INTEGER PRIMARY KEY,
        name       TEXT    NOT NULL,
        color      TEXT    NOT NULL,
        position   INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE user_roles (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
        PRIMARY KEY (user_id, role_id)
      );

      CREATE TABLE channel_roles (
        channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        role_id    INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
        PRIMARY KEY (channel_id, role_id)
      );

      -- Keep the sidebar looking like before: one category per channel type.
      INSERT INTO categories (name, position, created_at) VALUES
        ('Canais de texto', 0, unixepoch() * 1000),
        ('Canais de voz', 1, unixepoch() * 1000);
      UPDATE channels SET category_id = CASE type
        WHEN 'text' THEN (SELECT id FROM categories WHERE position = 0)
        ELSE (SELECT id FROM categories WHERE position = 1)
      END;
    `,
  },
  {
    version: 3,
    name: 'message-mentions',
    sql: `
      CREATE TABLE message_mentions (
        message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (message_id, user_id)
      );
      CREATE INDEX message_mentions_user_id ON message_mentions(user_id, message_id);
    `,
  },
  {
    version: 4,
    name: 'mentions-everyone',
    sql: `
      ALTER TABLE messages ADD COLUMN mentions_everyone INTEGER NOT NULL DEFAULT 0
        CHECK (mentions_everyone IN (0, 1));
    `,
  },
  {
    version: 5,
    name: 'reactions-replies',
    sql: `
      CREATE TABLE message_reactions (
        message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        emoji      TEXT    NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (message_id, emoji, user_id)
      );

      -- No foreign key: a reply keeps pointing at a deleted message ("Mensagem apagada").
      ALTER TABLE messages ADD COLUMN reply_to_id INTEGER;
    `,
  },
  {
    version: 6,
    name: 'message-search',
    sql: `
      -- Full-text index over message content (external content: no copy of the text).
      -- remove_diacritics: "musica" finds "música".
      CREATE VIRTUAL TABLE messages_fts USING fts5(
        content,
        content = 'messages',
        content_rowid = 'id',
        tokenize = 'unicode61 remove_diacritics 2'
      );
      INSERT INTO messages_fts (messages_fts) VALUES ('rebuild');

      CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts (rowid, content) VALUES (new.id, new.content);
      END;
      CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts (messages_fts, rowid, content) VALUES ('delete', old.id, old.content);
      END;
      CREATE TRIGGER messages_fts_update AFTER UPDATE OF content ON messages BEGIN
        INSERT INTO messages_fts (messages_fts, rowid, content) VALUES ('delete', old.id, old.content);
        INSERT INTO messages_fts (rowid, content) VALUES (new.id, new.content);
      END;
    `,
  },
  {
    version: 7,
    name: 'link-previews',
    sql: `
      -- JSON array of the message's link previews (null until fetched).
      ALTER TABLE messages ADD COLUMN embeds TEXT;

      -- Previews by URL, so a link posted again isn't fetched again. data is null when the
      -- fetch failed or found nothing (retried after a while).
      CREATE TABLE link_previews (
        url        TEXT    PRIMARY KEY,
        data       TEXT,
        fetched_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 8,
    name: 'attachments',
    sql: `
      -- Images uploaded for messages. message_id is null until the message is sent;
      -- unused rows are swept after an hour. The file is uploads/<hash[0..2]>/<hash>.webp,
      -- shared by every row (and avatar) with the same content.
      CREATE TABLE attachments (
        id          INTEGER PRIMARY KEY,
        uploader_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        message_id  INTEGER REFERENCES messages(id) ON DELETE CASCADE,
        position    INTEGER NOT NULL DEFAULT 0,
        hash        TEXT    NOT NULL,
        width       INTEGER NOT NULL,
        height      INTEGER NOT NULL,
        size        INTEGER NOT NULL,
        created_at  INTEGER NOT NULL
      );
      CREATE INDEX attachments_message ON attachments (message_id);
      CREATE INDEX attachments_hash ON attachments (hash);
    `,
  },
  {
    version: 9,
    name: 'password-resets',
    sql: `
      -- One-time codes an admin hands to someone who forgot the password. One per user: a
      -- new code replaces the previous one. Only the code's SHA-256 is stored.
      CREATE TABLE password_resets (
        user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        code_hash  TEXT    NOT NULL UNIQUE,
        expires_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 10,
    name: 'removed-members',
    sql: `
      -- Removed from the group: can't log in, but the row stays so their messages do too.
      ALTER TABLE users ADD COLUMN disabled_at INTEGER;
    `,
  },
  {
    version: 11,
    name: 'pinned-messages',
    sql: `
      ALTER TABLE messages ADD COLUMN pinned_at INTEGER;
      CREATE INDEX messages_pinned ON messages (channel_id, pinned_at) WHERE pinned_at IS NOT NULL;
    `,
  },
  {
    version: 12,
    name: 'custom-emojis',
    sql: `
      -- The group's own emojis and stickers, written as :name: in messages and reactions.
      -- The file is uploads/<hash[0..2]>/<hash>.webp, like attachments.
      CREATE TABLE custom_emojis (
        id         INTEGER PRIMARY KEY,
        name       TEXT    NOT NULL UNIQUE,
        kind       TEXT    NOT NULL CHECK (kind IN ('emoji', 'sticker')),
        hash       TEXT    NOT NULL,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX custom_emojis_hash ON custom_emojis (hash);
    `,
  },
  {
    version: 13,
    name: 'polls',
    sql: `
      -- A poll belongs to a message and goes away with it.
      CREATE TABLE polls (
        message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
        question   TEXT    NOT NULL,
        multiple   INTEGER NOT NULL DEFAULT 0 CHECK (multiple IN (0, 1)),
        closes_at  INTEGER,
        closed_at  INTEGER
      );

      CREATE TABLE poll_options (
        id         INTEGER PRIMARY KEY,
        message_id INTEGER NOT NULL REFERENCES polls(message_id) ON DELETE CASCADE,
        position   INTEGER NOT NULL,
        text       TEXT    NOT NULL
      );
      CREATE INDEX poll_options_message ON poll_options (message_id);

      CREATE TABLE poll_votes (
        option_id  INTEGER NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
        user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (option_id, user_id)
      );
    `,
  },
];
