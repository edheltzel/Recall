# site — public website (landing + docs)

> Child DOX. Root `AGENTS.md` carries repo-wide rules; this file owns local detail for `site/`.

## Purpose

The public site at https://recall.edheltzel.codes: the landing page at `/` and the docs at `/docs/`, one static [Nimbus](https://nimbus-docs.com) (Astro) build. Migrated from `edheltzel/recall-site`.

## Ownership

- `src/pages/index.astro`, `src/layouts/Landing.astro`, `src/components/landing/`, `src/styles/landing/`, `src/scripts/`, `src/site.ts`, `public/loop/`, `public/og.png` — the landing page, its design and artwork. `scripts/og.py` regenerates `public/og.png`.
- `design/patterns/` is the shared pattern code the landing page is built from; [its README](design/patterns/README.md) covers use. Design documents (the system rules, rendered guide and alignment prompt) live in the local `.agents/atlas/specs/site-design/`, never in `site/`.
- `src/docs.ts` — the only list of published docs: file, URL, sidebar group and label.
- `src/lib/docs-loader.ts` — reads those files from `../docs` at build time (title from the first `#` heading, meta description from the first prose paragraph, GitHub-relative links rewritten to site or GitHub URLs).
- `src/pages/docs/[...slug].astro` — the docs route; the rest of `src/` (layouts, `components/ui/`, `pages/`, `styles/globals.css`) is the Nimbus starter, branded.
- `public/_redirects` — Cloudflare Pages redirects for URLs from the earlier site.
- `public/_headers` — Cloudflare Pages response headers (HSTS, Permissions-Policy, immutable cache for `/_astro/*`).
- `scripts/unshallow.mjs` — runs before every build (`prebuild`) and fetches full git history when the clone is shallow, so pages get sitemap `lastmod` and "Last updated"; it keeps going without dates when the fetch fails.
- `scripts/check-dist.mjs` and `scripts/{contrast,flash,install-box}.mjs` check the build, including first-paint colours on landing, docs and 404, and reduced-motion layout at 375, 768 and 1280px.

## Local Contracts

- Tooling is isolated from Recall's runtime: npm with `site/package-lock.json`, Node `>=22.12` (`.node-version` pins the Pages build), exact dependency pins. Never add site dependencies, scripts, or tests to the root `package.json`, `bun.lock`, `tsconfig*.json`, or CI; never import `src/` or `hooks/` from the site.
- Docs content lives only in `../docs/*.md`. Never copy a doc into `site/`. Publish a doc by adding it to `src/docs.ts`; never publish `docs/AGENTS.md`, `docs/agents/`, `docs/adr/`, `docs/benchmarks/`, `docs/hosts/FOR_*.md`, `docs/releasing.md`, or `.agents/`.
- Docs stay GitHub-friendly: no frontmatter, relative links, one `#` title. The loader adapts them; never add site-only syntax to `docs/`.
- A page's URL is its `id` in `src/docs.ts`. Renaming one needs a `public/_redirects` entry.
- Theme choice is shared across landing and docs through `localStorage["recall-theme"]`. Keep the pre-paint scripts: landing validates Auto and handles blocked storage, while Nimbus defaults to light without JavaScript and updates `data-theme` with `data-mode` before paint and on navigation. Import only the token layers into docs.
- Copy shared patterns from MailClerk. Never patch `design/patterns/patterns.css` here. The Astro slots compose the landing page; only `design/patterns/tokens.css` maps roles to the Recall palette in `src/styles/landing/tokens.css`. Never replace or reskin the finished header illustration during a system update.
- Card sounds are opt-in per page. Only a direct interaction with the catalog can play a cue. Keep automatic rotation, hover and page load silent; the controls must also work without Web Audio.
- The homepage card file (`src/components/landing/CardFile.astro`) illustrates the terminal example, not a live database. Keep both tied to the same records in `src/pages/index.astro`. The first match must render without JavaScript; `src/scripts/hero.ts` adds navigation and pauses rotation for reduced motion and offscreen figures. `scripts/install-box.mjs` checks playback, audio opt-in, keyboard selection, fallback content, and mobile focus order against the built page.

## Work Guidance

- Upgrade Nimbus with `npx nimbus-docs migrate --dry-run --diff`, then `migrate --yes`; take starter fixes with `npx nimbus-docs outdated` and `diff <file>`. Keep `nimbus.json` committed and never edit it by hand.
- Cloudflare Pages project `recall` (`recall-1z1.pages.dev`, custom domain `recall.edheltzel.codes`) builds this folder on pushes to `main` that touch `site/*` or `docs/*`: root directory `site`, build command `npm run build`, output `dist`, `NODE_VERSION` and `SITE_URL` set on the project. Previews are off. The old `recall-site` project only redirects its `pages.dev` hostname here.

## Verification

From `site/`: `npm ci`, `npm run typecheck`, `npm run build`, `npm run check:dist`, `npm run check:nimbus`, and `CHROME_PATH=<chrome> npm run check:landing`.

## Child DOX Index

No child docs.
