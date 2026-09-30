import type Database from "better-sqlite3";

/*
  Схема базы Kilin. Версия — PRAGMA user_version: каждая миграция в
  MIGRATIONS выполняется один раз, по порядку, в своей транзакции.
  Новая колонка или таблица — новая миграция в конец списка; старые не
  менять: они уже выполнены на рабочем сервере.
*/

const MIGRATIONS: string[] = [
  // 1 — первая схема (перенос с db.json).
  `
  CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    salt          TEXT NOT NULL,
    username      TEXT UNIQUE,
    first_name    TEXT NOT NULL DEFAULT '',
    last_name     TEXT NOT NULL DEFAULT '',
    phone         TEXT,
    created_at    INTEGER NOT NULL,
    last_seen_at  INTEGER NOT NULL DEFAULT 0,
    bio           TEXT NOT NULL DEFAULT '',
    avatar        TEXT,
    emoji         TEXT,
    color         TEXT,
    gradient      INTEGER
  );
  CREATE INDEX users_phone ON users(phone) WHERE phone IS NOT NULL;

  CREATE TABLE sessions (
    token      TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    device     TEXT,
    system     TEXT,
    app        TEXT,
    ip         TEXT
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  CREATE TABLE chats (
    id                 TEXT PRIMARY KEY,
    kind               TEXT NOT NULL,
    title              TEXT,
    avatar             TEXT,
    emoji              TEXT,
    color              TEXT,
    gradient           INTEGER,
    created_by         TEXT,
    created_at         INTEGER NOT NULL DEFAULT 0,
    pinned_message_ids TEXT NOT NULL DEFAULT '[]'
  );

  -- Порядок участников (rowid) важен: при выходе последнего админа права
  -- получает самый давний участник.
  CREATE TABLE chat_members (
    chat_id  TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    user_id  TEXT NOT NULL,
    admin    INTEGER NOT NULL DEFAULT 0,
    muted    INTEGER NOT NULL DEFAULT 0,
    started  INTEGER NOT NULL DEFAULT 0,
    read_seq INTEGER NOT NULL DEFAULT 0,
    UNIQUE (chat_id, user_id)
  );
  CREATE INDEX chat_members_user ON chat_members(user_id);

  -- Файлы вложений. Пересланное сообщение ссылается на тот же файл.
  CREATE TABLE media (
    id   TEXT PRIMARY KEY,
    mime TEXT NOT NULL,
    data BLOB NOT NULL
  );

  CREATE TABLE messages (
    seq            INTEGER PRIMARY KEY AUTOINCREMENT,
    id             TEXT NOT NULL UNIQUE,
    chat_id        TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    sender_id      TEXT NOT NULL,
    text           TEXT NOT NULL DEFAULT '',
    timestamp      INTEGER NOT NULL,
    reply_to       TEXT,
    media_id       TEXT,
    att_kind       TEXT,
    att_name       TEXT,
    att_width      INTEGER,
    att_height     INTEGER,
    att_round      INTEGER NOT NULL DEFAULT 0,
    edited         INTEGER NOT NULL DEFAULT 0,
    forwarded_from TEXT,
    client_id      TEXT,
    transcript     TEXT,
    album_id       TEXT
  );
  CREATE INDEX messages_chat ON messages(chat_id, seq);
  CREATE INDEX messages_sender ON messages(sender_id);
  CREATE INDEX messages_client ON messages(chat_id, sender_id, client_id) WHERE client_id IS NOT NULL;
  CREATE INDEX messages_album ON messages(chat_id, album_id) WHERE album_id IS NOT NULL;
  CREATE INDEX messages_reply ON messages(reply_to) WHERE reply_to IS NOT NULL;
  CREATE INDEX messages_media ON messages(media_id) WHERE media_id IS NOT NULL;

  CREATE TABLE reactions (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL,
    emoji      TEXT NOT NULL,
    UNIQUE (message_id, user_id, emoji)
  );
  CREATE INDEX reactions_user ON reactions(user_id);

  CREATE TABLE scheduled (
    id         TEXT PRIMARY KEY,
    chat_id    TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    sender_id  TEXT NOT NULL,
    text       TEXT NOT NULL DEFAULT '',
    reply_to   TEXT,
    media_id   TEXT,
    att_kind   TEXT,
    att_name   TEXT,
    att_width  INTEGER,
    att_height INTEGER,
    att_round  INTEGER NOT NULL DEFAULT 0,
    send_at    INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    client_id  TEXT
  );
  CREATE INDEX scheduled_due ON scheduled(send_at);
  CREATE INDEX scheduled_chat ON scheduled(chat_id, sender_id);
  CREATE INDEX scheduled_media ON scheduled(media_id) WHERE media_id IS NOT NULL;

  CREATE TABLE user_prefs (
    user_id         TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    pinned_chats    TEXT NOT NULL DEFAULT '[]',
    folders         TEXT NOT NULL DEFAULT '[]',
    assistant_model TEXT
  );

  CREATE TABLE apns_tokens (
    token       TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_id  TEXT,
    kind        TEXT NOT NULL,
    environment TEXT NOT NULL,
    bundle_id   TEXT NOT NULL,
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX apns_tokens_user ON apns_tokens(user_id);
  CREATE INDEX apns_tokens_session ON apns_tokens(session_id) WHERE session_id IS NOT NULL;

  CREATE TABLE blocks (
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, blocked_id)
  ) WITHOUT ROWID;
  CREATE INDEX blocks_blocked ON blocks(blocked_id);

  CREATE TABLE contacts (
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    contact_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, contact_id)
  ) WITHOUT ROWID;
  CREATE INDEX contacts_contact ON contacts(contact_id);

  CREATE TABLE reports (
    id             TEXT PRIMARY KEY,
    reporter_id    TEXT NOT NULL,
    chat_id        TEXT,
    message_id     TEXT,
    target_user_id TEXT,
    reason         TEXT NOT NULL,
    created_at     INTEGER NOT NULL
  );
  `,

  // 2 — кто может добавлять в группы (everyone | contacts | nobody) и
  // ссылки-приглашения в группы (одна действующая на группу).
  `
  ALTER TABLE users ADD COLUMN group_invites TEXT NOT NULL DEFAULT 'everyone';

  CREATE TABLE group_links (
    code       TEXT PRIMARY KEY,
    chat_id    TEXT NOT NULL UNIQUE REFERENCES chats(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  `,

  // 3 — приватность: кто видит «был(а) в сети» и кто может звонить
  // (everyone | contacts | nobody), самоудаление после N месяцев без
  // входа (0 — никогда).
  `
  ALTER TABLE users ADD COLUMN last_seen_privacy TEXT NOT NULL DEFAULT 'everyone';
  ALTER TABLE users ADD COLUMN calls_privacy TEXT NOT NULL DEFAULT 'everyone';
  ALTER TABLE users ADD COLUMN account_ttl_months INTEGER NOT NULL DEFAULT 0;
  `,

  // 4 — тарифы: план человека (free | plus; покупка пока закрыта, у всех
  // free), «сообщите, когда откроется» и учёт затрат на нейросеть — по
  // строке на каждый ответ Kilin (стоимость в миллионных долях доллара).
  `
  ALTER TABLE users ADD COLUMN plan TEXT NOT NULL DEFAULT 'free';
  ALTER TABLE users ADD COLUMN plan_until INTEGER;
  ALTER TABLE users ADD COLUMN plan_notify INTEGER;

  CREATE TABLE ai_usage (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at         INTEGER NOT NULL,
    model              TEXT NOT NULL,
    rounds             INTEGER NOT NULL,
    tool_calls         INTEGER NOT NULL,
    input_tokens       INTEGER NOT NULL,
    output_tokens      INTEGER NOT NULL,
    cache_read_tokens  INTEGER NOT NULL,
    cache_write_tokens INTEGER NOT NULL,
    estimated          INTEGER NOT NULL,
    cost_micro_usd     INTEGER NOT NULL
  );
  CREATE INDEX ai_usage_user ON ai_usage(user_id, created_at);
  `,

  // 5 — каналы (чат вида channel): настройки, права админов, чёрный список
  // канала и уникальные просмотры постов. Владелец — chats.created_by, админы —
  // chat_members.admin с правами rights (битовая маска, см. channels.ts);
  // messages.views — счётчик просмотров, message_views — кто уже смотрел.
  `
  CREATE TABLE channels (
    chat_id       TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
    username      TEXT UNIQUE COLLATE NOCASE,
    description   TEXT NOT NULL DEFAULT '',
    signatures    INTEGER NOT NULL DEFAULT 0,
    protected     INTEGER NOT NULL DEFAULT 0,
    banned        INTEGER NOT NULL DEFAULT 0,
    banned_reason TEXT,
    -- название и описание в нижнем регистре для поиска (SQLite lower() не знает кириллицу)
    search_text   TEXT NOT NULL DEFAULT ''
  );

  ALTER TABLE chat_members ADD COLUMN rights INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN views INTEGER NOT NULL DEFAULT 0;

  CREATE TABLE message_views (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL,
    UNIQUE (message_id, user_id)
  );

  CREATE TABLE channel_bans (
    chat_id    TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (chat_id, user_id)
  );
  `,

  // 6 — боты. Бот — обычная запись users с is_bot = 1 (без входа и сеансов),
  // рядом — строка bots: владелец, хэш токена, описание, команды, вебхук.
  // bot_updates — очередь событий для getUpdates и вебхука; bot_dialogs —
  // шаг диалога человека с BotFather; messages.buttons — кнопки под
  // сообщением бота (JSON). Служебный бот BotFather (id botfather) заводится
  // здесь же: если это имя уже занято, прежнего владельца переименовываем.
  `
  ALTER TABLE users ADD COLUMN is_bot INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN buttons TEXT;

  CREATE TABLE bots (
    user_id        TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    num            INTEGER NOT NULL UNIQUE,
    owner_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash     TEXT NOT NULL,
    description    TEXT NOT NULL DEFAULT '',
    commands       TEXT NOT NULL DEFAULT '[]',
    read_all_groups INTEGER NOT NULL DEFAULT 0,
    webhook_url    TEXT,
    webhook_secret TEXT,
    webhook_error  TEXT,
    webhook_error_at INTEGER,
    created_at     INTEGER NOT NULL
  );
  CREATE INDEX bots_owner ON bots(owner_id);

  CREATE TABLE bot_updates (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    bot_id     TEXT NOT NULL REFERENCES bots(user_id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    payload    TEXT NOT NULL,
    attempts   INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX bot_updates_bot ON bot_updates(bot_id, id);

  CREATE TABLE bot_dialogs (
    user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    step       TEXT NOT NULL,
    data       TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL
  );

  UPDATE users SET username = username || '_' || substr(id, 1, 4) WHERE username = 'botfather';
  UPDATE channels SET username = username || '_' || substr(chat_id, 1, 4) WHERE username = 'botfather';
  INSERT INTO users (id, email, password_hash, salt, username, first_name, last_name, created_at, last_seen_at,
    bio, emoji, color, gradient, is_bot)
  VALUES ('botfather', 'botfather@kilin.local', '', '', 'botfather', 'BotFather', '',
    strftime('%s','now') * 1000, strftime('%s','now') * 1000,
    'Создаю ботов и управляю ими. Напишите /newbot, чтобы начать.', '🤖', '#4f46e5', 1, 1);
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export function migrate(db: Database.Database): void {
  const current = db.pragma("user_version", { simple: true }) as number;
  if (current > SCHEMA_VERSION) {
    throw new Error(`База новее кода (схема ${current}, код знает ${SCHEMA_VERSION}) — обновите сервер`);
  }
  for (let version = current; version < SCHEMA_VERSION; version++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[version]);
      db.pragma(`user_version = ${version + 1}`);
    }).immediate();
  }
}
