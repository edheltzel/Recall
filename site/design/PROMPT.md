# Reusable prompt: align a project website with the shared design system

Paste the block below into a new session inside the project you want to align. Fill the four inputs.

```text
Analyze this project's website and bring it in line with the shared design system.

Inputs
- Reference system: <path or URL to the reference DESIGN.md and design/patterns folder; default /Users/ed/Developer/MailClerk>
- Target: this repository's website (find it: src/app, site/, src/pages)
- Skin: <"keep this project's colours, fonts and hero art" | "adopt the reference skin">
- Scope: <"report only" | "report and migrate">

Do this, in order
1. Read the target's own agent rules first (AGENTS.md and any closer ones). They win on local detail.
2. Inventory the target site from the code, not from memory: framework and version, token names and values (light and dark), fonts, container width and gutters, section rhythm, header, hero, section head, grids, buttons, footer, motion and reduced-motion handling, theme switch and its storage key.
3. If another tab or agent is changing the site right now, ask it what is final and what is still moving, and do not edit the files it holds.
4. Compare against the reference DESIGN.md layer by layer (principles, tokens, type, layout, components, page skeleton, motion, accessibility). Record every difference as: same, skin (allowed to differ), or drift (should match and does not).
5. Write or update DESIGN.md in the target. Keep the shared layers word for word from the reference; rewrite only the Skin section (name, paper and ink, accent, fonts, hero art idea, voice) and the token mapping table if the target keeps its own token names.
6. If scope is "report and migrate": copy design/patterns into the target, wire it for the target's framework (Next.js: react/patterns.tsx and next/font; Astro: astro/*.astro), change tokens.css values only for the skin, and rebuild the landing page in the skeleton order: header, hero, numbered sections, closing line, footer. Never edit patterns.css per project. Do not copy another project's hero art, copy or wordmark.
7. Prove it in the running site: screenshots at 375, 768 and 1280 wide, light and dark, plus reduced motion. Check no text overflows and nothing overlaps. Run the project's own typecheck, lint and tests.
8. Produce one visual page (design/index.html in the target, or the harness's native view) showing: the tokens, type scale, each pattern rendered, the page skeleton, the motion rules, and a drift table of before and after. Open it for me.

Rules
- Research current docs for the target's framework version before writing code.
- Plain words, no em dashes, no code comments.
- Do not commit, push or deploy unless I ask.
- Report: what matches, what you changed, what is still drift and why, and the path of the visual page.
```
