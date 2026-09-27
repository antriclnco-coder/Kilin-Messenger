#!/usr/bin/env node
/*
  Синтаксическая проверка Swift без Xcode (для облачных сессий на Linux).

  Разбирает изменённые .swift-файлы парсером tree-sitter-swift и сравнивает
  число ошибок разбора с тем же файлом в базовой версии. Сравнение, а не
  «ноль ошибок», — потому что грамматика tree-sitter знает не весь Swift 6
  и на части валидных файлов даёт ложные ошибки (см. SKILL.md). Новая
  ошибка там, где её не было, — почти всегда настоящая опечатка:
  лишняя/пропущенная скобка, «= =», оборванная строка.

    node .claude/skills/swift-syntax-check/scripts/check.mjs                    # незакоммиченное (против HEAD)
    node .claude/skills/swift-syntax-check/scripts/check.mjs --base origin/main # вся ветка (сначала git fetch origin main)
    node .claude/skills/swift-syntax-check/scripts/check.mjs --all              # все файлы против базы

  Парсер ставится один раз в ~/.cache/kilin-swift-syntax (npm, ~80 МБ).
  Это НЕ компилятор: типы, API и concurrency он не проверяет.
*/

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";

const VERSIONS = { "tree-sitter": "0.22.4", "tree-sitter-swift": "0.7.1" };
const CACHE = path.join(process.env.XDG_CACHE_HOME ?? path.join(homedir(), ".cache"), "kilin-swift-syntax");

const args = process.argv.slice(2);
const all = args.includes("--all");
const baseArg = args.includes("--base") ? args[args.indexOf("--base") + 1] : null;

const git = (...parts) => execFileSync("git", parts, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

function loadParser() {
  const marker = path.join(CACHE, "node_modules", "tree-sitter-swift", "package.json");
  const installed = existsSync(marker) && JSON.parse(readFileSync(marker, "utf8")).version === VERSIONS["tree-sitter-swift"];
  if (!installed) {
    console.error(`Ставлю парсер Swift в ${CACHE} (один раз)…`);
    mkdirSync(CACHE, { recursive: true });
    writeFileSync(path.join(CACHE, "package.json"), JSON.stringify({ private: true }));
    execFileSync(
      "npm",
      ["install", "--no-audit", "--no-fund", "--silent", ...Object.entries(VERSIONS).map(([n, v]) => `${n}@${v}`)],
      { cwd: CACHE, stdio: ["ignore", "ignore", "inherit"] },
    );
  }
  const require = createRequire(path.join(CACHE, "package.json"));
  const Parser = require("tree-sitter");
  const parser = new Parser();
  parser.setLanguage(require("tree-sitter-swift"));
  return parser;
}

// Все узлы ERROR и «пропущенные» токены, включая вложенные.
function syntaxErrors(parser, source) {
  const tree = parser.parse(source, null, { bufferSize: Math.max(1 << 16, source.length * 4) });
  const lines = source.split("\n");
  const found = [];
  const visit = (node) => {
    if (node.type === "ERROR" || node.isMissing) {
      const row = node.startPosition.row;
      found.push({ line: row + 1, text: (lines[row] ?? "").trim(), missing: node.isMissing ? node.type : null });
    }
    if (node.hasError) for (const child of node.children) visit(child);
  };
  visit(tree.rootNode);
  return found;
}

// База по умолчанию — последний коммит: проверка того, что ещё не закоммичено.
// Для ветки — общий предок с указанной веткой (--base origin/main).
function baseRef() {
  if (!baseArg) return "HEAD";
  try {
    return git("merge-base", "HEAD", baseArg);
  } catch {
    console.error(`Не нашёл ${baseArg} — сравниваю с HEAD. Может, нужен git fetch origin main?`);
    return "HEAD";
  }
}

const root = git("rev-parse", "--show-toplevel");
process.chdir(root);
const base = baseRef();

let files;
if (all) {
  files = git("ls-files", "*.swift").split("\n").filter(Boolean);
} else {
  const changed = git("diff", "--name-only", "--diff-filter=ACMR", base, "--", "*.swift").split("\n");
  const untracked = git("ls-files", "--others", "--exclude-standard", "--", "*.swift").split("\n");
  files = [...new Set([...changed, ...untracked])].filter(Boolean);
}
files = files.filter((file) => existsSync(file));

if (files.length === 0) {
  console.log(`Изменённых .swift-файлов нет (база ${base.slice(0, 12)}).`);
  process.exit(0);
}

const parser = loadParser();
let regressions = 0;
for (const file of files) {
  const now = syntaxErrors(parser, readFileSync(file, "utf8"));
  let before = [];
  try {
    before = syntaxErrors(parser, git("show", `${base}:${file}`));
  } catch {
    // Новый файл — в базе его нет, ошибок «до» тоже.
  }
  if (now.length <= before.length) {
    const note = now.length > 0 ? ` (ложные ошибки грамматики: ${now.length}, как и в базе)` : "";
    console.log(`  ✓ ${file}${note}`);
    continue;
  }
  regressions += 1;
  console.log(`  ✗ ${file}: ошибок разбора ${before.length} → ${now.length}`);
  const known = new Set(before.map((e) => e.text));
  const fresh = now.filter((e) => !known.has(e.text));
  for (const error of (fresh.length > 0 ? fresh : now).slice(0, 6)) {
    const what = error.missing ? `не хватает «${error.missing}»` : "не разбирается";
    console.log(`      строка ${error.line}: ${what}: ${error.text.slice(0, 110)}`);
  }
}

console.log(
  regressions === 0
    ? `\nSwift: новых синтаксических ошибок нет (${files.length} файл., база ${base.slice(0, 12)}).`
    : `\nSwift: ${regressions} файл. с новыми ошибками разбора — проверьте строки выше.`,
);
process.exit(regressions === 0 ? 0 : 1);
