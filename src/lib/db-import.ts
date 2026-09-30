import type Database from "better-sqlite3";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync } from "node:fs";

/*
  Перенос старой базы (один JSON `.data/db.json`, медиа — data-URL внутри)
  в SQLite. Выполняется один раз: пока в новой базе нет ни одного
  пользователя и рядом лежит db.json. Всё в одной транзакции — упало на
  середине, значит ничего не записано и следующий запуск попробует снова.
  После успеха файл переименовывается в db.json.migrated-<время> и остаётся
  копией на случай отката.

  Прочитанность: раньше у каждого сообщения был список readBy, теперь у
  участника — номер последнего прочитанного сообщения (read_seq). Берём
  самое позднее сообщение, которое он прочитал.
*/

type LegacyUser = {
  id: string;
  email: string;
  passwordHash: string;
  salt: string;
  username?: string | null;
  firstName?: string;
  lastName?: string;
  phone?: string | null;
  createdAt?: number;
  lastSeenAt?: number;
  bio?: string;
  avatar?: string | null;
  emoji?: string | null;
  color?: string | null;
  gradient?: number | null;
};

type LegacySession = {
  token: string;
  userId: string;
  createdAt: number;
  device?: string;
  system?: string;
  app?: string;
  ip?: string;
};

type LegacyChat = {
  id: string;
  kind?: string;
  members?: string[];
  title?: string;
  avatar?: string | null;
  emoji?: string | null;
  color?: string | null;
  gradient?: number | null;
  adminIds?: string[];
  createdBy?: string;
  createdAt?: number;
  startedBy?: string[];
  mutedBy?: string[];
  pinnedMessageIds?: string[];
};

type LegacyAttachment = {
  kind: "image" | "video" | "audio";
  dataUrl: string;
  name?: string;
  width?: number;
  height?: number;
  round?: boolean;
};

type LegacyMessage = {
  id: string;
  chatId: string;
  senderId: string;
  text?: string;
  timestamp: number;
  readBy?: string[];
  reactions?: { emoji: string; userId: string }[];
  replyTo?: string;
  attachment?: LegacyAttachment | null;
  edited?: boolean;
  forwardedFrom?: string | null;
  clientId?: string;
  transcript?: string;
  albumId?: string;
};

type LegacyScheduled = {
  id: string;
  chatId: string;
  senderId: string;
  text?: string;
  replyTo?: string;
  attachment?: LegacyAttachment | null;
  sendAt: number;
  createdAt?: number;
  clientId?: string;
};

type LegacyDb = {
  users?: LegacyUser[];
  sessions?: LegacySession[];
  chats?: LegacyChat[];
  messages?: LegacyMessage[];
  apnsTokens?: {
    userId: string;
    sessionId?: string;
    token: string;
    kind: string;
    environment: string;
    bundleId: string;
    createdAt?: number;
  }[];
  blocks?: { userId: string; blockedId: string; createdAt?: number }[];
  reports?: {
    id: string;
    reporterId: string;
    chatId: string | null;
    messageId: string | null;
    targetUserId: string | null;
    reason: string;
    createdAt: number;
  }[];
  scheduled?: LegacyScheduled[];
  userPrefs?: { userId: string; pinnedChats?: string[]; folders?: unknown[]; assistantModel?: string }[];
  contacts?: { userId: string; contactId: string; createdAt?: number }[];
};

export type ImportReport = {
  users: number;
  chats: number;
  messages: number;
  media: number;
  skipped: number;
};

function decodeDataUrl(dataUrl: string): { mime: string; data: Buffer } | null {
  const match = /^data:([^;,]+)(;base64)?,([\s\S]*)$/.exec(dataUrl);
  if (!match) return null;
  const [, mime, base64, payload] = match;
  const data = base64 ? Buffer.from(payload, "base64") : Buffer.from(decodeURIComponent(payload));
  return { mime: mime.toLowerCase(), data };
}

export function importJsonIfPresent(db: Database.Database, file: string): ImportReport | null {
  if (!existsSync(file)) return null;
  // Служебный BotFather заведён миграцией схемы — он не «данные», база всё ещё пуста.
  const hasUsers = db.prepare("SELECT 1 FROM users WHERE id <> 'botfather' LIMIT 1").get();
  if (hasUsers) return null;

  const started = Date.now();
  const legacy = JSON.parse(readFileSync(file, "utf8")) as LegacyDb;
  const report = importLegacy(db, legacy);
  const target = `${file}.migrated-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  renameSync(file, target);
  console.log(
    `[db] db.json перенесена в SQLite за ${Date.now() - started} мс: ` +
      `пользователей ${report.users}, чатов ${report.chats}, сообщений ${report.messages}, ` +
      `файлов ${report.media}, пропущено битых записей ${report.skipped}. Копия: ${target}`,
  );
  return report;
}

export function importLegacy(db: Database.Database, legacy: LegacyDb): ImportReport {
  const report: ImportReport = { users: 0, chats: 0, messages: 0, media: 0, skipped: 0 };

  const run = db.transaction(() => {
    /* ----- Пользователи и сеансы ----- */
    const insertUser = db.prepare(`
      INSERT OR IGNORE INTO users (id, email, password_hash, salt, username, first_name, last_name, phone,
        created_at, last_seen_at, bio, avatar, emoji, color, gradient)
      VALUES (@id, @email, @passwordHash, @salt, @username, @firstName, @lastName, @phone,
        @createdAt, @lastSeenAt, @bio, @avatar, @emoji, @color, @gradient)`);
    const userIds = new Set<string>();
    for (const u of legacy.users ?? []) {
      if (!u?.id || typeof u.email !== "string") {
        report.skipped++;
        continue;
      }
      const result = insertUser.run({
        id: u.id,
        email: u.email,
        passwordHash: u.passwordHash ?? "",
        salt: u.salt ?? "",
        // Логин botfather теперь у служебного бота: прежнему владельцу — другой.
        username: u.username?.toLowerCase() === "botfather" ? `botfather_${String(u.id).slice(0, 4)}` : (u.username ?? null),
        firstName: u.firstName ?? "",
        lastName: u.lastName ?? "",
        phone: u.phone ?? null,
        createdAt: u.createdAt ?? Date.now(),
        lastSeenAt: u.lastSeenAt ?? 0,
        bio: u.bio ?? "",
        avatar: u.avatar ?? null,
        emoji: u.emoji ?? null,
        color: u.color ?? null,
        gradient: u.gradient ?? null,
      });
      if (result.changes > 0) {
        userIds.add(u.id);
        report.users++;
      } else {
        report.skipped++;
      }
    }

    const insertSession = db.prepare(
      "INSERT OR IGNORE INTO sessions (token, user_id, created_at, device, system, app, ip) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    for (const s of legacy.sessions ?? []) {
      if (!s?.token || !userIds.has(s.userId)) continue;
      insertSession.run(s.token, s.userId, s.createdAt ?? 0, s.device ?? null, s.system ?? null, s.app ?? null, s.ip ?? null);
    }

    /* ----- Чаты и участники ----- */
    const insertChat = db.prepare(`
      INSERT OR IGNORE INTO chats (id, kind, title, avatar, emoji, color, gradient, created_by, created_at, pinned_message_ids)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insertMember = db.prepare(
      "INSERT OR IGNORE INTO chat_members (chat_id, user_id, admin, muted, started) VALUES (?, ?, ?, ?, ?)",
    );
    const chats = new Map<string, LegacyChat>();
    for (const c of legacy.chats ?? []) {
      if (!c?.id || !Array.isArray(c.members) || c.members.length === 0 || chats.has(c.id)) {
        report.skipped++;
        continue;
      }
      const kind = c.kind === "group" || c.kind === "saved" || c.kind === "system" ? c.kind : "dm";
      insertChat.run(
        c.id,
        kind,
        c.title ?? null,
        c.avatar ?? null,
        c.emoji ?? null,
        c.color ?? null,
        c.gradient ?? null,
        c.createdBy ?? null,
        c.createdAt ?? 0,
        JSON.stringify(c.pinnedMessageIds ?? []),
      );
      const admins = new Set(c.adminIds ?? []);
      const muted = new Set(c.mutedBy ?? []);
      const started = new Set(c.startedBy ?? []);
      for (const userId of c.members) {
        insertMember.run(c.id, userId, admins.has(userId) ? 1 : 0, muted.has(userId) ? 1 : 0, started.has(userId) ? 1 : 0);
      }
      chats.set(c.id, c);
      report.chats++;
    }

    /* ----- Файлы ----- */
    // Пересланные копии держали те же байты — в новой базе они общие.
    const insertMedia = db.prepare("INSERT OR IGNORE INTO media (id, mime, data) VALUES (?, ?, ?)");
    const mediaByHash = new Map<string, string>();
    const storeMedia = (attachment: LegacyAttachment | null | undefined): string | null => {
      if (!attachment || typeof attachment.dataUrl !== "string") return null;
      const hash = createHash("sha256").update(attachment.dataUrl).digest("hex");
      const known = mediaByHash.get(hash);
      if (known) return known;
      const decoded = decodeDataUrl(attachment.dataUrl);
      if (!decoded) return null;
      const id = randomBytes(12).toString("hex");
      insertMedia.run(id, decoded.mime, decoded.data);
      mediaByHash.set(hash, id);
      report.media++;
      return id;
    };

    /* ----- Сообщения ----- */
    const insertMessage = db.prepare(`
      INSERT OR IGNORE INTO messages (id, chat_id, sender_id, text, timestamp, reply_to, media_id, att_kind, att_name,
        att_width, att_height, att_round, edited, forwarded_from, client_id, transcript, album_id)
      VALUES (@id, @chatId, @senderId, @text, @timestamp, @replyTo, @mediaId, @kind, @name,
        @width, @height, @round, @edited, @forwardedFrom, @clientId, @transcript, @albumId)`);
    const insertReaction = db.prepare("INSERT OR IGNORE INTO reactions (message_id, user_id, emoji) VALUES (?, ?, ?)");
    // Лента шла по времени — в этом же порядке раздаём номера сообщений.
    const messages = (legacy.messages ?? [])
      .map((m, index) => ({ m, index }))
      .filter(({ m }) => m?.id && chats.has(m.chatId) && typeof m.timestamp === "number")
      .sort((a, b) => a.m.timestamp - b.m.timestamp || a.index - b.index)
      .map(({ m }) => m);
    report.skipped += (legacy.messages ?? []).length - messages.length;

    const readSeq = new Map<string, number>(); // `${chatId}|${userId}` → seq
    const imported = new Set<string>();
    for (const m of messages) {
      const attachment = m.attachment ?? null;
      const mediaId = storeMedia(attachment);
      const result = insertMessage.run({
        id: m.id,
        chatId: m.chatId,
        senderId: m.senderId,
        text: m.text ?? "",
        timestamp: m.timestamp,
        replyTo: m.replyTo ?? null,
        mediaId,
        kind: mediaId ? attachment!.kind : null,
        name: mediaId ? (attachment!.name ?? "файл") : null,
        width: mediaId ? (attachment!.width ?? null) : null,
        height: mediaId ? (attachment!.height ?? null) : null,
        round: mediaId && attachment!.round ? 1 : 0,
        edited: m.edited ? 1 : 0,
        forwardedFrom: m.forwardedFrom ?? null,
        clientId: m.clientId ?? null,
        transcript: m.transcript ?? null,
        albumId: m.albumId ?? null,
      });
      if (result.changes === 0) {
        report.skipped++;
        continue;
      }
      imported.add(m.id);
      report.messages++;
      const seq = Number(result.lastInsertRowid);
      for (const reader of m.readBy ?? []) {
        const key = `${m.chatId}|${reader}`;
        if (seq > (readSeq.get(key) ?? 0)) readSeq.set(key, seq);
      }
      for (const r of m.reactions ?? []) {
        if (r?.emoji && r.userId) insertReaction.run(m.id, r.userId, r.emoji);
      }
    }
    const setRead = db.prepare("UPDATE chat_members SET read_seq = ? WHERE chat_id = ? AND user_id = ?");
    for (const [key, seq] of readSeq) {
      const split = key.lastIndexOf("|");
      setRead.run(seq, key.slice(0, split), key.slice(split + 1));
    }
    // Ответы на сообщения, которых больше нет, — без цитаты (как и раньше).
    db.exec("UPDATE messages SET reply_to = NULL WHERE reply_to IS NOT NULL AND reply_to NOT IN (SELECT id FROM messages)");

    /* ----- Отложенные ----- */
    const insertScheduled = db.prepare(`
      INSERT OR IGNORE INTO scheduled (id, chat_id, sender_id, text, reply_to, media_id, att_kind, att_name,
        att_width, att_height, att_round, send_at, created_at, client_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const s of legacy.scheduled ?? []) {
      if (!s?.id || !chats.has(s.chatId)) continue;
      const attachment = s.attachment ?? null;
      const mediaId = storeMedia(attachment);
      insertScheduled.run(
        s.id,
        s.chatId,
        s.senderId,
        s.text ?? "",
        s.replyTo ?? null,
        mediaId,
        mediaId ? attachment!.kind : null,
        mediaId ? (attachment!.name ?? "файл") : null,
        mediaId ? (attachment!.width ?? null) : null,
        mediaId ? (attachment!.height ?? null) : null,
        mediaId && attachment!.round ? 1 : 0,
        s.sendAt,
        s.createdAt ?? Date.now(),
        s.clientId ?? null,
      );
    }

    /* ----- Настройки, токены, связи ----- */
    const insertPrefs = db.prepare(
      "INSERT OR IGNORE INTO user_prefs (user_id, pinned_chats, folders, assistant_model) VALUES (?, ?, ?, ?)",
    );
    for (const p of legacy.userPrefs ?? []) {
      if (!p?.userId || !userIds.has(p.userId)) continue;
      insertPrefs.run(p.userId, JSON.stringify(p.pinnedChats ?? []), JSON.stringify(p.folders ?? []), p.assistantModel ?? null);
    }

    const insertToken = db.prepare(`
      INSERT OR REPLACE INTO apns_tokens (token, user_id, session_id, kind, environment, bundle_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const t of legacy.apnsTokens ?? []) {
      if (!t?.token || !userIds.has(t.userId)) continue;
      insertToken.run(t.token, t.userId, t.sessionId ?? null, t.kind, t.environment, t.bundleId, t.createdAt ?? Date.now());
    }

    const insertBlock = db.prepare("INSERT OR IGNORE INTO blocks (user_id, blocked_id, created_at) VALUES (?, ?, ?)");
    for (const b of legacy.blocks ?? []) {
      if (userIds.has(b?.userId) && userIds.has(b?.blockedId)) insertBlock.run(b.userId, b.blockedId, b.createdAt ?? Date.now());
    }

    const insertContact = db.prepare("INSERT OR IGNORE INTO contacts (user_id, contact_id, created_at) VALUES (?, ?, ?)");
    for (const c of legacy.contacts ?? []) {
      if (userIds.has(c?.userId) && userIds.has(c?.contactId)) insertContact.run(c.userId, c.contactId, c.createdAt ?? Date.now());
    }

    const insertReport = db.prepare(`
      INSERT OR IGNORE INTO reports (id, reporter_id, chat_id, message_id, target_user_id, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const r of legacy.reports ?? []) {
      if (!r?.id) continue;
      insertReport.run(r.id, r.reporterId, r.chatId ?? null, r.messageId ?? null, r.targetUserId ?? null, r.reason ?? "", r.createdAt ?? 0);
    }
  });
  run.immediate();
  return report;
}
