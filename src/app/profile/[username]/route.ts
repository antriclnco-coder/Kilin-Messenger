import { USERNAME_PATTERN } from "@/lib/auth";

/*
  Ссылка на профиль (её отдаёт кнопка «Поделиться» в iOS-приложении).
  Веб-версии больше нет: страница только передаёт ссылку в приложение
  (kilin://profile/<username>), а если оно не установлено — так и пишет.
*/

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ username: string }> },
) {
  const { username } = await params;
  if (!USERNAME_PATTERN.test(username)) {
    return new Response("Не найдено", { status: 404 });
  }
  const appLink = `kilin://profile/${encodeURIComponent(username)}`;
  const name = escapeHtml(username);
  const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>@${name} в Kilin</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center;
         font: 17px/1.4 -apple-system, system-ui, sans-serif; text-align: center; padding: 16px; }
  a { display: inline-block; margin-top: 16px; padding: 12px 24px; border-radius: 999px;
      background: #0a84ff; color: #fff; text-decoration: none; font-weight: 600; }
  p { color: GrayText; }
</style>
</head>
<body>
<main>
  <h1>@${name}</h1>
  <p>Профиль в мессенджере Kilin</p>
  <a href="${appLink}">Открыть в приложении</a>
</main>
<script>location.href = ${JSON.stringify(appLink)};</script>
</body>
</html>`;
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}
