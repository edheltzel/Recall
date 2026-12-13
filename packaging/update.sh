#!/bin/bash
#
# Recall Update Script
#
# Pulls the latest release, rebuilds, applies DB migrations, refreshes
# runtime files, and re-registers hooks (permanently fixing the Bug 1 class
# of defect where one partial install could leave hooks missing).
#
# Usage:
#   ./packaging/update.sh                # full update
#   ./packaging/update.sh --check        # version check only, exit
#   ./packaging/update.sh --dry-run      # show plan, touch nothing
#   ./packaging/update.sh --force        # skip "already current" guard, still confirm
#   ./packaging/update.sh --no-migrate   # skip recall init migration step
#   ./packaging/update.sh --no-confirm   # non-interactive (same as install.sh --yes)
#   ./packaging/update.sh --no-gum       # skip gum auto-install; use bash UX this run
#   ./packaging/update.sh --help         # this message
#
# Environment:
#   RECALL_NO_GUM=1   Permanent gum opt-out (same as --no-gum)
#   NO_COLOR=1        Disable ANSI colors
#   RECALL_VERBOSE=1  Show full output of bun install/build (no stdout capture)
#
# Repository is expected to be a clone of github.com/edheltzel/Recall with
# `main` as the primary branch. DB schema downgrades are not supported.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# shellcheck source=../lib/install-lib.sh
source "$SCRIPT_DIR/../lib/install-lib.sh"
cd "$RECALL_REPO_DIR"

REPO_OWNER="edheltzel"
REPO_NAME="Recall"
RELEASES_API="https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest"

# ── Flags ────────────────────────────────────────────────────────────────────

CHECK_ONLY=false
DRY_RUN=false
FORCE=false
NO_MIGRATE=false
NO_CONFIRM=false
UPDATE_ARGS=("$@")

while [[ $# -gt 0 ]]; do
  case "$1" in
  --check) CHECK_ONLY=true ;;
  --dry-run) DRY_RUN=true ;;
  --force) FORCE=true ;;
  --no-migrate) NO_MIGRATE=true ;;
  --no-confirm) NO_CONFIRM=true ;;
  --no-gum) export RECALL_NO_GUM=1 ;;
  --help | -h)
    sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'
    exit 0
    ;;
  *)
    log_error "Unknown flag: $1"
    exit 1
    ;;
  esac
  shift
done

run() {
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "  [dry-run] $*"
  else
    "$@"
  fi
}

# ── Version helpers ──────────────────────────────────────────────────────────

current_version() {
  node -e 'process.stdout.write(require("./package.json").version)' 2>/dev/null \
    || echo "unknown"
}

# Fetch latest release tag from GitHub. Prefers `gh` (authenticated, higher
# rate limit); falls back to curl+jq or raw curl+sed.
latest_release_tag() {
  if command -v gh &>/dev/null; then
    gh release view --repo "${REPO_OWNER}/${REPO_NAME}" --json tagName -q .tagName 2>/dev/null \
      || true
    return
  fi
  local body
  body="$(curl -sf "$RELEASES_API" 2>/dev/null)" || { echo ""; return; }
  if command -v jq &>/dev/null; then
    echo "$body" | jq -r .tag_name
  else
    echo "$body" | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -1
  fi
}

# Fetch latest release body (release notes) for display.
latest_release_notes() {
  if command -v gh &>/dev/null; then
    gh release view --repo "${REPO_OWNER}/${REPO_NAME}" --json body -q .body 2>/dev/null \
      || true
    return
  fi
  local body
  body="$(curl -sf "$RELEASES_API" 2>/dev/null)" || return
  if command -v jq &>/dev/null; then
    echo "$body" | jq -r .body
  else
    echo "$body" | sed -n 's/.*"body": *"\(.*\)".*/\1/p' | head -1 | sed 's/\\n/\n/g'
  fi
}

# Strip a leading `v` for comparison.
normalize() { echo "${1#v}"; }

# ── Rollback recipe emission ─────────────────────────────────────────────────

write_rollback_recipe() {
  local pre_sha="$1"
  local reason="$2"
  local recipe="$BACKUP_DIR/ROLLBACK.txt"

  mkdir -p "$BACKUP_DIR"
  cat >"$recipe" <<EOF
Recall Update Rollback — $TIMESTAMP

Update failed: $reason

To roll back this repository and restore the pre-update runtime files:

  cd $RECALL_REPO_DIR
  git reset --hard $pre_sha
  bun install && bun run build
  ./packaging/install.sh restore $TIMESTAMP

Notes:
  - The database file (~/.agents/Recall/recall.db, or legacy ~/.claude/memory.db
    if not yet migrated) is NOT overwritten by restore — it survives.
  - DB schema downgrades are NOT supported. If migrations ran and applied
    a newer schema, you cannot revert the DB via ./packaging/install.sh restore
    alone; you must delete the DB file and re-init from a pre-update
    snapshot under $BACKUP_DIR.
  - If recall_auto_migrate ran, a pre-migration snapshot is preserved at
    $BACKUP_DIR/pre-migrate/ — restore data from there.
  - Release tag fetched from: $RELEASES_API
EOF

  log_warn "Rollback recipe written to: $recipe"
  echo ""
  cat "$recipe"
}

# Traps any failure and emits the rollback recipe before exiting.
PRE_SHA="${RECALL_UPDATE_PRE_SHA:-}"
rollback_on_failure() {
  local code=$?
  if [[ $code -ne 0 ]] && [[ -n "$PRE_SHA" ]] && [[ "$DRY_RUN" != "true" ]]; then
    echo ""
    log_error "Update failed (exit $code)."
    write_rollback_recipe "$PRE_SHA" "Exit code $code during update."
  fi
  exit $code
}

# ── Steps ────────────────────────────────────────────────────────────────────

step_version_check() {
  local cur latest
  cur="$(current_version)"
  latest="$(latest_release_tag)"

  if [[ -z "$latest" ]]; then
    log_warn "Could not fetch latest release from GitHub. Proceeding without version check."
    echo "Current: v$(normalize "$cur")"
    return 0
  fi

  local latest_norm cur_norm
  latest_norm="$(normalize "$latest")"
  cur_norm="$(normalize "$cur")"

  echo "Current: v$cur_norm"
  echo "Latest:  v$latest_norm"

  if [[ "$cur_norm" == "$latest_norm" ]] && [[ "$FORCE" != "true" ]]; then
    log_success "Recall is up to date at v$cur_norm."
    echo "(Pass --force to re-run update anyway.)"
    exit 0
  fi

  if [[ "$CHECK_ONLY" == "true" ]]; then
    echo ""
    echo "Release notes:"
    latest_release_notes | head -20 | sed 's/^/  /'
    echo ""
    echo "To apply: cd $RECALL_REPO_DIR && ./packaging/update.sh"
    exit 0
  fi

  echo ""
  echo "Release notes (excerpt):"
  latest_release_notes | head -10 | sed 's/^/  /'
  echo ""
}

step_confirm() {
  if [[ "$NO_CONFIRM" == "true" ]] || [[ "$DRY_RUN" == "true" ]]; then return; fi
  log_warn "Update will pull, rebuild, and reload hooks."
  log_warn "If Claude Code / OpenCode / Pi is running, exit them BEFORE continuing."
  recall_print_age_cron_plan refresh
  if ! _confirm "Proceed?" "N"; then
    log_warn "Update cancelled"
    exit 0
  fi
}

step_backup() {
  log_info "Creating pre-update backup..."
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "  [dry-run] would create backup at $BACKUP_DIR"
    PRE_SHA="$(git rev-parse HEAD 2>/dev/null || echo "unknown")"
  else
    recall_create_backup
    PRE_SHA="$(git rev-parse HEAD)"
  fi
}

# Auto-migrate legacy install layout to ~/.agents/Recall/. Idempotent: no-op
# when the database already lives at the canonical location.
step_auto_migrate() {
  log_info "Checking for legacy install layout..."
  if [[ "$DRY_RUN" == "true" ]]; then
    local _target
    _target="$(recall_resolve_db_path)"
    if [[ -f "$_target" ]]; then
      echo "  [dry-run] DB already at canonical location: $_target — no migration needed"
    elif [[ -f "$CLAUDE_DIR/memory.db" ]]; then
      echo "  [dry-run] would migrate $CLAUDE_DIR/memory.db → $_target"
    else
      echo "  [dry-run] no legacy DB found"
    fi
    return
  fi
  recall_create_install_root
  recall_auto_migrate
}

step_fetch_and_pull() {
  log_info "Fetching latest tags..."
  run git fetch --tags origin

  log_info "Pulling (fast-forward only)..."
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "  [dry-run] would: git pull --ff-only origin main"
    return
  fi

  if ! git pull --ff-only origin main; then
    log_error "git pull --ff-only failed — you likely have local commits or a dirty tree."
    log_error "Resolve manually, then re-run ./packaging/update.sh."
    exit 1
  fi

  local lifecycle_diff=0
  git diff --quiet "$PRE_SHA" HEAD -- packaging/update.sh lib/install-lib.sh || lifecycle_diff=$?
  if [[ $lifecycle_diff -gt 1 ]]; then
    log_error "Could not determine whether lifecycle files changed after pull."
    exit "$lifecycle_diff"
  fi
  if [[ $lifecycle_diff -eq 1 ]] && [[ "${RECALL_UPDATE_REEXECUTED:-0}" != "1" ]]; then
    log_info "Lifecycle updater changed — continuing with the freshly pulled version..."
    RECALL_UPDATE_REEXECUTED=1 \
      RECALL_UPDATE_PRE_SHA="$PRE_SHA" \
      TIMESTAMP="$TIMESTAMP" \
      BACKUP_DIR="$BACKUP_DIR" \
      exec bash "$SCRIPT_DIR/update.sh" ${UPDATE_ARGS[@]+"${UPDATE_ARGS[@]}"}
  fi
}

step_install_and_build() {
  log_info "Installing dependencies (bun install)..."
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "  [dry-run] would: bun install"
  else
    bun install
  fi

  log_info "Building (bun run build)..."
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "  [dry-run] would: bun run build"
  else
    bun run build
  fi
}

# Re-link the global `recall` / `recall-mcp` binaries.
#
# bun install will drop a fresh `dist/` but does NOT touch ~/.bun/bin
# symlinks, so stale links can linger — or, if a prior `bun unlink` /
# `bun upgrade` / homedir pruning removed them, the symlinks are just
# gone. Without active symlinks the MCP server entry in settings.json
# (command: /Users/*/.bun/bin/recall-mcp) fails silently on the next
# Claude Code / OpenCode / Pi restart. Re-running `bun link` every
# update is cheap insurance.
#
# Mirrors install.sh Step 4: bun link, npm link fallback, warn on
# macOS if both fail.
# Delegates to recall_link_global from lib/install-lib.sh, which does
# bun link → verify bin symlinks → npm link fallback → verify again →
# fail loudly with diagnostic. The verification step (added in 0.7.22)
# catches the silent-no-op case where bun link exits 0 but doesn't
# actually refresh ~/.bun/bin/recall{,-mcp}.
step_link_global() {
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "  [dry-run] would: bun link (+ verify ~/.bun/bin/recall, recall-mcp)"
    return
  fi

  if ! recall_link_global; then
    exit 1
  fi
}

step_refresh_age_cron() {
  log_info "Refreshing quarterly age cron if it is already scheduled..."
  recall_refresh_age_cron
  recall_print_age_cron_notice
}

step_migrate() {
  if [[ "$NO_MIGRATE" == "true" ]]; then
    log_warn "--no-migrate: skipping database migrations"
    return
  fi

  log_info "Applying database migrations (recall init)..."
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "  [dry-run] would: recall init"
    return
  fi

  local mem_bin="$HOME/.bun/bin/recall"
  if [[ ! -x "$mem_bin" ]]; then
    mem_bin="$(which recall 2>/dev/null || echo "")"
  fi
  if [[ -z "$mem_bin" ]]; then
    log_error "recall binary not found after step_link_global — symlinks must have been removed."
    log_error "Recovery: cd $RECALL_REPO_DIR && bun link"
    exit 1
  fi
  "$mem_bin" init
}

step_refresh_runtime() {
  log_info "Refreshing runtime files (canonical + symlinks)..."
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "  [dry-run] would: write canonicals to $RECALL_DIR, refresh host links, and refresh native package registrations"
    echo "  [dry-run] would: migrate Recall-owned Claude/Pi MEMORY bootstraps and refresh all detected platform guides, prompts, and skills"
    return
  fi
  # The collision rule in recall_link backs up any user-modified file at the
  # symlink target before replacing it, so the .new-suffix drift dance the
  # legacy version did is no longer needed.
  recall_copy_runtime_files
  recall_configure_mcp
  recall_configure_claude_md

  # recall_copy_runtime_files only refreshes the Claude guide + slash commands.
  # Without the calls below, existing OpenCode/Pi users who run update.sh never
  # receive guide or agent-prompt updates (the bug this step fixes). Reuse the
  # same shared installers install.sh calls — each is idempotent (copy canonical
  # + relink), so re-running is safe. Detection mirrors install.sh exactly via
  # the shared recall_detect_platforms (DRY: no duplicated `command -v` checks).
  # --quiet: reuse detection for the flags without reprinting the "Detected:"
  # lines the install run already showed.
  recall_detect_platforms --quiet
  if [[ "$OPENCODE_DETECTED" == "true" ]]; then
    recall_install_opencode_platform
  fi
  if [[ "$PI_DETECTED" == "true" ]]; then
    recall_install_pi_platform
  fi
  if [[ "$GROK_DETECTED" == "true" ]]; then
    recall_install_grok_platform
  fi
  if [[ "$OMP_DETECTED" == "true" ]]; then
    recall_install_omp_platform
  fi
  recall_install_cursor_skills
}

step_reregister_hooks() {
  log_info "Re-registering all hooks (permanently fixes Bug 1 class)..."
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "  [dry-run] would: rename legacy hook entries + recall_register_all_hooks + cleanup stale symlinks"
    return
  fi

  # Phase 2 migration: rewrite legacy hook names (SessionExtract → RecallExtract
  # etc.) inside settings.json BEFORE re-registering. recall_register_hook is
  # idempotent on hook *name* matching, so without this step the new RecallExtract
  # registration would be added alongside a stale SessionExtract entry.
  recall_rename_hooks_in_settings

  recall_register_all_hooks

  # Cleanup: remove stale Recall-managed symlinks at the legacy hook paths
  # (~/.claude/hooks/SessionExtract.ts etc.). Only removes symlinks whose
  # target resolves under $RECALL_DIR — user files at those paths are kept.
  local stale
  for stale in SessionExtract SessionRecall SessionPreCompact BatchExtract TelosSync ClearExtract; do
    recall_unlink_if_managed "$CLAUDE_DIR/hooks/$stale.ts"
  done
}

step_verify() {
  log_info "Verifying..."
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "  [dry-run] would: recall --version && recall stats && verify ~/.bun/bin/recall{,-mcp}"
    return
  fi

  # Re-verify symlinks. step_link_global verified them earlier, but a parallel
  # process (bun upgrade, homebrew cleanup, package manager) could have removed
  # them in the interim. The MCP server entry in settings.json points directly
  # at ~/.bun/bin/recall-mcp, so a missing symlink here means the next Claude
  # Code / OpenCode / Pi restart will silently fail to load Recall.
  if ! recall_verify_global_link; then
    log_error "Verification failed: bin symlinks missing or stale at end of update."
    log_error "Recovery: cd $RECALL_REPO_DIR && bun link"
    exit 1
  fi

  local mem_bin="$HOME/.bun/bin/recall"
  [[ ! -x "$mem_bin" ]] && mem_bin="$(which recall 2>/dev/null || echo "")"
  if [[ -z "$mem_bin" ]]; then
    log_error "Verification failed: recall binary not found on PATH or at ~/.bun/bin/recall."
    log_error "Recovery: cd $RECALL_REPO_DIR && bun link"
    exit 1
  fi

  if ! "$mem_bin" --version >/dev/null 2>&1; then
    log_error "Verification failed: '$mem_bin --version' did not run cleanly."
    log_error "Recovery: cd $RECALL_REPO_DIR && bun install && bun run build && bun link"
    exit 1
  fi

  # Walk every expected symlink and report any that are missing or wrong.
  # Mirror of the install.sh self-check — see install-lib.sh:recall_verify_install
  # for the rationale (catches mid-step interruptions that leave canonicals
  # in place but no platform-home symlinks).
  if ! recall_verify_install; then
    # recall_verify_install already prints the canonical recovery story
    # (recall_print_recovery) — don't hand-write a second, divergent one.
    log_error "Symlink verification failed after update."
    exit 1
  fi

  # Provision the embedding model (#240). This is the path that regressed: the
  # model default swapped in #107/#160 and update.sh never pulled the new one,
  # so every updated install silently lost semantic search. Optional by design —
  # never exits non-zero.
  recall_provision_embedding_model

  "$mem_bin" --version
  "$mem_bin" stats 2>/dev/null | head -10 || log_warn "recall stats output non-zero (db may be empty)"
}

step_report() {
  echo ""
  _banner success "Update Complete"
  echo ""
  log_success "Recall updated to v$(normalize "$(current_version)")"
  echo ""
  echo "Backup:    $BACKUP_DIR"
  echo "PRE_SHA:   $PRE_SHA"
  echo ""
  if ls "$CLAUDE_DIR/MEMORY"/*.new 2>/dev/null; then
    echo "Drift preserved — review .new files in ~/.claude/MEMORY/ and merge manually."
    echo ""
  fi
  echo "Next step: restart Claude Code / OpenCode / Pi to load the new hooks."
  echo ""
}

# ── Main ─────────────────────────────────────────────────────────────────────

run_post_pull_steps() {
  step_install_and_build
  step_link_global
  step_migrate
  step_refresh_runtime
  step_reregister_hooks
  step_verify
  step_refresh_age_cron
  run recall_install_empryo_platform update
  step_report
}

main() {
  trap rollback_on_failure ERR

  # Best-effort gum install (gated on RECALL_NO_GUM=1) for consistent UX.
  _try_install_gum

  echo ""
  _banner info "Recall Update"
  echo ""
  echo "Mode: $([[ "$DRY_RUN" == "true" ]] && echo "DRY-RUN (no changes)" || echo "LIVE")"
  [[ "$FORCE" == "true" ]] && echo "Force: YES (will rerun even if already current)"
  [[ "$NO_MIGRATE" == "true" ]] && echo "No-migrate: YES"
  echo ""

  # Surface a leftover completion sentinel from an interrupted prior
  # install/update (warn-only; re-running converges) before we begin (#27).
  recall_warn_if_install_incomplete

  if [[ "${RECALL_UPDATE_REEXECUTED:-0}" == "1" ]]; then
    run_post_pull_steps
    return
  fi

  step_version_check
  [[ "$CHECK_ONLY" == "true" ]] && exit 0

  step_confirm
  step_backup
  step_auto_migrate
  step_fetch_and_pull
  run_post_pull_steps
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main
fi
