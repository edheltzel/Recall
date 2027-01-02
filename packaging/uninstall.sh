#!/bin/bash
#
# Recall Uninstall Script
#
# Removes Recall integration from Claude Code, OpenCode, Pi, Grok, Empryo, and omp. By
# default preserves user data (~/.agents/Recall/ tree — DB, canonical
# hooks/commands, backups, MEMORY artifacts). Use --purge to destroy runtime
# state and databases while retaining user-authored identity and distilled memory.
#
# Usage:
#   ./packaging/uninstall.sh                  # preserve-everything default
#   ./packaging/uninstall.sh --dry-run        # show what would change, touch nothing
#   ./packaging/uninstall.sh --purge          # destroy runtime + DBs; preserve identity/distilled memory
#   ./packaging/uninstall.sh --no-confirm     # non-interactive; prints what was removed
#   ./packaging/uninstall.sh --skip-opencode  # leave OpenCode integration alone
#   ./packaging/uninstall.sh --skip-pi        # leave Pi integration alone
#   ./packaging/uninstall.sh --skip-grok      # leave Grok lifecycle capture alone
#   ./packaging/uninstall.sh --skip-omp       # leave installer-owned omp skills alone
#   ./packaging/uninstall.sh --no-gum         # skip gum auto-install; use bash UX this run
#   Also removes the managed quarterly age cron line and ~/.agents/Recall/shared/age-quarterly.sh.
#   ./packaging/uninstall.sh --help           # show this help
#
# Environment:
#   RECALL_NO_GUM=1   Permanent gum opt-out (same as --no-gum)
#   NO_COLOR=1        Disable ANSI colors
#

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# shellcheck source=../lib/install-lib.sh
source "$SCRIPT_DIR/../lib/install-lib.sh"

# ── Flags ────────────────────────────────────────────────────────────────────

DRY_RUN=false
PURGE=false
NO_CONFIRM=false
SKIP_OPENCODE=false
SKIP_PI=false
SKIP_EMPRYO=false
SKIP_GROK=false
SKIP_OMP=false

while [[ $# -gt 0 ]]; do
  case "$1" in
  --dry-run) DRY_RUN=true ;;
  --purge) PURGE=true ;;
  --no-confirm) NO_CONFIRM=true ;;
  --skip-opencode) SKIP_OPENCODE=true ;;
  --skip-pi) SKIP_PI=true ;;
  --skip-empryo) SKIP_EMPRYO=true ;;
  --skip-grok) SKIP_GROK=true ;;
  --skip-omp) SKIP_OMP=true ;;
  --no-gum) export RECALL_NO_GUM=1 ;;
  --help | -h)
    sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'
    echo "  --skip-empryo   Leave native Empryo MCP and skill links alone"
    exit 0
    ;;
  *)
    log_error "Unknown flag: $1"
    exit 1
    ;;
  esac
  shift
done

if [[ "$PURGE" == true && "$SKIP_EMPRYO" == true && -f "$RECALL_DIR/empryo-links.json" ]]; then
  log_error "Cannot purge the Empryo receipt with --skip-empryo. Omit one flag."
  exit 1
fi

# Dry-run wrapper: when DRY_RUN is true, narrate the mutation instead of
# executing it. Preserves quoted args by passing through "$@".
run() {
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "  [dry-run] $*"
  else
    "$@"
  fi
}

# ── Hard-coded inventory of files Recall owns ────────────────────────────────

RECALL_HOOK_FILES=(
  "$CLAUDE_DIR/hooks/RecallExtract.ts"
  "$CLAUDE_DIR/hooks/RecallBatchExtract.ts"
  "$CLAUDE_DIR/hooks/RecallTelosSync.ts"
  "$CLAUDE_DIR/hooks/RecallStart.ts"
  "$CLAUDE_DIR/hooks/RecallPreCompact.ts"
  "$CLAUDE_DIR/hooks/RecallInSession.ts"
  "$CLAUDE_DIR/hooks/RecallClearExtract.ts"
  # Legacy names — kept here so uninstall still cleans up installs that
  # haven't run a Phase-2-aware update.sh yet.
  "$CLAUDE_DIR/hooks/SessionExtract.ts"
  "$CLAUDE_DIR/hooks/BatchExtract.ts"
  "$CLAUDE_DIR/hooks/TelosSync.ts"
  "$CLAUDE_DIR/hooks/SessionRecall.ts"
  "$CLAUDE_DIR/hooks/SessionPreCompact.ts"
  "$CLAUDE_DIR/hooks/ClearExtract.ts"
)

RECALL_HOOK_LIB_FILES=(
  "$CLAUDE_DIR/hooks/lib/consolidate-core.ts"
  "$CLAUDE_DIR/hooks/lib/correction-detector.ts"
  "$CLAUDE_DIR/hooks/lib/events.ts"
  "$CLAUDE_DIR/hooks/lib/extract-core.ts"
  "$CLAUDE_DIR/hooks/lib/extractor-config.ts"
  "$CLAUDE_DIR/hooks/lib/extract-model.ts"
  "$CLAUDE_DIR/hooks/lib/extraction-lock.ts"
  "$CLAUDE_DIR/hooks/lib/extraction-migration.ts"
  "$CLAUDE_DIR/hooks/lib/extraction-quality.ts"
  "$CLAUDE_DIR/hooks/lib/extraction-input.ts"
  "$CLAUDE_DIR/hooks/lib/extraction-provider.ts"
  "$CLAUDE_DIR/hooks/lib/extraction-semaphore.ts"
  "$CLAUDE_DIR/hooks/lib/extraction-tracker.ts"
  "$CLAUDE_DIR/hooks/lib/harness-runner.ts"
  "$CLAUDE_DIR/hooks/lib/insession.ts"
  "$CLAUDE_DIR/hooks/lib/pid-utils.ts"
  "$CLAUDE_DIR/hooks/lib/db-path.ts"
  "$CLAUDE_DIR/hooks/lib/identity-path.ts"
  "$CLAUDE_DIR/hooks/lib/session-start-context.ts"
  "$CLAUDE_DIR/hooks/lib/markdown-drop.ts"
  "$CLAUDE_DIR/hooks/lib/extraction-parsers.ts"
  "$CLAUDE_DIR/hooks/lib/jev.ts"
  "$CLAUDE_DIR/hooks/lib/learned-tail.ts"
  "$CLAUDE_DIR/hooks/lib/sqlite-writers.ts"
  "$CLAUDE_DIR/hooks/lib/session-progress.ts"
  "$CLAUDE_DIR/hooks/lib/threat-detect.ts"
  "$CLAUDE_DIR/hooks/lib/write-safety.ts"
  "$CLAUDE_DIR/hooks/lib/hosts/index.ts"
  "$CLAUDE_DIR/hooks/lib/hosts/capture-door.ts"
  "$CLAUDE_DIR/hooks/lib/hosts/claude/ambient-capture.ts"
  "$CLAUDE_DIR/hooks/lib/hosts/claude/extraction-provider.ts"
  "$CLAUDE_DIR/hooks/lib/hosts/claude/lifecycle.ts"
  "$CLAUDE_DIR/hooks/lib/hosts/claude/path-encoding.ts"
  "$CLAUDE_DIR/hooks/lib/hosts/empryo/ambient-capture.ts"
  # Legacy pre-host-boundary install path.
  "$CLAUDE_DIR/hooks/lib/path-encoding.ts"
  "$CLAUDE_DIR/hooks/lib/pick-previous-jsonl.ts"
)

# Hook name patterns that identify Recall-owned entries in settings.json.
# Includes both new (RecallExtract etc.) and legacy (SessionExtract etc.)
# names so uninstall scrubs both. filter_claude_settings does substring
# matching, so listing both eras is correct.
RECALL_HOOK_NAMES=(
  RecallExtract RecallBatchExtract RecallTelosSync RecallStart RecallPreCompact RecallInSession RecallClearExtract
  SessionExtract BatchExtract TelosSync SessionRecall SessionPreCompact ClearExtract
)

# Agent Skills — subdirectory names under */skills/ that Recall owns
# (mirrors agent-skills/*/ in the repo). Hardcoded rather than derived from
# the checkout so uninstall works even against a stale/removed source tree.
# The pre-rename recall-* surface comes from RECALL_LEGACY_SKILL_NAMES in
# lib/install-lib.sh (sourced above): installs from before the do-recall-*
# rename carry those dirs, and uninstall must remove both eras.
RECALL_SKILL_NAMES=(
  do-recall-add
  do-recall-doctor
  do-recall-dump
  do-recall-loa
  do-recall-obsidian
  do-recall-promote
  do-recall-recent
  do-recall-scout
  do-recall-search
  do-recall-stats
  do-recall-telos
  do-recall-update
  "${RECALL_LEGACY_SKILL_NAMES[@]}"
)

# ── Summary + confirmation ───────────────────────────────────────────────────

print_summary() {
  echo ""
  _banner warn "Recall Uninstall"
  echo ""
  echo "Mode: $([[ "$DRY_RUN" == "true" ]] && echo "DRY-RUN (no changes)" || echo "LIVE")"
  [[ "$PURGE" == "true" ]] && echo "Purge: YES (will destroy ~/.agents/Recall/ runtime tree and DB after preserving user MEMORY artifacts)"
  [[ "$SKIP_OPENCODE" == "true" ]] && echo "Skipping: OpenCode"
  [[ "$SKIP_PI" == "true" ]] && echo "Skipping: Pi"
  if [[ "$SKIP_EMPRYO" == true ]]; then
    echo "Skipping: Empryo (shared hooks still follow Claude removal)"
  elif [[ -f "$RECALL_DIR/empryo-links.json" ]]; then
    echo "Removing managed Empryo MCP and native skill links"
  fi
  [[ "$SKIP_GROK" == "true" ]] && echo "Skipping: Grok"
  [[ "$SKIP_OMP" == "true" ]] && echo "Skipping: omp"
  echo ""
  echo "Will REMOVE (Recall integration files; skill/command cleanup unlinks managed symlinks only and removes directories only when empty):"
  echo "  • Legacy ~/.claude/commands/Recall/ and lowercase ~/.claude/commands/recall/"
  echo "  • Recall-owned skills in Claude, Pi, omp, and Cursor skills directories"
  echo "  • ~/.claude/Recall_GUIDE.md"
  echo "  • Recall hook entries in ~/.claude/settings.json and ~/.claude.json"
  echo "  • Recall mcpServers entry in ~/.claude/settings.json and ~/.claude.json"
  echo "  • ~/.claude/hooks/*.ts (Recall-managed symlinks only)"
  echo "  • ~/.claude/hooks/lib/*.ts (Recall-managed symlinks only)"
  echo "  • Recall-generated ## MEMORY section in ~/.claude/CLAUDE.md (external sections stay)"
    echo "  • Recall learned-tail block (<!-- recall:begin --> ... <!-- recall:end -->) in destination files"
  echo "  • ~/.claude/MEMORY/extract_prompt.md (symlink → ~/.agents/Recall/shared/)"
  [[ "$SKIP_OPENCODE" != "true" ]] && echo "  • OpenCode MCP entry + plugin symlinks"
  [[ "$SKIP_PI" != "true" ]] && echo "  • Pi MCP entry + Recall package + Recall-generated AGENTS.md MEMORY section"
  [[ "$SKIP_GROK" != "true" ]] && echo "  • Grok Recall lifecycle hook (~/.grok/hooks/RecallLifecycle.json)"
  [[ "$SKIP_OMP" != "true" ]] && echo "  • Recall-managed omp skill symlinks (user files are preserved; directories only when empty)"
  _recall_age_cron_read_state
  if [[ "$_RECALL_AGE_CRON_PRESENT" == "true" ]]; then
    echo "  • Managed quarterly aging crontab line ($RECALL_AGE_CRON_MARKER)"
  fi
  if [[ -f "$RECALL_DIR/shared/age-quarterly.sh" ]]; then
    echo "  • Quarterly aging wrapper ($RECALL_DIR/shared/age-quarterly.sh)"
  fi
  echo "  • bun unlink (removes recall/recall-mcp from PATH)"
  echo ""
  if [[ "$PURGE" == "true" ]]; then
    echo "Will DESTROY (--purge):"
    echo "  • ~/.agents/Recall/recall.db  (your persistent memory database)"
    echo "  • ~/.claude/memory.db  (legacy DB, if still present)"
    echo "  • ~/.agents/Recall/  (canonical runtime files and backups)"
    echo ""
  fi
  echo "Will PRESERVE:"
  if [[ "$PURGE" != "true" ]]; then
    echo "  • ~/.agents/Recall/ (DB, canonical files, backups, MEMORY artifacts)"
    echo "  • ~/.claude/memory.db (legacy DB if it exists)"
  else
    echo "  • User-authored identity.md and DISTILLED.md (materialized into ~/.claude/MEMORY/ when safe and included in the pre-purge snapshot)"
  fi
  echo "  • ~/.claude/MEMORY/ (non-Recall artifacts in this Claude-owned directory)"
  echo "  • This source directory (remove with: rm -rf $RECALL_REPO_DIR)"
  echo ""
}

confirm_or_exit() {
  if [[ "$NO_CONFIRM" == "true" ]] || [[ "$DRY_RUN" == "true" ]]; then
    return
  fi
  if ! _confirm "Proceed?" "N"; then
    log_warn "Uninstall cancelled"
    exit 0
  fi
}

confirm_purge_or_exit() {
  if [[ "$PURGE" != "true" ]] || [[ "$DRY_RUN" == "true" ]]; then
    return
  fi
  echo ""
  log_warn "--purge will permanently destroy the Recall databases, runtime files, and old backups."
  read -p "Type 'PURGE' to confirm: " -r
  echo ""
  if [[ "$REPLY" != "PURGE" ]]; then
    log_warn "Purge declined — preserving databases, runtime files, and backups."
    PURGE=false
  fi
}

# ── Removal steps ────────────────────────────────────────────────────────────

remove_slash_commands() {
  recall_remove_legacy_slash_commands
}

remove_guide() {
  local f="$CLAUDE_DIR/Recall_GUIDE.md"
  if [[ -f "$f" ]]; then
    run rm -f "$f"
    log_success "Removed $f"
  fi
}

# Remove Recall-owned skill entries from a */skills/ root. Only touches
# names in RECALL_SKILL_NAMES — never wipes the whole skills/ directory,
# since it may hold skills owned by other tools.
#
# Ownership rule lives in lib/install-lib.sh:_recall_remove_managed_skill_dirs_from
# (managed-unlink only). Args: SKILLS_ROOT
remove_skills_from() {
  local skills_root="$1"
  _recall_remove_managed_skill_dirs_from "$skills_root" "${RECALL_SKILL_NAMES[@]}"
  if [[ ${_RECALL_REMOVED_SKILL_LINKS:-0} -gt 0 ]]; then
    log_success "Removed $_RECALL_REMOVED_SKILL_LINKS Recall skill symlink(s) from $skills_root"
  fi
}

# Filter Recall entries out of Claude config files.
# Removes Recall hook commands and mcpServers["recall-memory"].
# A file that is empty after that removal is deleted (#231).
filter_claude_settings() {
  local f
  local config_failed=false
  for f in "$CLAUDE_DIR/settings.json" "$HOME/.claude.json"; do
    [[ -f "$f" ]] || continue
    if [[ "$DRY_RUN" == "true" ]]; then
      echo "  [dry-run] would filter Recall entries out of $f"
      continue
    fi
    if SETTINGS_FILE="$f" HOOK_NAMES_CSV="$(IFS=,; echo "${RECALL_HOOK_NAMES[*]}")" \
      JSONC_LIB="$_RECALL_JSONC_LIB" bun -e '
      const { readJsoncObject, validateClaudeConfigShape, writeJsonAtomicOrRemoveEmpty } = await import(process.env.JSONC_LIB);
      const file = process.env.SETTINGS_FILE;
      const names = process.env.HOOK_NAMES_CSV.split(",");
      const config = readJsoncObject(file, true);
      validateClaudeConfigShape(config);
      let changed = false;
      if (config.hooks) {
        for (const event of Object.keys(config.hooks)) {
          const list = config.hooks[event];
          const kept = list.filter(entry => {
            const inner = (entry && entry.hooks) || [];
            return !inner.some(h => h && h.command && names.some(n => h.command.includes(n)));
          });
          if (kept.length === list.length) continue;
          changed = true;
          if (kept.length === 0) delete config.hooks[event];
          else config.hooks[event] = kept;
        }
        if (Object.keys(config.hooks).length === 0) delete config.hooks;
      }
      if (config.mcpServers && Object.prototype.hasOwnProperty.call(config.mcpServers, "recall-memory")) {
        changed = true;
        delete config.mcpServers["recall-memory"];
        if (Object.keys(config.mcpServers).length === 0) delete config.mcpServers;
      }
      if (changed) writeJsonAtomicOrRemoveEmpty(file, config);
    '; then
      log_success "Filtered Recall entries from $f"
    else
      log_error "Failed to filter Recall entries from $f (existing config is invalid - left unchanged)"
      config_failed=true
    fi
  done
  [[ "$config_failed" == "false" ]]
}

# Some Claude Code installs register MCP servers via `claude mcp remove`
# rather than by editing settings.json. Try the CLI first.
unregister_claude_mcp_cli() {
  if ! command -v claude &>/dev/null; then return; fi
  if claude mcp list 2>/dev/null | grep -q "recall-memory"; then
    if [[ "$DRY_RUN" == "true" ]]; then
      echo "  [dry-run] would run: claude mcp remove --scope user recall-memory"
    else
      claude mcp remove --scope user recall-memory 2>/dev/null || true
      log_success "Unregistered recall-memory via claude mcp remove"
    fi
  fi
}

remove_hook_files() {
  local f removed=0
  for f in "${RECALL_HOOK_FILES[@]}" "${RECALL_HOOK_LIB_FILES[@]}"; do
    # Symlinks resolve via -e (the underlying file). A Recall-managed symlink
    # under $RECALL_DIR is removed by recall_unlink_if_managed. A regular file
    # at the same path (legacy install, pre-symlink era) is removed outright
    # — uninstall asked for it.
    if [[ -L "$f" ]]; then
      if [[ "$DRY_RUN" == "true" ]]; then
        echo "  [dry-run] would unlink Recall-managed symlink: $f"
      else
        recall_unlink_if_managed "$f"
      fi
      removed=$((removed + 1))
    elif [[ -f "$f" ]]; then
      run rm -f "$f"
      removed=$((removed + 1))
    fi
  done
  log_success "Removed $removed Recall hook file(s)/symlink(s) (surgical — non-Recall hooks/lib untouched)"

  for f in "$CLAUDE_DIR/hooks/lib/hosts/claude" "$CLAUDE_DIR/hooks/lib/hosts/empryo" "$CLAUDE_DIR/hooks/lib/hosts"; do
    if [[ -d "$f" ]] && [[ -z "$(ls -A "$f" 2>/dev/null)" ]]; then
      run rmdir "$f"
    fi
  done
  if [[ -d "$CLAUDE_DIR/hooks/lib" ]] && [[ -z "$(ls -A "$CLAUDE_DIR/hooks/lib" 2>/dev/null)" ]]; then
    run rmdir "$CLAUDE_DIR/hooks/lib"
  fi
}

# Remove extract_prompt.md at the platform home. With the symlink architecture
# this is just a Recall-managed link; recall_unlink_if_managed handles the
# safety check. Legacy installs may still have a regular file there — diff
# against the source as before, only remove if unmodified.
remove_extract_prompt_if_unmodified() {
  local installed="$CLAUDE_DIR/MEMORY/extract_prompt.md"
  local source_file="$RECALL_REPO_DIR/hooks/extract_prompt.md"

  if [[ -L "$installed" ]]; then
    if [[ "$DRY_RUN" == "true" ]]; then
      echo "  [dry-run] would unlink Recall-managed symlink: $installed"
    else
      recall_unlink_if_managed "$installed"
    fi
    log_success "Removed extract_prompt.md symlink at $installed"
    return
  fi

  [[ ! -f "$installed" ]] && return

  if [[ -f "$source_file" ]] && diff -q "$installed" "$source_file" >/dev/null 2>&1; then
    run rm -f "$installed"
    log_success "Removed unmodified $installed"
  else
    log_warn "Preserved $installed (diverged from source — not auto-removing)"
  fi
}

# Every harness file the learned tail may ever have written: each GAP policy
# destination (CODEX_HOME and JCODE_HOME included, whatever the ledger says now,
# since GAP may have been installed or removed after a write), every built-in
# file, and each destination recorded in ~/.agents/Recall/learned-tail-destinations.txt
# before a block was written there (so a block written under a since-changed
# CODEX_HOME, JCODE_HOME or RECALL_DB_PATH is still found). The list and the marker
# rules come from hooks/lib/learned-tail.ts, the same code `recall learn` uses. A
# missing file is skipped by remove_recall_block. Exit 3 means the inventory could
# not be read: the listed files are still cleaned, but cleanup is incomplete.
RECALL_TAIL_LIB="$SCRIPT_DIR/../hooks/lib/learned-tail.ts"

recall_learned_tail_files() {
  RECALL_TAIL_LIB="$RECALL_TAIL_LIB" RECALL_TAIL_HOME="$HOME" bun -e '
    const { learnedTailCleanupPaths } = require(process.env.RECALL_TAIL_LIB);
    const { paths, inventoryError } = learnedTailCleanupPaths({ home: process.env.RECALL_TAIL_HOME });
    process.stdout.write(paths.join("\n"));
    if (inventoryError) {
      process.stderr.write(inventoryError + "\n");
      process.exit(3);
    }
  '
}

# Remove only the <!-- recall:begin --> ... <!-- recall:end --> pair through the
# learn parser and its checked write: a temp file renamed over the original, and
# only when the file still matches what was read. A pair the parser refuses
# (malformed, or overlapping any GAP block) or a file edited mid-write is left
# untouched and reported.
remove_recall_block() {
  local file="$1"
  [[ -f "$file" && ! -L "$file" ]] || return 0
  if [[ "$DRY_RUN" == "true" ]]; then
    if grep -q '<!-- recall:begin -->' "$file" 2>/dev/null; then
      echo "  [dry-run] would remove Recall learned-tail block from $file"
    fi
    return 0
  fi
  local status=0
  local reason
  reason="$(RECALL_TAIL_LIB="$RECALL_TAIL_LIB" RECALL_BLOCK_FILE="$file" bun -e '
    const { removeRecallBlockFromFile } = require(process.env.RECALL_TAIL_LIB);
    const result = removeRecallBlockFromFile(process.env.RECALL_BLOCK_FILE);
    if (result.status === "refused") {
      process.stdout.write(result.reason ?? "refused");
      process.exit(2);
    }
  ')" || status=$?
  if [[ "$status" -eq 2 ]]; then
    log_warn "Preserved $file ($reason)"
    return 0
  fi
  if [[ "$status" -ne 0 ]]; then
    log_error "Failed to remove Recall learned-tail block from $file"
    return 1
  fi
  return 0
}

# Remove only Recall-generated "## MEMORY" sections through the shared
# ownership classifier in lib/install-lib.sh.
remove_memory_section() {
  local file="$1"
  local platform="$2"

  if recall_memory_section_mutate "$file" "$platform" remove; then
    if [[ "$DRY_RUN" == "true" ]]; then
      echo "  [dry-run] would remove Recall-generated ## MEMORY section from $file"
    else
      log_success "Removed Recall-generated ## MEMORY section from $file"
    fi
  else
    local status=$?
    if [[ "$status" -eq 3 ]]; then
      return
    fi
    if [[ "$status" -eq 4 ]]; then
      log_warn "Preserved ## MEMORY section in $file (not Recall-generated)"
      return
    fi
    return "$status"
  fi
}

run_bun_unlink() {
  # Test escape hatch: `bun unlink` and `npm unlink -g` operate on the host's
  # global registry regardless of CLAUDE_DIR. The uninstall test suite runs
  # this script against a tmpdir CLAUDE_DIR, but without RECALL_SKIP_BUN_UNLINK
  # the test would still wipe the developer's live `recall` link, breaking
  # `recall` and the recall-memory MCP server on the host.
  if [[ "${RECALL_SKIP_BUN_UNLINK:-false}" == "true" ]]; then
    log_info "Skipping bun unlink (RECALL_SKIP_BUN_UNLINK=true)"
    return
  fi

  recall_isolate_global_links
  if command -v bun &>/dev/null; then
    if [[ "$DRY_RUN" == "true" ]]; then
      echo "  [dry-run] would run: bun unlink"
    else
      bun unlink 2>/dev/null || true
      log_success "bun unlink (recall, recall-mcp)"
    fi
  elif command -v npm &>/dev/null; then
    if [[ "$DRY_RUN" == "true" ]]; then
      echo "  [dry-run] would run: npm unlink -g recall-memory"
    else
      npm unlink -g recall-memory 2>/dev/null || true
      log_success "npm unlink -g recall-memory"
    fi
  fi
}

# ── OpenCode removal ─────────────────────────────────────────────────────────

remove_opencode() {
  local config="$OPENCODE_CONFIG_DIR/opencode.json"
  local config_failed=false

  if [[ -f "$config" ]]; then
    if [[ "$DRY_RUN" == "true" ]]; then
      echo "  [dry-run] would remove recall-memory from $config"
    else
      if _recall_jsonc_remove_mcp_entry "$config" "mcp"; then
        log_success "Removed recall-memory from $config"
      else
        log_error "Failed to remove recall-memory from $config (existing config is invalid or unsupported - left unchanged)"
        config_failed=true
      fi
    fi
  fi

  local plugin_dir="$OPENCODE_CONFIG_DIR/plugins"
  local agent_dir="$OPENCODE_CONFIG_DIR/agents"
  local guide="$OPENCODE_CONFIG_DIR/Recall_GUIDE.md"

  local p
  for p in "${RECALL_OPENCODE_PLUGINS[@]}"; do
    local pf="$plugin_dir/$p"
    if [[ -L "$pf" ]]; then
      if [[ "$DRY_RUN" == "true" ]]; then
        echo "  [dry-run] would unlink Recall-managed symlink: $pf"
      else
        recall_unlink_if_managed "$pf"
      fi
      log_success "Removed OpenCode plugin symlink: $p"
    elif [[ -f "$pf" ]]; then
      run rm -f "$pf"
      log_success "Removed OpenCode plugin: $p"
    fi
  done

  # Shared plugin helpers live under plugins/lib (see recall_install_opencode_plugins).
  local helper
  for helper in "${RECALL_OPENCODE_PLUGIN_HELPERS[@]}"; do
    local hf="$plugin_dir/lib/$helper"
    if [[ -L "$hf" ]]; then
      if [[ "$DRY_RUN" == "true" ]]; then
        echo "  [dry-run] would unlink Recall-managed symlink: $hf"
      else
        recall_unlink_if_managed "$hf"
      fi
      log_success "Removed OpenCode plugin helper symlink: $helper"
    elif [[ -f "$hf" ]]; then
      run rm -f "$hf"
      log_success "Removed OpenCode plugin helper: $helper"
    fi
  done
  # Only remove the helper directory when Recall emptied it — a user file there
  # is not ours to delete.
  if [[ -d "$plugin_dir/lib" ]] && [[ -z "$(ls -A "$plugin_dir/lib" 2>/dev/null)" ]]; then
    run rmdir "$plugin_dir/lib"
  fi
  if [[ -f "$agent_dir/recall-memory.md" ]]; then
    run rm -f "$agent_dir/recall-memory.md"
    log_success "Removed OpenCode agent: recall-memory.md"
  fi
  if [[ -L "$guide" ]]; then
    if [[ "$DRY_RUN" == "true" ]]; then
      echo "  [dry-run] would unlink Recall-managed symlink: $guide"
    else
      recall_unlink_if_managed "$guide"
    fi
    log_success "Removed $guide"
  elif [[ -f "$guide" ]]; then
    run rm -f "$guide"
    log_success "Removed $guide"
  fi

  if [[ "$config_failed" == "true" ]]; then
    return 1
  fi
  return 0
}

# Grok lifecycle hook removal. Only the Recall-managed symlink is owned;
# foreign files at the same path are preserved by recall_unlink_if_managed.
remove_grok() {
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "  [dry-run] would remove managed Grok lifecycle hook"
  else
    recall_uninstall_grok_platform
  fi
}

# ── Pi removal ───────────────────────────────────────────────────────────────

remove_pi() {
  local config="$PI_CONFIG_DIR/mcp.json"
  local config_failed=false

  # Recall is a local Pi package for extensions + skills. The MCP adapter is a
  # separate shared Pi package and may serve other servers, so leave it alone.
  if command -v pi >/dev/null 2>&1; then
    if [[ "$DRY_RUN" == "true" ]]; then
      echo "  [dry-run] would run: PI_CODING_AGENT_DIR=$PI_CONFIG_DIR pi remove $RECALL_REPO_DIR --no-approve"
    else
      PI_CODING_AGENT_DIR="$PI_CONFIG_DIR" pi remove "$RECALL_REPO_DIR" --no-approve >/dev/null 2>&1 || true
      log_success "Removed Recall's Pi package registration"
    fi
  fi

  if [[ -f "$config" ]]; then
    if [[ "$DRY_RUN" == "true" ]]; then
      echo "  [dry-run] would remove recall-memory from $config"
    else
      if _recall_jsonc_remove_mcp_entry "$config" "mcpServers"; then
        log_success "Removed recall-memory from $config"
      else
        log_error "Failed to remove recall-memory from $config (existing config is invalid or unsupported - left unchanged)"
        config_failed=true
      fi
    fi
  fi

  local ext_dir="$PI_CONFIG_DIR/extensions"
  local guide="$PI_CONFIG_DIR/Recall_GUIDE.md"
  local agents_md="$PI_CONFIG_DIR/AGENTS.md"

  local e
  for e in RecallExtract.ts RecallPreCompact.ts; do
    local ef="$ext_dir/$e"
    if [[ -L "$ef" ]]; then
      if [[ "$DRY_RUN" == "true" ]]; then
        echo "  [dry-run] would unlink Recall-managed symlink: $ef"
      else
        recall_unlink_if_managed "$ef"
      fi
      log_success "Removed Pi extension symlink: $e"
    elif [[ -f "$ef" ]]; then
      run rm -f "$ef"
      log_success "Removed Pi extension: $e"
    fi
  done
  if [[ -L "$guide" ]]; then
    if [[ "$DRY_RUN" == "true" ]]; then
      echo "  [dry-run] would unlink Recall-managed symlink: $guide"
    else
      recall_unlink_if_managed "$guide"
    fi
    log_success "Removed $guide"
  elif [[ -f "$guide" ]]; then
    run rm -f "$guide"
    log_success "Removed $guide"
  fi

  remove_memory_section "$agents_md" pi
  remove_skills_from "$PI_CONFIG_DIR/skills"
  [[ "$config_failed" == "false" ]]
}

# ── omp removal ──────────────────────────────────────────────────────────────
#
# The lifecycle uninstaller removes only omp skills. Native capture is managed
# separately with `omp plugin uninstall recall-memory`.
remove_omp() {
  remove_skills_from "$OMP_CONFIG_DIR/skills"
}

# ── Purge ────────────────────────────────────────────────────────────────────

preserve_purge_memory_artifacts() {
  local pre_purge_dir="$1"
  local fname canonical alias

  for fname in identity.md DISTILLED.md; do
    canonical="$RECALL_MEMORY_DIR/$fname"
    [[ -f "$canonical" ]] || continue
    alias="$CLAUDE_DIR/MEMORY/$fname"

    if [[ "$DRY_RUN" == "true" ]]; then
      echo "  [dry-run] would snapshot $canonical to $pre_purge_dir/MEMORY/$fname"
      if [[ ! -e "$alias" && ! -L "$alias" ]] || { [[ -L "$alias" ]] && [[ "$(readlink "$alias")" == "$canonical" ]]; }; then
        echo "  [dry-run] would materialize $canonical at $alias"
      fi
      continue
    fi

    mkdir -p "$pre_purge_dir/MEMORY"
    cp -p "$canonical" "$pre_purge_dir/MEMORY/$fname"

    if [[ -L "$alias" ]] && [[ "$(readlink "$alias")" == "$canonical" ]]; then
      rm -f "$alias"
      cp -p "$canonical" "$alias"
    elif [[ ! -e "$alias" && ! -L "$alias" ]]; then
      mkdir -p "$(dirname "$alias")"
      cp -p "$canonical" "$alias"
    fi
  done
}

do_purge() {
  # Snapshot every Recall-owned DB and user-authored MEMORY artifact before destroying runtime state. Then
  # remove the install root entirely (preserving the pre_purge_ snapshot
  # under $BACKUP_BASE/pre_purge_$TIMESTAMP/, which lives outside the tree
  # we're about to delete since we capture it first).
  local pre_purge_dir="$BACKUP_BASE/pre_purge_$TIMESTAMP"

  preserve_purge_memory_artifacts "$pre_purge_dir"

  # Snapshot canonical DB + sidecars (new layout).
  local canonical_db="$RECALL_DIR/recall.db"
  if [[ -f "$canonical_db" ]]; then
    if [[ "$DRY_RUN" == "true" ]]; then
      echo "  [dry-run] would snapshot $canonical_db to $pre_purge_dir/"
    else
      mkdir -p "$pre_purge_dir"
      cp "$canonical_db" "$pre_purge_dir/recall.db"
      for ext in -wal -shm; do
        [[ -f "${canonical_db}${ext}" ]] && cp "${canonical_db}${ext}" "$pre_purge_dir/recall.db${ext}"
      done
      log_success "Snapshotted recall.db to $pre_purge_dir/"
    fi
  fi

  # Snapshot legacy DB + sidecars if still present (pre-migration installs).
  local legacy_db="$CLAUDE_DIR/memory.db"
  if [[ -f "$legacy_db" ]]; then
    if [[ "$DRY_RUN" == "true" ]]; then
      echo "  [dry-run] would snapshot $legacy_db to $pre_purge_dir/"
    else
      mkdir -p "$pre_purge_dir"
      cp "$legacy_db" "$pre_purge_dir/memory.db"
      for ext in -wal -shm; do
        [[ -f "${legacy_db}${ext}" ]] && cp "${legacy_db}${ext}" "$pre_purge_dir/memory.db${ext}"
      done
      log_success "Snapshotted legacy memory.db to $pre_purge_dir/"
      run rm -f "$legacy_db" "${legacy_db}-wal" "${legacy_db}-shm"
      log_success "Removed legacy DB at $legacy_db"
    fi
  fi

  # Wipe the install root, but preserve the pre_purge snapshot we just made.
  # Easiest: move snapshot out of $BACKUP_BASE before rm -rf, restore after.
  if [[ -d "$RECALL_DIR" ]]; then
    if [[ "$DRY_RUN" == "true" ]]; then
      echo "  [dry-run] would rm -rf $RECALL_DIR (keeping $pre_purge_dir)"
    else
      local snapshot_holding=""
      if [[ -d "$pre_purge_dir" ]]; then
        snapshot_holding="${TMPDIR:-/tmp}/recall-pre-purge-$TIMESTAMP"
        mv "$pre_purge_dir" "$snapshot_holding"
      fi
      rm -rf "$RECALL_DIR"
      log_success "Removed install root: $RECALL_DIR"
      if [[ -n "$snapshot_holding" ]] && [[ -d "$snapshot_holding" ]]; then
        mkdir -p "$BACKUP_BASE"
        mv "$snapshot_holding" "$pre_purge_dir"
        log_info "Preserved snapshot at: $pre_purge_dir"
      fi
    fi
  fi

  # Legacy backup tree cleanup. If $BACKUP_BASE lives outside $RECALL_DIR
  # (which it does on pre-migration installs whose backups stayed under
  # $CLAUDE_DIR/backups/recall/, or whenever the user/tests override
  # BACKUP_BASE), remove the sibling snapshots — but not the pre_purge
  # snapshot we just wrote.
  if [[ -d "$BACKUP_BASE" ]] && [[ "$BACKUP_BASE" != "$RECALL_DIR/backups" ]]; then
    if [[ "$DRY_RUN" == "true" ]]; then
      echo "  [dry-run] would rm legacy backups in $BACKUP_BASE (except pre_purge_$TIMESTAMP)"
    else
      local dir
      for dir in "$BACKUP_BASE"/*/; do
        [[ ! -d "$dir" ]] && continue
        [[ "$(basename "$dir")" == "pre_purge_$TIMESTAMP" ]] && continue
        rm -rf "$dir"
      done
      [[ -f "$BACKUP_BASE/latest" ]] && rm -f "$BACKUP_BASE/latest"
      log_success "Cleared legacy backup snapshots in $BACKUP_BASE"
    fi
  fi
}

# ── Main ─────────────────────────────────────────────────────────────────────

main() {
  local lifecycle_failed=false empryo_failed=false
  print_summary
  confirm_or_exit
  confirm_purge_or_exit
  if [[ "$SKIP_EMPRYO" != true && "$DRY_RUN" != true ]]; then
    if ! recall_uninstall_empryo_platform; then
      lifecycle_failed=true
      empryo_failed=true
      log_warn "Empryo cleanup incomplete; preserving install root"
    fi
  fi

  echo ""
  log_info "Removing quarterly age cron..."
  recall_remove_age_cron
  if [[ "${_RECALL_AGE_CRON_STATUS:-}" == "missing" \
    || "${_RECALL_AGE_CRON_STATUS:-}" == "read-error" \
    || "${_RECALL_AGE_CRON_STATUS:-}" == "write-error" \
    || "${_RECALL_AGE_CRON_STATUS:-}" == "wrapper-remove-error" ]]; then
    lifecycle_failed=true
  fi
  echo ""
  log_info "Removing slash commands..."
  remove_slash_commands
  echo ""

  log_info "Removing agent skills..."
  remove_skills_from "$CLAUDE_DIR/skills"
  remove_skills_from "$HOME/.cursor/skills"
  echo ""

  log_info "Removing guide..."
  remove_guide
  echo ""

  log_info "Removing Claude Code MCP registration..."
  unregister_claude_mcp_cli
  if ! filter_claude_settings; then
    lifecycle_failed=true
  fi
  echo ""

  log_info "Removing hook files..."
  remove_hook_files
  remove_extract_prompt_if_unmodified
  echo ""

  log_info "Removing CLAUDE.md MEMORY section..."
  remove_memory_section "$CLAUDE_DIR/CLAUDE.md" claude
  echo ""

  log_info "Removing learned-tail blocks..."
  local tail_file
  local tail_files
  local tail_status=0
  if command -v bun &>/dev/null; then
    tail_files="$(recall_learned_tail_files)" || tail_status=$?
  fi
  if ! command -v bun &>/dev/null; then
    log_warn "bun not found; learned-tail blocks left in place (remove the <!-- recall:begin --> ... <!-- recall:end --> lines by hand)"
  elif [[ "$tail_status" -ne 0 && "$tail_status" -ne 3 ]]; then
    log_warn "Could not list learned-tail files; blocks left in place"
    lifecycle_failed=true
  else
    if [[ "$tail_status" -eq 3 ]]; then
      log_warn "Could not read the learned-tail inventory; blocks written under a changed CODEX_HOME, JCODE_HOME or RECALL_DB_PATH may remain"
      lifecycle_failed=true
    fi
    while IFS= read -r tail_file; do
      [[ -n "$tail_file" ]] || continue
      if ! remove_recall_block "$tail_file"; then
        lifecycle_failed=true
      fi
    done <<< "$tail_files"
  fi
  echo ""

  if [[ "$SKIP_OPENCODE" != "true" ]]; then
    log_info "Removing OpenCode integration..."
    if ! remove_opencode; then
      log_warn "OpenCode config was left unchanged; continuing uninstall"
      lifecycle_failed=true
    fi
    echo ""
  fi

  if [[ "$SKIP_PI" != "true" ]]; then
    log_info "Removing Pi integration..."
    if ! remove_pi; then
      log_warn "Pi config was left unchanged; continuing uninstall"
      lifecycle_failed=true
    fi
    echo ""
  fi

  if [[ "$SKIP_GROK" != "true" ]]; then
    log_info "Removing Grok lifecycle integration..."
    remove_grok
    echo ""
  fi

  if [[ "$SKIP_OMP" != "true" ]]; then
    log_info "Removing omp integration..."
    remove_omp
    echo ""
  fi

  log_info "Unlinking global binaries..."
  run_bun_unlink
  echo ""

  if [[ "$PURGE" == "true" && "$empryo_failed" != true ]]; then
    log_info "Purging install root + databases..."
    do_purge
    echo ""
  fi

  if [[ "$lifecycle_failed" == "true" ]]; then
    _banner error "Uninstall Incomplete"
    echo ""
    log_error "Recall cleanup finished, but one or more managed integrations were left unchanged."
    return 1
  fi

  _banner success "Uninstall Complete"
  echo ""
  if [[ "$DRY_RUN" == "true" ]]; then
    log_info "Dry-run: no files were modified."
  else
    log_success "Recall uninstalled successfully."
    echo ""
    if [[ "$PURGE" != "true" ]]; then
      echo "Preserved (remove manually if desired):"
      echo "  • ~/.agents/Recall/ (DB, canonical files, backups)"
      echo "  • ~/.claude/memory.db (legacy DB if not migrated)"
      echo "  • ~/.claude/MEMORY/ (user-authored files and surviving managed MEMORY links)"
    else
      echo "Preserved:"
      echo "  • Pre-purge database and user MEMORY snapshot at $BACKUP_BASE/pre_purge_$TIMESTAMP/"
      echo "  • ~/.claude/MEMORY/ (user files, including materialized Recall identity and distilled memory when safe)"
    fi
    echo "  • Source directory at $RECALL_REPO_DIR (remove with: rm -rf $RECALL_REPO_DIR)"
  fi
  echo ""
}

main
