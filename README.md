# Kilin Messenger (beta)

Next.js 16 (App Router, Turbopack) + TypeScript + Tailwind 4.

The app renders a blank white page. `src/app/page.tsx` returns `null` — that is
where the page goes.

## Commands

```bash
npm run dev
```

```bash
npm run build
```

```bash
npm run lint
```

There is no test runner yet.

## Layout

- `src/app/layout.tsx` — root layout and page metadata.
- `src/app/page.tsx` — returns `null`.
- `src/app/globals.css` — white background, black text. That is all of it.
- `skills/` — design skills. See `CLAUDE.md`; they are read on any UI work.