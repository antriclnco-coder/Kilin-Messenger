/*
  Запасной приём «Поделиться → Kilin», если service worker ещё не
  перехватывает запросы (первый запуск): текст и ссылку передаём в чат
  через адрес, файл так не передать — его примет service worker в следующий раз.
*/

function redirectWith(request: Request, parts: (string | null)[]) {
  const text = parts.filter((p): p is string => !!p && p.trim().length > 0).join("\n").slice(0, 1000);
  const target = new URL("/chat", request.url);
  if (text) target.searchParams.set("shareText", text);
  return Response.redirect(target, 303);
}

export async function POST(request: Request) {
  let form: FormData | null = null;
  try {
    form = await request.formData();
  } catch {
    // Пустая или непонятная форма — просто открываем чаты.
  }
  const get = (key: string) => {
    const value = form?.get(key);
    return typeof value === "string" ? value : null;
  };
  return redirectWith(request, [get("title"), get("text"), get("url")]);
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  return redirectWith(request, [params.get("title"), params.get("text"), params.get("url")]);
}
