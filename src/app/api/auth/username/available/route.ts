import { getUserFromRequest, isUsernameAvailable, USERNAME_PATTERN } from "@/lib/auth";

export async function GET(request: Request) {
  const username = new URL(request.url).searchParams.get("u") ?? "";
  const normalized = username.trim().toLowerCase();

  if (!USERNAME_PATTERN.test(normalized)) {
    return Response.json(
      { available: false, reason: "3–20 символов: латиница, цифры и _" },
    );
  }

  // Вошедшему пользователю его собственный логин показываем свободным.
  const me = await getUserFromRequest(request);
  const available = await isUsernameAvailable(normalized, me?.id);
  return Response.json({
    available,
    reason: available
      ? null
      : normalized.endsWith("bot")
        ? "Имена, оканчивающиеся на «bot», — для ботов"
        : "Это имя уже занято",
  });
}
