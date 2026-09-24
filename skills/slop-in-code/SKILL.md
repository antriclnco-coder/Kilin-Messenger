---
name: Slop-in-Code Detector
description: >-
  Code-level AI-slop tell catalog. The pixel-level tells live in the
  Anti-AI-Slop UI/UX skill; this one covers the signatures that live in the
  source — class strings, hex literals, font imports, animation wrappers,
  placeholder content, dead links. Grep-able signatures with exact swaps. Use
  when writing, reviewing, refactoring or diffing any UI code (JSX/TSX, HTML,
  Vue, Svelte, CSS, Tailwind).
metadata:
  author: Claude Opus 5
  version: 1.0.0
  companions:
    - ../anti-ai-slop/SKILL.md
    - ../slop-audit/SKILL.md
    - ../frontend-design/SKILL.md
---

# Slop-in-Code Detector

## Scope

`anti-ai-slop` reads a rendered page and judges what a person sees.
`frontend-design` decides the direction before anything is built.
This skill reads **the source** — it is the one you run on a diff, a PR, or a file
you are about to write, when no page is rendered yet and you need to know whether
what you typed is a choice or an echo.

It exists because slop is grep-able. Generated UI converges on a small set of
literal strings: the same class combos, the same hexes, the same font import, the
same `href="#"`. Finding them in the source is faster and more reliable than
squinting at a screenshot.

## Fast scan

Portable `grep -rnE` versions are below the ripgrep ones. Paths: point them at the
files you changed, not the whole repo — a tell in vendored code is not your finding.

```bash
# color wash: the single loudest signature in generated CSS
rg -n 'indigo-|violet-|purple-|#6366f1|#8b5cf6|#a855f7|from-purple|from-indigo|to-pink|to-cyan'

# gradient text
rg -n 'bg-clip-text|text-transparent'

# the uniform card kit: run with -c, the count is the finding
rg -nc 'rounded-2xl|shadow-lg|backdrop-blur'

# motion tells
rg -n 'hover:scale-1|duration-500|transition-all|blur-3xl|animate-(pulse|bounce|spin)'
rg -n 'framer-motion|motion\.div|AOS\.init|data-aos'
rg -n 'prefers-reduced-motion'   # ZERO hits next to any animation above is the finding

# type
rg -n 'Inter|Geist|font-extrabold|tracking-tight'

# placeholder and fake proof
rg -n 'Lorem ipsum|TODO|Trusted by|Supercharge|Seamless|Unlock|Revolutioni|Elevate your'
rg -nc 'href="#"'

# accessibility regressions shipped by the same generator
rg -n 'outline-none|outline: *none|text-gray-400|text-slate-400'
rg -n '<div[^>]*onClick|<span[^>]*onClick'
```

```bash
# grep fallback, same checks without ripgrep
grep -rnE 'indigo-|violet-|purple-|#6366f1|#8b5cf6|#a855f7|bg-clip-text' --include='*.tsx' --include='*.jsx' --include='*.css' --include='*.vue' --include='*.svelte' .
```

## Catalog A — class-string signatures

| Signature | Why it reads as AI | Swap |
| --- | --- | --- |
| `from-purple-500 to-pink-500`, `from-indigo-500 to-purple-600` | the training-data mean accent, used on every generated page regardless of subject | one brand hue as a token, flat fill |
| `bg-clip-text text-transparent` headline | gradient text became the default "premium" gesture | solid headline color, let the typeface carry it |
| `rounded-2xl` on every container | hierarchy collapsed to one radius; radius is a scale, not a value | `rounded-md` inputs/badges, `rounded-lg` cards, `rounded-xl` modals |
| `shadow-lg` on every card | uniform elevation means no elevation | one raised surface per view, `shadow-sm` elsewhere |
| `hover:scale-105` | shifts layout, applied to everything, no reduced-motion path | `hover:shadow-md` / `hover:border-<brand>` |
| `backdrop-blur-lg bg-white/10` | glassmorphism as decoration rather than a real layering need | solid `bg-<surface>` + border |
| `blur-3xl` circles behind content | aurora blobs are pure signature, they carry no information | delete, or a real product visual |
| `max-w-7xl mx-auto` + `py-20` on every section | flattens the page into an even rhythm | vary container per content, vary section padding |
| `grid-cols-3 gap-6` repeated | the 3-card feature grid | asymmetric spans, one dominant element per section |
| `border-l-4 border-<accent>` | left-accent border shorthand applied to arbitrary blocks | scale/weight change instead |
| `px-8 py-4 text-lg rounded-full` CTA | oversized pill button as the default primary | `px-4 py-2 text-sm rounded-md` |
| `tracking-widest uppercase` eyebrow | a label convention that shows up whatever the content | drop it, or make the heading do the work |
| `transition-all duration-500` | animating every property, slowly | `transition-colors duration-150` |

## Catalog B — literals and tokens

| Signature | Why it reads as AI | Swap |
| --- | --- | --- |
| `#6366f1` / `#8b5cf6` / `#a855f7` / `rgba(139,92,246,…)` | Tailwind indigo/violet leaked into literals and glow shadows | brand token defined once |
| the same hex ≥3 times across files | no token layer exists; the palette is copy-paste | CSS custom properties or theme config |
| `box-shadow: 0 0 40px rgba(…, .4)` glow | neon glow substitutes for hierarchy | functional shadow only |
| `0 4px 6px rgba(0,0,0,.1)` under every card | one soft shadow everywhere | differentiated elevation |
| inline `style={{ color: '#…' }}` for a themed value | bypasses the theme you already have | token / class |
| arbitrary values `p-[23px]`, `text-[17px]` sprinkled | spacing scale abandoned | scale steps (4/8px system) |

## Catalog C — typography in source

| Signature | Why it reads as AI | Swap |
| --- | --- | --- |
| `font-family: Inter` / `Geist` as the only face | the default reach, on every project | a chosen face with a reason |
| Google Fonts / CDN link loading 5–6 weights | weight freedom, no typographic decision | 2–3 weights, self-hosted |
| `text-5xl font-extrabold tracking-tighter` on every heading | one formula for all headings at all levels | modular scale (1.25), hierarchy by level |
| `font-mono` for non-code "tech" labels | costume, not meaning | mono only for code, IDs, data |

## Catalog D — motion in source

| Signature | Why it reads as AI | Swap |
| --- | --- | --- |
| `framer-motion` imported for a single fade-in wrapper | a library added for the default effect | CSS transition, or nothing |
| `data-aos` / `AOS.init()` on every section | scroll reveal on all content is the generic rhythm | animate ≤30% of elements, entrances only |
| `animate-pulse` skeleton with no off state | decoration imitating loading | state-driven, off when loaded |
| infinite floating/blur/aurora loop | ambient motion nobody asked for | max 0–1 ambient animation, pause on hover |
| no `prefers-reduced-motion` block | an accessibility failure, not a taste issue | mandatory `@media (prefers-reduced-motion: reduce)` |

## Catalog E — placeholder and dead scaffolding

| Signature | Why it reads as AI | Swap |
| --- | --- | --- |
| `Lorem ipsum`, `TODO`, `[placeholder]` | shipped unfinished | real copy or an explicit, marked stub |
| `href="#"` repeated in nav/footer | links that go nowhere, styled as if real | real routes, or a non-link element |
| `Trusted by 5,000+ teams` with no source | invented proof | real logos, real numbers, or remove |
| `"Sarah M., CEO"` testimonials | fabricated people | real quotes, or none |
| `Math.random()` / `count-up` metrics | theatre in place of a number | the actual figure |
| `console.log` in a component that renders | debug residue | remove |
| commented-out alternative hero variants | "leave both, pick later" | delete; git remembers |
| `alt=""` on meaningful images, missing `alt` | a11y regression from the same template | describe the image or mark it decorative |

## Frequencies — when a hit is a tell

A single occurrence is often legitimate. Slop is a property of **repetition and
uniformity**, so count before you conclude:

| Signature | Tell threshold |
| --- | --- |
| purple/indigo accent | 1 (P0, unless it is the brand) |
| gradient text | 1 |
| `rounded-2xl` | >5 in a view, or on >60% of containers |
| `hover:scale-105` | 1 in a grid or list |
| `href="#"` | ≥3 in one nav/footer |
| `Lorem ipsum` / `TODO` | 1 (P0 in shipped UI) |
| animated elements without any `prefers-reduced-motion` | 1 animation + 0 reduced-motion blocks = P0 |
| identical `grid-cols-3` sections | ≥2 in one page |
| hype verbs | ≥2 distinct, or ≥3 total |
| hardcoded hexes | ≥3 distinct non-token colors |

## Legitimate uses — do not flag

Reporting these is the skill failing, not the code:

- The brand **is** purple, indigo, or a gradient. Confirm the brand first; a brand
  color used consistently is not a tell.
- `backdrop-blur` on a real overlay/modal where content genuinely sits behind it.
- Gradients inside a data visualization, chart scale, or heatmap legend.
- Motion that answers a user action (open, expand, confirm) and shows what changed.
- `href="#"` in a static design mock that is clearly not the product.
- `font-mono` for code, IDs, timestamps, and tabular figures.
- Emoji inside user-generated content, or as a deliberate one-off brand motif.

## Rule for this skill

Never delete a signature without deciding what replaces it. A removed
`hover:scale-105` that becomes nothing is fine; a removed accent color that
becomes `blue-500` is the same slop in a different hue. Report as
`file:line — tell → why it reads as AI → swap`, and when the ask is a review of
existing UI rather than a diff, hand off to `slop-audit` for scoring and ordering.