# Pattern library

Shared building blocks for every project website. Plain CSS first, so the same classes work in Next.js, Astro or a static page. Rules and reasons live in [`DESIGN.md`](../../DESIGN.md). Open [`design/index.html`](../index.html) to see every pattern rendered.

## Files

| File | What it is |
| --- | --- |
| `tokens.css` | Colour, type, spacing and motion tokens, light and dark. The only file a project re-skins. |
| `patterns.css` | Layout and component classes. No framework, no Tailwind needed. |
| `tailwind.css` | Optional. Imports both files and exposes the colours to Tailwind v4 (`bg-page`, `text-ink`, `border-line`). |
| `react/patterns.tsx` | `SiteHeader`, `Hero`, `Section`, `Cells`, `Closing`, `SiteFooter`, `themeScript` for Next.js. Server components, no client code. |
| `astro/*.astro` | The same seven pieces for Astro, using slots. |

## Required skin for both frameworks

This copy of `tokens.css` reads Recall's palette. Copy [the skin](../../src/styles/landing/tokens.css) alongside it as `skin.css` and import it after the pattern styles, or map the roles to your own palette before use. [Recall's base stylesheet](../../src/styles/landing/base.css) shows the import order and reduced-motion rules. Keep a visible keyboard outline for inputs as in the [guide](../index.html).

The two sample theme helpers assume readable storage containing only `light`, `dark` or no value. For Auto and blocked storage, follow [Recall's pre-paint script](../../src/components/landing/ThemeScript.astro) instead.

## Adopt in Next.js

1. Copy `design/patterns` into the project, for example to `src/design`.
2. In `globals.css`: `@import "tailwindcss";` then `@import "../design/tailwind.css";`. Without Tailwind, import `tokens.css` and `patterns.css`.
3. Load the two fonts with `next/font` as the variables `--font-words` and `--font-data` on `<html>`.
4. Put `<script dangerouslySetInnerHTML={{ __html: themeScript("<project>-theme") }} />` in `<head>` and `suppressHydrationWarning` on `<html>`.
5. Build the landing page from `react/patterns.tsx` in the order `DESIGN.md` section 5 gives.

## Adopt in Astro

1. Copy `design/patterns` to `src/design`.
2. Import `tokens.css` and `patterns.css` in the base layout frontmatter, or `tailwind.css` from the Tailwind entry file.
3. Load the fonts (Astro fonts API or `@fontsource`) and set `--font-words` and `--font-data` on `:root`.
4. Put `<ThemeScript storageKey="<project>-theme" />` in `<head>`.
5. Build the landing page from `astro/*.astro`.

## Re-skin a project

Change values in `tokens.css` only: the paper and ink pair, `--accent`, and the two font variables. Keep the token names. Never edit `patterns.css` per project; a pattern that needs to change, changes here for everyone.

## Mail Clerk itself

Mail Clerk still runs on `src/app/globals.css`, which these files were extracted from. It has not been switched to import this library yet.
