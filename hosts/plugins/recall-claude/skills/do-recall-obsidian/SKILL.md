---
name: "do-recall-obsidian"
description: "Export a recent window of Recall learnings as tagged Markdown notes to a user-chosen Obsidian folder"
disable-model-invocation: true
---

Export only when the user explicitly invokes this skill. Never run it automatically, at session end, or on a schedule. This exports learnings, and TELOS when the user asks for it; never decisions, transcripts, or full learning history.

If the user asks only for TELOS, skip steps 1 to 4 and go straight to step 5.

1. Ask which recent window to export unless the user already specified one: last 24 hours (`24h`), 48 hours (`48h`), 72 hours (`72h`), or last week (`1w`). Other positive `Nd` or `Nh` windows are allowed. Never infer an unlimited window.
2. Run `recall learnings export --since <window> --dry-run --json`. If it reports no stored output folder, ask the user for the exact folder to write into. Any Obsidian vault works; do not assume a vault location or add a Recall subfolder. On later runs reuse the stored folder unless the user asks to change it.
3. Run `recall learnings export --since <window> --json`, adding `--dir <folder>` only when choosing or changing the destination. Pass the folder as one safely quoted argument, never evaluate its text as shell code. Recall stores its absolute path in SQLite, not `config.json`.
4. Report the note count, destination, and file paths from the JSON result. Each note has the `recall` tag. Stable `recall-learning-<id>.md` filenames mean reruns replace the same notes; Recall refuses to replace a note this database did not write. A dry run previews files without writing notes or changing the stored folder. Report errors rather than claiming that files were written.
5. If the user asks for their TELOS, run `recall telos export --dry-run --json`; if it reports no stored folder, ask for one as in step 2. Then run `recall telos export --json` (add `--dir <folder>` only when choosing or changing it). It writes every TELOS entry as `recall-telos-<code>.md` tagged `recall` and `telos` into the same folder. Report the result like step 4.
