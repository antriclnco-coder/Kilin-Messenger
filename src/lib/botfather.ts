import { removeAccount } from "./auth";
import { botFile, sendAsBot } from "./bot-api";
import { answerCallback, BOTFATHER_ID, type InlineButton } from "./bot-updates";
import {
  botByUserId,
  botsOf,
  BOTFATHER_COMMANDS,
  checkBotName,
  checkBotUsername,
  checkCommands,
  createBot,
  MAX_BOT_COMMANDS,
  MAX_BOT_DESCRIPTION,
  MAX_BOT_NAME,
  MAX_BOTS_PER_USER,
  publicBaseUrl,
  regenerateToken,
  setBotAvatar,
  setBotCommands,
  setBotDescription,
  setBotName,
  setBotPrivacy,
  type BotCommand,
} from "./bots";
import { stmt, write, type MessageButton } from "./db";
import { hitRateLimit } from "./rate-limit";
import { userById } from "./rows";

/*
  BotFather — служебный бот, через который люди создают ботов и настраивают
  их (как в Telegram). Живёт внутри сервера: получает события так же, как
  обычный бот (bot-updates.ts вызывает handleBotFatherUpdate), а отвечает
  через sendAsBot. Диалог по шагам хранится в bot_dialogs.

  Команды: /newbot, /mybots, /revoke, /token, /setname, /setdescription,
  /setcommands, /setuserpic, /setprivacy, /deletebot, /cancel, /help.
  Нажатия кнопок приходят как callback_query; данные кнопок — короткие
  «действие:параметр» (не длиннее 64 байт).
*/

const docsUrl = () => `${publicBaseUrl()}/docs/bots`;

type Row = Record<string, unknown>;
type Dialog = { step: string; data: Record<string, string> };

/* ---------- Диалог ---------- */

function dialogOf(userId: string): Dialog | null {
  const row = stmt("SELECT step, data FROM bot_dialogs WHERE user_id = ?").get(userId) as { step: string; data: string } | undefined;
  if (!row) return null;
  try {
    return { step: row.step, data: JSON.parse(row.data) as Record<string, string> };
  } catch {
    return { step: row.step, data: {} };
  }
}

function setDialog(userId: string, step: string, data: Record<string, string> = {}): void {
  write(() => {
    stmt(
      "INSERT INTO bot_dialogs (user_id, step, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET step = excluded.step, data = excluded.data, updated_at = excluded.updated_at",
    ).run(userId, step, JSON.stringify(data), Date.now());
  });
}

function clearDialog(userId: string): void {
  write(() => stmt("DELETE FROM bot_dialogs WHERE user_id = ?").run(userId));
}

/* ---------- Отправка ---------- */

function toStored(keyboard: InlineButton[][] | undefined): MessageButton[][] | null {
  return keyboard?.map((row) => row.map((b) => ({ text: b.text, ...(b.callback_data ? { data: b.callback_data } : {}), ...(b.url ? { url: b.url } : {}) }))) ?? null;
}

async function say(chatId: string, text: string, keyboard?: InlineButton[][]): Promise<void> {
  const result = await sendAsBot(BOTFATHER_ID, chatId, { text, buttons: toStored(keyboard) });
  if (!result.ok) console.error("[botfather] не удалось ответить:", result.reason);
}

// Правка сообщения BotFather на месте (навигация по кнопкам).
function editMessage(messageId: string, text: string, keyboard?: InlineButton[][]): void {
  const buttons = toStored(keyboard);
  write(() => {
    stmt("UPDATE messages SET text = ?, buttons = ? WHERE id = ? AND sender_id = ?").run(
      text,
      buttons && buttons.length > 0 ? JSON.stringify(buttons) : null,
      messageId,
      BOTFATHER_ID,
    );
  });
}

/* ---------- Тексты ---------- */

function helpText(): string {
  const lines = BOTFATHER_COMMANDS.filter((c) => c.command !== "help").map((c) => `/${c.command} — ${c.description.toLowerCase()}`);
  return [
    "Я BotFather: помогу создать бота и настроить его.",
    "",
    ...lines,
    "",
    `Как программировать ботов — документация: ${docsUrl()}`,
  ].join("\n");
}

const MENU: InlineButton[][] = [
  [
    { text: "Создать бота", callback_data: "cmd:newbot" },
    { text: "Мои боты", callback_data: "cmd:mybots" },
  ],
];

function botCard(botUserId: string): { text: string; keyboard: InlineButton[][] } | null {
  const user = userById(botUserId);
  const bot = botByUserId(botUserId);
  if (!user || !bot) return null;
  const text = [
    `**${user.firstName}** — @${user.username}`,
    bot.description ? bot.description : "Описания пока нет (/setdescription).",
    "",
    `Команд: ${bot.commands.length}`,
    `Вебхук: ${bot.webhookUrl ? "включён" : "нет (getUpdates)"}`,
    `Приватность в группах: ${bot.readAllGroups ? "выключена — бот видит все сообщения" : "включена — бот видит только команды и обращения к нему"}`,
  ].join("\n");
  const id = botUserId;
  return {
    text,
    keyboard: [
      [
        { text: "Новый токен", callback_data: `act:revoke:${id}` },
        { text: "Имя", callback_data: `act:setname:${id}` },
      ],
      [
        { text: "Описание", callback_data: `act:setdescription:${id}` },
        { text: "Команды", callback_data: `act:setcommands:${id}` },
      ],
      [
        { text: "Аватар", callback_data: `act:setuserpic:${id}` },
        { text: "Приватность", callback_data: `act:setprivacy:${id}` },
      ],
      [{ text: "Удалить бота", callback_data: `act:deletebot:${id}` }],
      [{ text: "← К списку ботов", callback_data: "cmd:mybots" }],
    ],
  };
}

function botsList(ownerId: string): { text: string; keyboard: InlineButton[][] } {
  const bots = botsOf(ownerId);
  if (bots.length === 0) {
    return { text: "У вас пока нет ботов. Создайте первого: /newbot", keyboard: [[{ text: "Создать бота", callback_data: "cmd:newbot" }]] };
  }
  return {
    text: ["Ваши боты:", "", ...bots.map(({ user }, i) => `${i + 1}. ${user.firstName} — @${user.username}`), "", "Выберите бота, чтобы настроить его."].join("\n"),
    keyboard: bots.map(({ user }) => [{ text: `@${user.username}`, callback_data: `bot:${user.id}` }]),
  };
}

function tokenMessage(name: string, username: string, token: string, fresh: boolean): string {
  return [
    fresh ? "Готово! Поздравляю с новым ботом." : `Новый токен для @${username} выпущен, прежний больше не работает.`,
    "",
    `Имя: ${name}`,
    `Логин: @${username}`,
    "",
    "Токен для Bot API:",
    `\`${token}\``,
    "",
    "Токен — как пароль: с ним можно управлять ботом. Мы храним его в зашифрованном виде и показываем только сейчас — сохраните его. Потеряли — /revoke выпустит новый.",
    "",
    fresh ? `Дальше: /setdescription, /setcommands, /setuserpic. Как программировать бота — ${docsUrl()}` : `Документация: ${docsUrl()}`,
  ].join("\n");
}

/* ---------- Действия ---------- */

type Owner = { id: string };

// Свой ли это бот. Возвращает id бота или null (и объясняет почему).
function ownedBot(owner: Owner, botUserId: string): boolean {
  return botByUserId(botUserId)?.ownerId === owner.id;
}

async function pickBot(owner: Owner, chatId: string, action: string, prompt: string): Promise<void> {
  const bots = botsOf(owner.id);
  if (bots.length === 0) {
    await say(chatId, "У вас пока нет ботов. Создайте первого: /newbot");
    return;
  }
  setDialog(owner.id, `pick:${action}`);
  await say(chatId, `${prompt}\n\nВыберите бота кнопкой или пришлите его логин, например @${bots[0].user.username}.`, [
    ...bots.map(({ user }) => [{ text: `@${user.username}`, callback_data: `act:${action}:${user.id}` }]),
    [{ text: "Отмена", callback_data: "cmd:cancel" }],
  ]);
}

const ACTION_PROMPTS: Record<string, string> = {
  revoke: "Выпустить новый токен: прежний перестанет работать. Для какого бота?",
  token: "Токен показывается один раз — при создании бота. Нужен новый? Для какого бота?",
  setname: "Сменить имя. Для какого бота?",
  setdescription: "Сменить описание. Для какого бота?",
  setcommands: "Задать команды. Для какого бота?",
  setuserpic: "Сменить аватар. Для какого бота?",
  setprivacy: "Настроить приватность в группах. Для какого бота?",
  deletebot: "Удалить бота. Для какого бота?",
};

// Начало действия над конкретным ботом.
async function startAction(owner: Owner, chatId: string, action: string, botUserId: string): Promise<void> {
  if (!ownedBot(owner, botUserId)) {
    clearDialog(owner.id);
    await say(chatId, "Такого бота у вас нет. Список ваших ботов: /mybots");
    return;
  }
  const user = userById(botUserId);
  const bot = botByUserId(botUserId);
  if (!user || !bot) return;
  const handle = `@${user.username}`;

  switch (action) {
    case "revoke":
    case "token": {
      clearDialog(owner.id);
      const token = regenerateToken(botUserId);
      if (!token) return;
      await say(chatId, tokenMessage(user.firstName, user.username ?? "", token, false));
      return;
    }
    case "setname":
      setDialog(owner.id, "set:name", { bot: botUserId });
      await say(chatId, `Пришлите новое имя для ${handle} (до ${MAX_BOT_NAME} символов). Сейчас: ${user.firstName}.`);
      return;
    case "setdescription":
      setDialog(owner.id, "set:description", { bot: botUserId });
      await say(
        chatId,
        `Пришлите описание для ${handle}: что бот умеет. Оно показывается в пустом чате с ботом и в его профиле (до ${MAX_BOT_DESCRIPTION} символов). Пришлите «-», чтобы убрать описание.`,
      );
      return;
    case "setcommands": {
      setDialog(owner.id, "set:commands", { bot: botUserId });
      const current = bot.commands.length > 0 ? `\n\nСейчас:\n${formatCommands(bot.commands)}` : "";
      await say(
        chatId,
        `Пришлите команды для ${handle} списком, по одной в строке, в виде «команда - описание»:\n\nstart - Начать работу\nhelp - Как пользоваться\n\nДо ${MAX_BOT_COMMANDS} команд. Пришлите «-», чтобы убрать все.${current}`,
      );
      return;
    }
    case "setuserpic":
      setDialog(owner.id, "set:userpic", { bot: botUserId });
      await say(chatId, `Пришлите фото (до 300 КБ) или один смайлик для ${handle}. Пришлите «-», чтобы вернуть 🤖.`);
      return;
    case "setprivacy":
      setDialog(owner.id, "set:privacy", { bot: botUserId });
      await say(
        chatId,
        `Приватность ${handle} в группах сейчас ${bot.readAllGroups ? "выключена: бот видит все сообщения" : "включена: бот видит только команды, упоминания и ответы на его сообщения"}.\n\nВключённая приватность безопаснее — люди в группе видят, что бот не читает всё подряд.`,
        [
          [
            { text: "Включить", callback_data: `priv:on:${botUserId}` },
            { text: "Выключить", callback_data: `priv:off:${botUserId}` },
          ],
        ],
      );
      return;
    case "deletebot":
      setDialog(owner.id, "set:delete", { bot: botUserId });
      await say(
        chatId,
        `Удаление ${handle} нельзя отменить: бот, его токен и его сообщения исчезнут. Чтобы подтвердить, пришлите:\n\nУдалить @${user.username}`,
        [[{ text: "Не удалять", callback_data: "cmd:cancel" }]],
      );
      return;
    default:
      await say(chatId, "Не знаю такого действия. Список команд: /help");
  }
}

function formatCommands(commands: BotCommand[]): string {
  return commands.map((c) => `${c.command} - ${c.description}`).join("\n");
}

/* ---------- Диалоги: ответы на вопросы ---------- */

async function newBotName(owner: Owner, chatId: string, text: string): Promise<void> {
  const name = checkBotName(text);
  if (!name.ok) {
    await say(chatId, `${name.reason} Попробуйте ещё раз или /cancel.`);
    return;
  }
  setDialog(owner.id, "newbot:username", { name: name.name });
  await say(
    chatId,
    "Теперь придумайте логин бота: 5–20 символов, латиница, цифры и «_», обязательно оканчивается на «bot». Например tender_helper_bot.",
  );
}

async function newBotUsername(owner: Owner, chatId: string, text: string, dialog: Dialog): Promise<void> {
  const login = checkBotUsername(text);
  if (!login.ok) {
    await say(chatId, `${login.reason} Попробуйте ещё раз или /cancel.`);
    return;
  }
  const created = createBot(owner.id, dialog.data.name ?? login.username, login.username);
  if (!created.ok) {
    await say(chatId, `${created.reason} Пришлите другое имя или /cancel.`);
    return;
  }
  clearDialog(owner.id);
  await say(chatId, tokenMessage(created.user.firstName, created.user.username ?? login.username, created.token, true));
}

async function setValue(owner: Owner, chatId: string, text: string, dialog: Dialog, message: Row): Promise<void> {
  const botUserId = dialog.data.bot ?? "";
  if (!ownedBot(owner, botUserId)) {
    clearDialog(owner.id);
    await say(chatId, "Такого бота у вас нет. Список ваших ботов: /mybots");
    return;
  }
  const handle = `@${userById(botUserId)?.username}`;
  const clear = text.trim() === "-";

  switch (dialog.step) {
    case "set:name": {
      const name = checkBotName(text);
      if (!name.ok) return void (await say(chatId, `${name.reason} Попробуйте ещё раз или /cancel.`));
      setBotName(botUserId, name.name);
      clearDialog(owner.id);
      return void (await say(chatId, `Готово, ${handle} теперь называется «${name.name}».`));
    }
    case "set:description": {
      const result = setBotDescription(botUserId, clear ? "" : text);
      if (!result.ok) return void (await say(chatId, `${result.reason} Попробуйте ещё раз или /cancel.`));
      clearDialog(owner.id);
      return void (await say(chatId, clear ? `Описание ${handle} убрано.` : `Готово, описание ${handle} обновлено.`));
    }
    case "set:commands": {
      const list = clear
        ? []
        : text
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line) => {
              const [command, ...rest] = line.split(/\s+-\s+|\s+—\s+/);
              return { command: command.trim(), description: rest.join(" - ").trim() };
            });
      const checked = checkCommands(list);
      if (!checked.ok) return void (await say(chatId, `${checked.reason} Формат — «команда - описание», по одной в строке. Ещё раз или /cancel.`));
      setBotCommands(botUserId, checked.commands);
      clearDialog(owner.id);
      return void (await say(chatId, clear ? `Команды ${handle} убраны.` : `Готово, у ${handle} ${checked.commands.length} команд. Люди увидят их подсказкой при вводе «/».`));
    }
    case "set:userpic": {
      const attachment = message.attachment as { type?: string; file_id?: string } | undefined;
      let result: ReturnType<typeof setBotAvatar>;
      if (attachment?.type === "photo" && attachment.file_id) {
        const file = botFile(BOTFATHER_ID, attachment.file_id);
        if (!file) return void (await say(chatId, "Не удалось прочитать фото. Попробуйте ещё раз или /cancel."));
        result = setBotAvatar(botUserId, { photo: `data:${file.mime};base64,${file.data.toString("base64")}` });
      } else if (clear) {
        result = setBotAvatar(botUserId, null);
      } else {
        result = setBotAvatar(botUserId, { emoji: text.trim() });
      }
      if (!result.ok) return void (await say(chatId, `${result.reason} Попробуйте ещё раз или /cancel.`));
      clearDialog(owner.id);
      return void (await say(chatId, `Готово, аватар ${handle} обновлён.`));
    }
    case "set:privacy": {
      const answer = text.trim().toLowerCase();
      const on = ["включить", "вкл", "on", "да"].includes(answer);
      const off = ["выключить", "выкл", "off", "нет"].includes(answer);
      if (!on && !off) return void (await say(chatId, "Ответьте «включить» или «выключить» (или нажмите кнопку). /cancel — отмена."));
      setBotPrivacy(botUserId, off);
      clearDialog(owner.id);
      return void (await say(chatId, off ? `Приватность ${handle} выключена: в группах бот видит все сообщения.` : `Приватность ${handle} включена: в группах бот видит только команды, упоминания и ответы на его сообщения.`));
    }
    case "set:delete": {
      const username = userById(botUserId)?.username ?? "";
      if (text.trim().toLowerCase() !== `удалить @${username}`.toLowerCase()) {
        return void (await say(chatId, `Чтобы удалить, пришлите ровно: Удалить @${username}\nИли /cancel.`));
      }
      clearDialog(owner.id);
      removeAccount(botUserId);
      return void (await say(chatId, `Бот @${username} удалён.`));
    }
  }
}

/* ---------- Разбор входящих ---------- */

// Команда: «/newbot», «/newbot@botfather» → «newbot».
function commandOf(text: string): string | null {
  const match = /^\/([A-Za-z0-9_]+)(?:@botfather)?(?:\s|$)/i.exec(text);
  return match ? match[1].toLowerCase() : null;
}

async function runCommand(owner: Owner, chatId: string, command: string): Promise<void> {
  switch (command) {
    case "start":
    case "help":
      clearDialog(owner.id);
      return void (await say(chatId, helpText(), MENU));
    case "cancel":
      clearDialog(owner.id);
      return void (await say(chatId, "Действие отменено. Что дальше? /help"));
    case "newbot": {
      if (botsOf(owner.id).length >= MAX_BOTS_PER_USER) {
        return void (await say(chatId, `У вас уже ${MAX_BOTS_PER_USER} ботов — это предел. Удалите ненужного: /deletebot`));
      }
      const limited = await hitRateLimit(`newbot:${owner.id}`, 5, 3600);
      if (!limited.ok) return void (await say(chatId, "Вы создаёте ботов слишком часто. Попробуйте через час."));
      setDialog(owner.id, "newbot:name");
      return void (await say(chatId, `Создаём нового бота. Как его назвать? Это имя увидят в списке чатов (до ${MAX_BOT_NAME} символов).`));
    }
    case "mybots": {
      clearDialog(owner.id);
      const list = botsList(owner.id);
      return void (await say(chatId, list.text, list.keyboard));
    }
    default:
      if (command in ACTION_PROMPTS) return void (await pickBot(owner, chatId, command, ACTION_PROMPTS[command]));
      return void (await say(chatId, "Не знаю такой команды. Список: /help"));
  }
}

async function onMessage(message: Row): Promise<void> {
  const from = message.from as { id?: string; is_bot?: boolean } | undefined;
  const chat = message.chat as { id?: string; type?: string } | undefined;
  if (!from?.id || from.is_bot || !chat?.id || chat.type !== "private") return;
  const owner: Owner = { id: from.id };
  const chatId = chat.id;
  const text = typeof message.text === "string" ? message.text.trim() : "";
  const dialog = dialogOf(owner.id);

  // Список команд («start - …») в шаге setcommands бывает похож на команду: там особая только /cancel.
  const command = commandOf(text);
  if (command && !(dialog?.step === "set:commands" && command !== "cancel")) {
    return void (await runCommand(owner, chatId, command));
  }

  if (!dialog) {
    if (text) await say(chatId, "Не понял вас. Список команд: /help");
    return;
  }
  if (dialog.step === "newbot:name") return void (await newBotName(owner, chatId, text));
  if (dialog.step === "newbot:username") return void (await newBotUsername(owner, chatId, text, dialog));
  if (dialog.step.startsWith("set:")) return void (await setValue(owner, chatId, text, dialog, message));
  if (dialog.step.startsWith("pick:")) {
    // Логин бота текстом вместо нажатия кнопки.
    const action = dialog.step.slice("pick:".length);
    const handle = text.toLowerCase().replace(/^@/, "");
    const chosen = botsOf(owner.id).find(({ user }) => user.username === handle);
    if (!chosen) return void (await say(chatId, "Не нашёл среди ваших ботов такого. Выберите кнопкой или пришлите логин ещё раз (/cancel — отмена)."));
    return void (await startAction(owner, chatId, action, chosen.user.id));
  }
}

async function onCallback(query: Row): Promise<void> {
  const from = query.from as { id?: string } | undefined;
  const message = query.message as { message_id?: string; chat?: { id?: string } } | undefined;
  const data = typeof query.data === "string" ? query.data : "";
  if (!from?.id || !message?.chat?.id || !message.message_id) return;
  const owner: Owner = { id: from.id };
  const chatId = message.chat.id;
  const [kind, a, b] = data.split(":");

  if (kind === "cmd") {
    if (a === "mybots") {
      clearDialog(owner.id);
      const list = botsList(owner.id);
      editMessage(message.message_id, list.text, list.keyboard);
    } else {
      await runCommand(owner, chatId, a);
    }
  } else if (kind === "bot") {
    const card = ownedBot(owner, a) ? botCard(a) : null;
    if (card) editMessage(message.message_id, card.text, card.keyboard);
    else await say(chatId, "Такого бота у вас нет. Список ваших ботов: /mybots");
  } else if (kind === "act") {
    await startAction(owner, chatId, a, b);
  } else if (kind === "priv") {
    if (ownedBot(owner, b)) {
      setBotPrivacy(b, a === "off");
      clearDialog(owner.id);
      await say(chatId, a === "off" ? "Приватность выключена: в группах бот видит все сообщения." : "Приватность включена: в группах бот видит только команды, упоминания и ответы на его сообщения.");
    }
  }
}

// Точка входа: события из bot-updates.ts (message и callback_query).
export async function handleBotFatherUpdate(update: Row): Promise<void> {
  try {
    if (update.message) await onMessage(update.message as Row);
    else if (update.callback_query) await onCallback(update.callback_query as Row);
  } finally {
    // Кнопка не должна «крутиться»: клиент ждёт ответа на нажатие.
    const query = update.callback_query as Row | undefined;
    if (query && typeof query.id === "string") answerCallback(query.id, {});
  }
}
