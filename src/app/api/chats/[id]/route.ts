import { getUserFromRequest } from "@/lib/auth";
import {
  addChannelMembers,
  addGroupMembers,
  getChatInfo,
  leaveGroup,
  removeGroupMember,
  setChatMuted,
  setGroupAdmin,
  updateGroup,
} from "@/lib/chat-store";
import { setChatPinned } from "@/lib/chat-extras";
import {
  deleteChannel,
  isChannel,
  leaveChannel,
  removeChannelMember,
  setChannelAdmin,
  transferChannel,
  updateChannel,
  type ChannelRightsView,
} from "@/lib/channels";
import { groupInviteLink } from "@/lib/group-extras";

type Ctx = { params: Promise<{ id: string }> };

// Информация о чате: для группы — название, аватар, участники, админы.
export async function GET(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  const { id } = await ctx.params;
  const info = await getChatInfo(id, user.id);
  if (!info) {
    return Response.json({ error: "Чат не найден" }, { status: 404 });
  }
  return Response.json({ chat: info });
}

// Действия над чатом: мьют, закрепление, участники, админы, название/аватар, выход.
export async function POST(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  let body: {
    action?: string;
    muted?: boolean;
    usernames?: string[];
    memberId?: string;
    admin?: boolean;
    title?: string;
    avatar?: string | null;
    emoji?: string | null;
    color?: string | null;
    gradient?: number | null;
    // Только у каналов.
    description?: string;
    username?: string | null;
    signatures?: boolean;
    protectedContent?: boolean;
    rights?: Partial<ChannelRightsView>;
  };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  const { id } = await ctx.params;
  const channel = isChannel(id);
  let result:
    | { ok: true }
    | { ok: false; reason: string }
    | { ok: true; added: string[]; skipped: string[] }
    | { ok: true; code: string };
  switch (body.action) {
    case "mute":
    case "unmute":
      result = await setChatMuted(id, user.id, body.action === "mute");
      break;
    case "pin":
    case "unpin":
      result = await setChatPinned(id, user.id, body.action === "pin");
      break;
    case "update":
      if (channel) {
        if (
          (body.title !== undefined && typeof body.title !== "string") ||
          (body.description !== undefined && typeof body.description !== "string") ||
          (body.username != null && typeof body.username !== "string")
        ) {
          return Response.json({ error: "Некорректный запрос" }, { status: 400 });
        }
        result = await updateChannel(id, user.id, {
          title: body.title,
          description: body.description,
          username: body.username,
          avatar: body.avatar,
          emoji: body.emoji,
          color: body.color,
          gradient: body.gradient,
          signatures: typeof body.signatures === "boolean" ? body.signatures : undefined,
          protectedContent: typeof body.protectedContent === "boolean" ? body.protectedContent : undefined,
        });
        break;
      }
      result = await updateGroup(id, user.id, {
        title: body.title,
        avatar: body.avatar,
        emoji: body.emoji,
        color: body.color,
        gradient: body.gradient,
      });
      break;
    case "addMembers":
      if (channel) {
        result = await addChannelMembers(id, user.id, Array.isArray(body.usernames) ? body.usernames.map(String) : []);
        break;
      }
      result = await addGroupMembers(id, user.id, body.usernames ?? []);
      break;
    case "removeMember":
    case "unbanMember":
      if (typeof body.memberId !== "string") {
        return Response.json({ error: "Некорректный запрос" }, { status: 400 });
      }
      if (channel) {
        result = await removeChannelMember(id, user.id, body.memberId, body.action === "unbanMember");
        break;
      }
      if (body.action === "unbanMember") return Response.json({ error: "Неизвестное действие" }, { status: 400 });
      result = await removeGroupMember(id, user.id, body.memberId);
      break;
    case "setAdmin":
      if (typeof body.memberId !== "string") {
        return Response.json({ error: "Некорректный запрос" }, { status: 400 });
      }
      if (channel) {
        result = await setChannelAdmin(id, user.id, body.memberId, body.admin === true, body.rights);
        break;
      }
      result = await setGroupAdmin(id, user.id, body.memberId, body.admin === true);
      break;
    case "leave":
      result = channel ? await leaveChannel(id, user.id) : await leaveGroup(id, user.id);
      break;
    // Каналы: передать владельцу другому и удалить канал (только владелец).
    case "transferOwner":
      if (typeof body.memberId !== "string" || !channel) {
        return Response.json({ error: "Некорректный запрос" }, { status: 400 });
      }
      result = await transferChannel(id, user.id, body.memberId);
      break;
    case "deleteChannel":
      if (!channel) return Response.json({ error: "Некорректный запрос" }, { status: 400 });
      result = await deleteChannel(id, user.id);
      break;
    // Ссылка-приглашение: создать (или получить действующую) и заменить новой.
    case "inviteLink":
    case "resetInviteLink":
      result = await groupInviteLink(id, user.id, body.action === "resetInviteLink");
      break;
    default:
      return Response.json({ error: "Неизвестное действие" }, { status: 400 });
  }

  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }
  if ("code" in result) return Response.json({ ok: true, code: result.code });
  if ("skipped" in result) return Response.json({ ok: true, added: result.added, skipped: result.skipped });
  return Response.json({ ok: true });
}
