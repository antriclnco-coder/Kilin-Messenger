import { isInviteCode } from "@/lib/group-extras";

/*
  Ссылка-приглашение в группу (её отдаёт «Пригласить по ссылке» в iOS).
  Страница только передаёт ссылку в приложение (kilin://join/<код>),
  а если оно не установлено — так и пишет. Название группы не показываем:
  по ссылке без входа нельзя узнать, что за группа.
*/

export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  if (!isInviteCode(code)) {
    return new Response("Не найдено", { status: 404 });
  }
  const appLink = `kilin://join/${encodeURIComponent(code)}`;
  const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Приглашение в группу Kilin</title>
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
  <h1>Приглашение в группу</h1>
  <p>Вас пригласили в группу в мессенджере Kilin</p>
  <a href="${appLink}">Открыть в приложении</a>
</main>
<script>location.href = ${JSON.stringify(appLink)};</script>
</body>
</html>`;
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}
