import { isUsernameAvailable, USERNAME_PATTERN } from "@/lib/auth";

export async function GET(request: Request) {
  const username = new URL(request.url).searchParams.get("u") ?? "";
  const normalized = username.trim().toLowerCase();

  if (!USERNAME_PATTERN.test(normalized)) {
    return Response.json(
      { available: false, reason: "3–20 символов: латиница, цифры и _" },
    );
  }

  const available = await isUsernameAvailable(normalized);
  return Response.json({
    available,
    reason: available ? null : "Это имя уже занято",
  });
}
