/*
  Маленький перевод Markdown в HTML — только то, что есть в docs/bots.md:
  заголовки, абзацы, списки, таблицы, блоки и фрагменты кода, жирный
  шрифт, ссылки. Весь текст экранируется, ссылки — только http(s),
  якоря (#…) и относительные, поэтому страница безопасна даже при чужом тексте.
*/

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Якорь заголовка — как на GitHub: строчные буквы, пробелы → «-», знаки препинания убраны.
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/`/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
}

function safeUrl(url: string): string | null {
  const trimmed = url.trim();
  return /^(https?:\/\/|#|\/(?!\/)|[A-Za-z0-9_./-]+$)/i.test(trimmed) ? trimmed : null;
}

function inline(source: string): string {
  const codes: string[] = [];
  // Фрагменты кода прячем, чтобы разметка внутри них не срабатывала.
  let text = source.replace(/`([^`]+)`/g, (_, code: string) => {
    codes.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  text = escapeHtml(text);
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (whole, label: string, url: string) => {
    const href = safeUrl(url.replace(/&amp;/g, "&"));
    return href ? `<a href="${escapeHtml(href)}">${label}</a>` : whole;
  });
  return text.replace(/\u0000(\d+)\u0000/g, (_, index: string) => codes[Number(index)] ?? "");
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

export function markdownToHtml(markdown: string): { html: string; title: string } {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let title = "Документация";
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Блок кода.
    const fence = /^```(\S*)\s*$/.exec(line);
    if (fence) {
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) code.push(lines[i++]);
      i += 1;
      out.push(`<pre><code${fence[1] ? ` class="lang-${escapeHtml(fence[1])}"` : ""}>${escapeHtml(code.join("\n"))}</code></pre>`);
      continue;
    }

    // Заголовок.
    const heading = /^(#{1,4})\s+(.+?)\s*$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      if (level === 1) title = heading[2].replace(/`/g, "");
      out.push(`<h${level} id="${escapeHtml(slugify(heading[2]))}">${inline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    // Таблица: строка заголовка, разделитель, строки.
    if (line.includes("|") && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1] ?? "")) {
      const head = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") rows.push(splitRow(lines[i++]));
      out.push(
        `<div class="table"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`,
      );
      continue;
    }

    // Список (маркированный или нумерованный), вложенность — отступом в два пробела и больше.
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
        let item = lines[i].replace(/^\s*([-*]|\d+\.)\s+/, "");
        i += 1;
        // Продолжение пункта на следующих строках с отступом.
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*]|\d+\.)\s+/.test(lines[i])) item += ` ${lines[i++].trim()}`;
        items.push(`<li>${inline(item)}</li>`);
      }
      out.push(`<${ordered ? "ol" : "ul"}>${items.join("")}</${ordered ? "ol" : "ul"}>`);
      continue;
    }

    if (line.trim() === "") {
      i += 1;
      continue;
    }

    // Абзац: строки до пустой или до начала другого блока.
    const paragraph: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(#{1,4}\s|```)/.test(lines[i]) &&
      !/^\s*([-*]|\d+\.)\s+/.test(lines[i]) &&
      !(lines[i].includes("|") && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1] ?? ""))
    ) {
      paragraph.push(lines[i++].trim());
    }
    out.push(`<p>${inline(paragraph.join(" "))}</p>`);
  }
  return { html: out.join("\n"), title };
}

export function docsPage(markdown: string): string {
  const { html, title } = markdownToHtml(markdown);
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; --fg: #1c1c1e; --muted: #6b6b70; --bg: #fff; --code: #f2f2f7; --line: #e0e0e6; --accent: #0a84ff; }
  @media (prefers-color-scheme: dark) { :root { --fg: #f2f2f7; --muted: #a0a0a8; --bg: #1c1c1e; --code: #2c2c2e; --line: #3a3a3c; --accent: #64b5ff; } }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.6 -apple-system, system-ui, "Segoe UI", sans-serif; }
  main { max-width: 860px; margin: 0 auto; padding: 24px 16px 80px; }
  h1 { font-size: 2rem; margin: 0 0 8px; } h2 { margin-top: 2.4rem; padding-top: 0.8rem; border-top: 1px solid var(--line); } h3 { margin-top: 1.8rem; }
  a { color: var(--accent); text-decoration: none; } a:hover { text-decoration: underline; }
  code { background: var(--code); border-radius: 6px; padding: 0.1em 0.35em; font: 0.9em ui-monospace, SFMono-Regular, Menlo, monospace; }
  pre { background: var(--code); border-radius: 10px; padding: 14px 16px; overflow-x: auto; line-height: 1.45; }
  pre code { background: none; padding: 0; font-size: 0.85rem; }
  .table { overflow-x: auto; } table { border-collapse: collapse; width: 100%; font-size: 0.93rem; }
  th, td { border: 1px solid var(--line); padding: 6px 10px; text-align: left; vertical-align: top; } th { background: var(--code); }
  li { margin: 0.25em 0; }
</style>
</head>
<body>
<main>
${html}
</main>
</body>
</html>`;
}
