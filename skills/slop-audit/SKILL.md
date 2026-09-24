---
name: Slop Audit Protocol
description: >-
  A repeatable procedure for reviewing existing UI for AI-slop: ground-truth the
  brief first, run the two-second glance test, inventory tells by frequency,
  score the page 0-100, then remediate in decision-before-swap order and report
  as file:line findings. The tells catalogs say what to look for; this says how
  to review, score, order and report. Use when asked to audit, review, grade, or
  de-slop an existing interface, or before shipping a generated page.
metadata:
  author: Claude Opus 5
  version: 1.0.0
  companions:
    - ../anti-ai-slop/SKILL.md
    - ../slop-in-code/SKILL.md
    - ../frontend-design/SKILL.md
---

# Slop Audit Protocol

`anti-ai-slop` is a list of tells. `slop-in-code` finds them in a diff. This is
the procedure for the harder case: someone hands you an existing interface and
asks whether it reads as machine-made, and what to do about it.

Follow the passes in order. Skipping pass 0 is the most common way an audit goes
wrong — you end up flagging the brand color.

## Pass 0 — ground truth (before looking at anything)

Answer in one line each, and keep the answers as the yardstick for every finding:

- **What is this thing, and who is it for?** If the brief doesn't say, propose an
  answer and state it as an assumption.
- **Is there an existing brand?** Colors, typeface, tone. A purple brand makes
  purple not a tell. Flagging the brand is the audit failing, not the page.
- **Is there an existing design system?** If the repo already has tokens, the
  finding is "used a literal instead of the token", not "chose a bad color".
- **Is this greenfield or established?** Established pages are judged against
  their own system; new pages against the defaults.

## Pass 1 — the two-second glance, before reading code

Look at the rendered page (screenshot, or render it) for two seconds and write
down **the first three things you noticed**. Those are the tells that matter.
Everything you find afterwards by reading code is negotiation; the glance test is
the verdict, because that is how a real visitor meets the page.

If you cannot render it, say so in the report — a code-only audit is a different,
weaker claim, and the report should not imply it saw the page.

## Pass 2 — frequency inventory, not presence

Walk the axes and **count**. Slop is a property of repetition and uniformity: one
`rounded-xl` is a choice, eleven of them is a missing decision.

| Axis | Count these |
| --- | --- |
| Color | distinct non-token hues, gradient elements, accent hue identity |
| Type | faces, weights loaded, heading-size distinctness, line lengths |
| Layout | container widths used, section-padding values, grid shapes, symmetric vs asymmetric section count |
| Copy | hype verbs, generic CTAs ("Get Started", "Learn More"), invented metrics, fake testimonials |
| Motion | animated-element share, transition durations, reduced-motion handling |
| Code | literal hexes, uniform radius/shadow, dead `href="#"`, placeholder text |

Record raw counts with `file:line` anchors as you go — the report is assembled
from this list, and re-running the audit later should produce comparable numbers.

## Pass 3 — score

Each axis scores **0 = deliberate and content-specific, 50 = mixed, 100 = pure
default**. The weighted sum is the Slop Score.

| Axis | Weight | 0 looks like | 100 looks like |
| --- | --- | --- | --- |
| Color | 20 | one brand hue, 60-30-10, contrast tested in both themes | purple/indigo gradient default, low-contrast body text |
| Type | 20 | chosen face, 2–3 weights, modular scale | Inter/default sans everywhere, gradient headline |
| Layout | 20 | varied containers, ≥2 asymmetric moments, clear hierarchy | everything centered, uniform rhythm, repeated grid |
| Copy | 15 | concrete verbs, specific CTAs, real numbers | hype verbs, generic CTAs, invented proof |
| Motion | 10 | ≤30% animated, ≤200ms, reduced-motion honored | fade-in-up on all, hover-scaling everywhere, no reduced-motion |
| Code | 15 | tokens, one icon set, no dead links or placeholders | literal hexes, uniform radius, `href="#"`, Lorem ipsum |

**Floor rule:** if the Instant-Death Signature from `anti-ai-slop` is present
(3+ tells visible at once), the score is **70 or higher regardless of the axis
detail**. A good typeface cannot rescue a canonical slop page — that is the whole
point of the signature.

| Score | Reading |
| --- | --- |
| 0–20 | distinctive; a designer can name what makes it this product |
| 21–40 | deliberate, with a few unexamined defaults — **the target band** |
| 41–60 | reads generated on second look |
| 61–80 | reads generated in two seconds |
| 81–100 | canonical slop |

## Pass 4 — remediate in the right order

Fix in this sequence. The order is the point: swapping values before the
decisions exist means repainting twice.

1. **Decisions** (block everything else) — palette, typeface, layout concept,
   copy voice. Do this per `frontend-design`: tokens first, as concrete hexes and
   named faces, not adjectives.
2. **Mechanical swaps** — the grep-able signatures in `slop-in-code`: literal
   hexes to tokens, uniform radius to a scale, `hover:scale-105` to a color
   transition, dead links removed.
3. **Structural rework** — only after 1 and 2: varied containers, asymmetric
   moments, one dominant element per section, rewritten copy.
4. **Accessibility pass** — reduced-motion, focus states, contrast, alt text.
   Do this **last but never skip it**: a11y failures are P0 in the report but they
   are cheapest to fix once the color and structure have stopped moving.

## Pass 5 — the report

Cap at ~12 findings, P0 first, and never pad it. Format:

```
src/Hero.tsx:14 — bg-gradient-to-r from-indigo-500 to-purple-500 on the H1
  why: the default generated accent; the gradient substitutes for a hierarchy
       the page never states
  fix: solid brand hue; let the headline size carry the emphasis   [P0]

src/Hero.tsx:31 — two symmetric CTAs, filled + ghost
  why: the dual-CTA hero is the instant-death signature
  fix: one primary action; secondary as a text link                [HIGH]

app/globals.css — no prefers-reduced-motion block; 7 animated elements
  why: a11y failure, not a taste call
  fix: reduced-motion media query, entrances only                  [P0]
```

Then two short sections:

- **First 20 minutes** — the 2–3 changes with the highest score impact per unit
  of work. Usually: kill the gradient accent, pick one typeface, remove the fake
  proof. This is what most readers actually act on.
- **Not findings** — things you checked and cleared, and anything you flagged as
  ambiguous. Pre-empts the "you missed X" reply and documents the brand exception.

## Pass 6 — re-audit and the slop budget

Re-score after the fixes with the same rubric and the same counts. The goal is
**below the 41 line**, not zero.

Zero is sterile, and chasing it produces its own tell: a page that has carefully
avoided every default and committed to nothing. You may spend **2–3 common tells
deliberately** — a gradient, a card grid, an uppercase label — if you can say why
it is right for this brief. The failure is not using a default; it is using one
you never examined.

## How audits go wrong

- **Cosmetic-only findings.** A list of class swaps with no palette or voice
  decision underneath it. The page scores the same afterwards.
- **Redesigning when asked to review.** The ask is a report. Offer the rework, do
  not perform it.
- **Flagging the brand.** Pass 0 exists to prevent this.
- **Taste-policing.** Every finding needs a reason tied to this brief. "I wouldn't
  do that" is not a finding.
- **Unordered dumps.** 40 findings with no priority is not an audit; it is a
  transcript. Cap it and rank it.
- **A11y ranked as minor.** Contrast, focus, reduced-motion, and alt text are P0
  and belong in the first 20 minutes, not an appendix.
- **Claiming a glance test you didn't run.** If nothing was rendered, say so.