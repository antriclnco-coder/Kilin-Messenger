import { readFile } from "node:fs/promises";
import path from "node:path";
import { publicBaseUrl } from "@/lib/bots";
import { docsPage } from "@/lib/markdown-html";

/*
  Руководство для разработчиков ботов — страница из docs/bots.md прямо на
  сервере Kilin (на неё ссылается BotFather). Адрес сервера в примерах
  подставляется из KILIN_PUBLIC_URL.
*/

export async function GET() {
  let source: string;
  try {
    const dir = process.env.KILIN_DOCS_DIR ?? path.join(process.cwd(), "docs");
    source = await readFile(path.join(dir, "bots.md"), "utf-8");
  } catch {
    return new Response("Документация недоступна", { status: 404 });
  }
  const html = docsPage(source.replaceAll("{{BASE_URL}}", publicBaseUrl()));
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=300" },
  });
}
