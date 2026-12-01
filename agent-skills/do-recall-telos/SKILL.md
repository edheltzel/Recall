---
name: "do-recall-telos"
description: "Interview the user to fill or check in on their TELOS (mission, goals, problems, strategies, challenges) and store it in Recall"
disable-model-invocation: true
---

Fill the user's TELOS in Recall by interview, or check in on what is already there. The `telos` table in Recall is the only store. The interview is the conversation; `recall telos add` and `recall telos update` are the only writers.

## Start

Run `recall telos list --json` (add `-t <type>` when the user named a section). It prints every matching row as an array of `{code, type, category, title, content, created_at, updated_at}`.

- Empty array: run **Capture**.
- Rows present: run **Check-in**. Never restart the full interview over existing rows.

If the user passed a type (for example `/do-recall-telos goals`), cover only that section.

## Rules

- Ask one question at a time, then wait for the answer.
- The user can answer `skip` (move to the next question) or `done` (end now). On `stop`, `quit` or any sign they want to end, stop immediately and summarize what was saved.
- Turn each natural-language answer into one or more short entries. Read back what you will save, in the user's words, before writing.
- Never overwrite. Change an existing entry only after the user confirms that exact change, and only with `recall telos update <code>`.
- Write nothing the user did not say. No invented goals, no filler.

## Capture (empty TELOS)

Go through these sections in order. One question per section, with one follow-up if the answer is vague.

| Order | Type | Question |
|---|---|---|
| 1 | `mission` | What are you ultimately trying to do with your work and life? |
| 2 | `goal` | What are the goals you are working toward right now? |
| 3 | `problem` | Which problems in the world or your field do you most want to solve? |
| 4 | `strategy` | How are you going about reaching those goals? |
| 5 | `challenge` | What is getting in your way? |

Save each confirmed entry:

```bash
recall telos add <type> "<short title>" --content "<the user's fuller wording>"
```

`add` picks the next free code (`M0`, `G0`, `G1`, ...) and refuses if a code already exists. After the last section, offer one optional pass for `aspiration` or `metric` entries, then run `recall telos list` and show the result.

## Check-in (TELOS already has rows)

Walk the existing entries in the order above, one at a time. For each, show its code, title and content, and ask: **still right, outdated, or skip?**

- Still right: move on. Nothing is written.
- Outdated: ask what it should say now, read the change back, and on confirmation run `recall telos update <code> --title "<new title>" --content "<new text>"`.
- Skip: move on.

After the existing entries, ask once per section whether anything new belongs there, and save new answers with `recall telos add`. End with `recall telos list`.

## Not this skill

- Do not import PAI or LifeOS folders. Only if the user names a folder of old TELOS markdown, offer `recall telos import --dir <path> --dry-run`, then `--yes` after they confirm.
- Do not write TELOS files anywhere. Recall's database is the store.
