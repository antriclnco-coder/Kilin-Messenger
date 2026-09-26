// Проверка, что сервер жив: для скриптов установки и мониторинга.
export function GET() {
  return Response.json({ ok: true });
}
