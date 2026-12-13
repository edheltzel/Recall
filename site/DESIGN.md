# Design system

One system for every project website. It is written in layers so a project can take all of it and change one layer: the Skin. Rendered reference: [`design/index.html`](design/index.html). Code: [`design/patterns`](design/patterns/README.md). Prompt to apply it to another project: [`design/PROMPT.md`](design/PROMPT.md).

Extracted from Mail Clerk (`src/app/globals.css`, `src/app/page.tsx`, `src/components/landing`) on 2026-12-13.

## How to compose

| Layer | Section | Shared or per project |
| --- | --- | --- |
| Principles | 1 | Shared |
| Tokens (names and roles) | 2 | Shared |
| Type | 3 | Shared scale, fonts come from the Skin |
| Layout | 4 | Shared |
| Page skeleton | 5 | Shared |
| Components | 6 | Shared |
| Motion and sound | 7 | Shared |
| Accessibility and checks | 8 | Shared |
| **Skin** | 9 | **Per project. The only section a project rewrites.** |

A new project copies this file, keeps sections 1 to 8 word for word, and rewrites section 9. A change to a shared layer is made in the reference and copied to every project.

## 1. Principles

- **Paper and ink.** Two colours carry the page: a warm paper and a near-black ink. One accent, used for moving parts and markers, never for body text.
- **Lines, not shadows.** Structure comes from 1px rules. Ink rules mark sections, soft rules mark rows. The only shadow is a hard offset block on hover and on paper cards.
- **Square.** Corner radius is 2px everywhere.
- **Two voices.** A tight sans for words, a mono for data, labels, numbers and code.
- **Big, tight headlines.** Display type scales with the viewport and is set tight and short.
- **Numbered sections.** Every landing section has a mono number, a display title and a short lede.
- **One original drawing per project.** The hero art is drawn for that product from that product's own objects. It is never shared between projects.
- **Motion explains.** Animation shows how the product works. It stops off screen and under reduced motion.

## 2. Tokens

Names are fixed. Values come from the Skin. Source: `design/patterns/tokens.css`.

| Token | Role |
| --- | --- |
| `--page` | Page background (paper) |
| `--ink` | Text, strong rules, primary button fill |
| `--muted` | Secondary text, eyebrows |
| `--line` | Soft rules, row dividers, panel borders |
| `--edge` | Stronger soft border: inputs, keys |
| `--surface` | Panel background |
| `--panel` | Raised paper: inputs, cards |
| `--soft` | Ink at 6 to 8 percent: quiet fills, offset shadows |
| `--dot` | Dot grid colour |
| `--stop` | Danger and errors only |
| `--accent` | Moving parts and markers in art. Not for body text |
| `--gutter` | `clamp(16px, 3.2vw, 44px)` |
| `--column-max` | `1440px` |
| `--section-space` | `clamp(52px, 6vw, 96px)` |
| `--stack` | `clamp(36px, 5vw, 64px)`, space between blocks in a section |
| `--r` | `2px` |
| `--ease-out`, `--ease-snap` | `cubic-bezier(.16,1,.3,1)`, `cubic-bezier(.3,1.4,.5,1)` |
| `--t-fast`, `--t-base`, `--t-enter`, `--t-data` | 140ms, 180ms, 420ms, 600ms |

Dark mode is `:root[data-theme="dark"]` and redefines colour tokens only. The theme is set before paint by an inline script that reads `localStorage["<project>-theme"]` and falls back to the system setting.

### Mapping for sites that keep older names

| This system | Atlas landing pages (GAP, Recall, Ecko, DoSkills) | Atlas docs theme |
| --- | --- | --- |
| `--page` | `--bg` | `--nb-background` |
| `--ink` | `--text` | `--nb-foreground` |
| `--muted` | `--t2`, `--t3` | `--nb-muted-foreground` |
| `--line` | `--b2` | `--nb-border` |
| `--edge` | `--b3` | `--nb-border-strong` |
| `--surface` | `--s1` | `--nb-card` |
| `--accent` | `--acc` | `--nb-brand` |
| theme attribute `data-theme` | `data-theme` | `data-mode` |

## 3. Type

| Style | Class | Size | Weight | Leading | Tracking |
| --- | --- | --- | --- | --- | --- |
| Hero headline | `.display-1` | `clamp(56px, 12.5vw, 196px)` | 700 | 0.97 | -0.058em |
| Section title | `.display-2` | `clamp(40px, 7vw, 104px)` | 680 | 0.9 | -0.055em |
| Closing line | `.display-3` | `clamp(28px, 3.4vw, 48px)` | 680 | 0.95 | -0.05em |
| Cell title | `.cell h3` | 22px | 640 | 1.2 | -0.035em |
| Lede | `.lede` | `clamp(17px, 1.5vw, 21px)`, max 46ch | 400 | 1.375 | 0 |
| Body | `body` | 15px | 400 | 1.55 | 0 |
| Eyebrow | `.eyebrow` | 11.5px mono, uppercase | 500 | 1.55 | 0.14em |
| Data | `.num`, `.mono` | mono, tabular numbers | 600 | | -0.02em |

Headings use `text-wrap: balance`, paragraphs `text-wrap: pretty`. Ledes stay under 52 characters wide.

## 4. Layout

- **Column**: `.column` centres content, max `--column-max`, side padding `--gutter`.
- **Section**: `.section` gives `--section-space` top and bottom; blocks inside are `--stack` apart.
- **Breakpoints**: 40rem (two columns), 48rem (section head splits, hero row splits), 64rem (four columns, header nav shows).
- **Phone**: restack, never shrink. Grids go to one column, the header nav hides, the hero buttons wrap under the lede.
- **Joined grids**: cells share 1px ink lines (`.cells`), not gaps and cards.

## 5. Page skeleton

Every landing page uses this order.

1. **Header** (`.site-header`): sticky, ink bottom rule, blurred paper. Wordmark left, section tabs centre (64rem and up), theme toggle and one primary action right.
2. **Hero** (`.hero`): dot field behind; eyebrow, `.display-1` headline of two short lines, then a row with the lede left and two buttons right (primary, then "How it works"); the project's hero art below at up to 1240px.
3. **Numbered sections** (`.section` + `.section-head`): `01` to `0N`, each with an id that the header tabs link to. The first is always "How it works" and uses a four-cell grid.
4. **Proof sections**: one idea each, shown with a live or real example of the product rather than a claim.
5. **Safety or trust section**: a cell grid marked `§1` to `§N`.
6. **Closing** (`.closing`): ink rule, one `.display-3` line, the primary action again.
7. **Footer** (`.site-footer`): ink rule, wordmark left, one line of muted text right.

Docs pages, where a project has them, keep their own docs layout but take the tokens through the mapping in section 2.

## 6. Components

All in `design/patterns/patterns.css`.

| Pattern | Classes | Rule |
| --- | --- | --- |
| Buttons | `.btn`, `.btn-primary`, `.btn-quiet`, `.btn-danger`; sizes `.btn-sm` 30px, default 38px, `.btn-lg` 48px; `.btn-icon` | One primary per view. Hover lifts 1px with a 3px hard offset shadow. Touch targets at least 40px on phones. |
| Tabs and toggles | `.tab`, `.toggle` | Current tab has a 2px ink underline; state lives in `aria-current` and `aria-pressed`. |
| Section head | `.section-head`, `.eyebrow--ink`, `.display-2`, `.lede--sm` | Ink rule above, number in a 120px left column from 48rem. |
| Cell grid | `.cells`, `.cells--2`, `.cells--4`, `.cells--split`, `.cell` | 1px ink lines between cells. Mono index top left, optional glyph top right. |
| Tags | `.tags`, `.tag`, `.tag--ink` | Ink outline; one filled tag for the item that matters. |
| Panels | `.panel`, `.panel-flush`, `.rows` | Soft border on `--surface`. Linked panels lift 2px on hover. |
| Paper card | `.paper-card`, `.callout`, `.stamp` | For things that are documents: receipts, results, labels on art. |
| Data | `.table`, `.chip`, `.kbd`, `.num`, `.meter`, `.tile` | Mono, uppercase table heads with an ink rule. |
| Forms | `.input` | Ink border on hover and focus, soft offset shadow on focus. |
| Backdrop | `.dots`, `.dots-fade` | Hero only. |

## 7. Motion and sound

- **Interface**: 140ms for buttons and inputs, 180ms for panels and entering bars, 420ms with `--ease-snap` for items arriving, 600ms for data bars. Always `--ease-out` unless stated.
- **Hero art**: driven by one `requestAnimationFrame` loop that writes transforms; no layout properties animated. Belts and conveyors move at linear speed; things that fall, settle or get pushed use eased or gravity curves.
- **Off screen**: the loop stops when the art leaves the viewport and resumes when it returns.
- **Reduced motion**: the loop does not run. The art shows one static, readable frame. CSS animations and hover transitions are off.
- **Sound**: off by default. It starts only after the visitor presses a labelled sound button, uses Web Audio with short synthesized cues, and stays silent when the tab is hidden.
- **Controls**: looping art has a pause and play button. Any button on the art is a real button with `aria-pressed`, at least 40px tall.
- **Accent**: moving parts, lamps and markers in the art use `--accent`.

## 8. Accessibility and checks

- Focus ring: 1.5px ink outline, 3px offset, never removed.
- Hero art has one `aria-label` that describes what it shows; decorative layers are `aria-hidden`.
- Sections are labelled by their heading id.
- Before shipping a page: screenshots at 375, 768 and 1280 wide in light and dark, plus reduced motion; no overflowing text; no overlapping boxes. Mail Clerk does this with Playwright in `tests/e2e/layout.spec.ts`.

## 9. Skin: Recall

Recall uses warm paper and dark slate. An amber dot sits beside the Recall wordmark. On the page, ink carries the words; in the drawing, amber marks the match.

### Colour mapping

| System role | Recall source | Light | Dark |
| --- | --- | --- | --- |
| `--page` | `--bg` | `#f6f5f1` | `#0b1113` |
| `--ink` | `--text` | `#111111` | `#ededed` |
| `--muted` | `--t2` | `#4a4a4a` | `#a1a1a1` |
| `--line` | `--b2` | `rgb(0 0 0 / 11%)` | `rgb(245 210 150 / 10%)` |
| `--edge` | `--b3` | `rgb(0 0 0 / 17%)` | `rgb(245 210 150 / 16%)` |
| `--surface` | `--s1` | `#fcfbf8` | `#111a1d` |
| `--panel` | `--s2` | `#ecebe6` | `#172327` |
| `--soft` | Ink mixed with transparent in sRGB | 6% ink | 8% ink |
| `--dot` | Ink mixed with transparent in sRGB | 16% ink | 14% ink |
| `--stop` | Nimbus danger | `oklch(0.505 0.213 27.518)` | `oklch(0.704 0.191 22.216)` |
| `--accent` | `--acc` | `#8a5a0c` | `#f5a524` |

`--t3` stays a separate tertiary text colour. The docs and 404 keep the Nimbus layout and read the same roles through section 2's mapping. Both layouts use `localStorage["recall-theme"]`: `light` or `dark` is an explicit preference; no preference means follow the system. Nimbus uses `data-mode` for the resolved mode.

### Type, art and voice

| Item | Recall |
| --- | --- |
| Words | Self-hosted Geist Variable, as `--font-words`. |
| Data | Self-hosted Geist Mono Variable, as `--font-data`. |
| Hero art | Keep [CardFile.astro](src/components/landing/CardFile.astro) exactly. The isometric catalog lifts a record for `recall search "auth"`. The caption and terminal use the same example records; neither is a live database query. |
| Hero timing | A discrete selection every six seconds, not a continuous conveyor. Keep the existing lift and fade. The first match is readable without JavaScript. Next selects a match and pauses playback. Reduced motion stops automatic playback; focus, hover, an offscreen figure or a hidden tab also suspend it. |
| Sound | Off by default. The labelled sound button opts in for this page. Only a direct catalog action may play a card, pause or resume cue. Automatic rotation and hover stay silent. |
| Voice | Name the command, show what it returns, explain what persists. Say when a record is an example. |

### Local comparisons

The guide works without screenshots. To compare builds, run `npm ci`, `npm run build` and `npm run preview` in `site/` at `dd5b9b4` and at the revision under test. Capture full-page PNGs of `/` or `/docs/` at the same width and theme in both builds. Put the pairs in `.agents/atlas/artifacts/picasso/screenshots/` at the checkout root and open `site/design/index.html` as a file. Use `{home|docs}-{before|after}-{375|768|1280}[-dark][-reduced].png`, for example `home-after-375-dark.png`. These local captures stay out of Git and the public site.
