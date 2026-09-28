import { getUserFromRequest } from "@/lib/auth";
import {
  addGroupMembers,
  getChatInfo,
  leaveGroup,
  removeGroupMember,
  setChatMuted,
  setGroupAdmin,
  updateGroup,
} from "@/lib/chat-store";
import { setChatPinned } from "@/lib/chat-extras";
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
  };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  const { id } = await ctx.params;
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
      result = await updateGroup(id, user.id, {
        title: body.title,
        avatar: body.avatar,
        emoji: body.emoji,
        color: body.color,
        gradient: body.gradient,
      });
      break;
    case "addMembers":
      result = await addGroupMembers(id, user.id, body.usernames ?? []);
      break;
    case "removeMember":
      if (typeof body.memberId !== "string") {
        return Response.json({ error: "Некорректный запрос" }, { status: 400 });
      }
      result = await removeGroupMember(id, user.id, body.memberId);
      break;
    case "setAdmin":
      if (typeof body.memberId !== "string") {
        return Response.json({ error: "Некорректный запрос" }, { status: 400 });
      }
      result = await setGroupAdmin(id, user.id, body.memberId, body.admin === true);
      break;
    case "leave":
      result = await leaveGroup(id, user.id);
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
