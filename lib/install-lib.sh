#!/bin/bash
#
# Recall — shared install/update/uninstall library
#
# Sourced by install.sh, update.sh, and uninstall.sh. Every function prefixed
# with `recall_` to avoid collisions when another script sources this and also
# defines its own helpers.
#
# Environment assumptions:
#   - Globals (CLAUDE_DIR, BACKUP_BASE, TIMESTAMP, BACKUP_DIR, RECALL_OS, etc.)
#     are set with safe defaults here; callers may override BEFORE sourcing.
#   - Log helpers (log_info/log_success/log_warn/log_error) are defined only
#     if the caller hasn't already — lets tests stub them with no-ops.
#
# Behavior contract: every function is idempotent. Re-running install/update
# must always converge on the same settings.json / hooks / CLAUDE.md state.
#

# ── Globals ──────────────────────────────────────────────────────────────────

# Repo root, resolved from this file's own location. Callers (install.sh,
# update.sh, uninstall.sh) all live in the repo root and source this library
# from lib/install-lib.sh, so `dirname BASH_SOURCE/..` is the repo every time.
#
# This replaces $(pwd) for source-file lookups (FOR_*.md, agent-skills/,
# hooks/, opencode/, pi/). $(pwd) silently mis-resolved whenever a user
# invoked a script via absolute path from another cwd — the copy/link
# loops then skipped and `recall_verify_install` reported every Recall
# symlink as missing. DRY single source of truth for the repo path.
if [[ -z "${RECALL_REPO_DIR:-}" ]]; then
  RECALL_REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fi
_RECALL_JSONC_LIB="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/jsonc-mcp.ts"
: "${CLAUDE_DIR:=$HOME/.claude}"
# Host config paths are absolute home paths; lifecycle installs never write a
# project-local .claude, so running from $HOME cannot alias a project config.
# Recall install root — canonical home for hooks, commands, guides, the DB,
# and backups. Claude/OpenCode homes receive per-file symlinks back here; Pi's
# extensions + skills load through its native package manifest. This is the
# one supported location: there is no user-facing relocation, and the runtime
# (hooks, CLI, MCP) does not read $RECALL_DIR. The := default exists only so
# the install tests and e2e harnesses can sandbox the tree.
: "${RECALL_DIR:=$HOME/.agents/Recall}"
: "${RECALL_SHARED_DIR:=$RECALL_DIR/shared}"
: "${RECALL_SHARED_HOOKS_DIR:=$RECALL_SHARED_DIR/hooks}"
: "${RECALL_SHARED_HOOKS_LIB_DIR:=$RECALL_SHARED_HOOKS_DIR/lib}"
: "${RECALL_SHARED_SKILLS_DIR:=$RECALL_SHARED_DIR/skills}"
: "${RECALL_CLAUDE_ROOT:=$RECALL_DIR/claude}"
: "${RECALL_CLAUDE_COMMANDS_DIR:=$RECALL_CLAUDE_ROOT/commands/Recall}"
: "${RECALL_OPENCODE_ROOT:=$RECALL_DIR/opencode}"
: "${RECALL_OPENCODE_PLUGINS_DIR:=$RECALL_OPENCODE_ROOT/plugins}"
# Single source of truth for what Recall owns under $OPENCODE_CONFIG_DIR/plugins.
# uninstall.sh sources this file, so both the install and the uninstall loops
# read the same names — adding a plugin or helper here is the only edit needed.
RECALL_OPENCODE_PLUGINS=(RecallExtract.ts RecallPreCompact.ts)
RECALL_OPENCODE_PLUGIN_HELPERS=(session-export.ts)
: "${RECALL_PI_ROOT:=$RECALL_DIR/pi}"
: "${RECALL_GROK_ROOT:=$RECALL_DIR/grok}"
: "${RECALL_GROK_HOOKS_DIR:=$RECALL_GROK_ROOT/hooks}"
: "${RECALL_MEMORY_DIR:=$RECALL_DIR/MEMORY}"

# Completion sentinel — written at install start, removed only after the
# post-install self-check passes. Only install.sh marks/clears it; update.sh
# merely warns when it finds one. A stale marker on a later run means a prior
# install was interrupted before it could verify (SIGKILL, closed terminal,
# power loss). See recall_mark_install_incomplete / #27.
: "${RECALL_INSTALL_MARKER:=$RECALL_DIR/.install-incomplete}"

# Backups live under the install root now (was $CLAUDE_DIR/backups/recall).
: "${TIMESTAMP:=$(date +%Y%m%d_%H%M%S)}"
: "${BACKUP_BASE:=$RECALL_DIR/backups}"
: "${BACKUP_DIR:=$BACKUP_BASE/$TIMESTAMP}"

# Newest full backups to retain; latest is also protected if older.
RECALL_BACKUP_KEEP=2

# Colors — defined only when stdout is a TTY (so curl|bash, CI, and piped
# output stay clean). Tests can override by exporting RED/GREEN/etc. before
# sourcing — those overrides win because of the := default operator.
if [[ -t 1 ]] && [[ "${NO_COLOR:-}" != "1" ]]; then
  : "${RED:=$'\033[0;31m'}"
  : "${GREEN:=$'\033[0;32m'}"
  : "${YELLOW:=$'\033[1;33m'}"
  : "${BLUE:=$'\033[0;34m'}"
  : "${CYAN:=$'\033[0;36m'}"
  : "${MAGENTA:=$'\033[0;35m'}"
  : "${BOLD:=$'\033[1m'}"
  : "${DIM:=$'\033[2m'}"
  : "${NC:=$'\033[0m'}"
else
  : "${RED:=}"
  : "${GREEN:=}"
  : "${YELLOW:=}"
  : "${BLUE:=}"
  : "${CYAN:=}"
  : "${MAGENTA:=}"
  : "${BOLD:=}"
  : "${DIM:=}"
  : "${NC:=}"
fi

# Step counter — set STEP_TOTAL up front in install.sh, _step() increments STEP_NUM
: "${STEP_NUM:=0}"
: "${STEP_TOTAL:=0}"

# OS detection (populated by recall_detect_os; can be overridden in tests)
: "${RECALL_OS:=}"

# Platform configuration
: "${OPENCODE_CONFIG_DIR:=${XDG_CONFIG_HOME:-$HOME/.config}/opencode}"
: "${PI_CONFIG_DIR:=${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}}"
case "$PI_CONFIG_DIR" in
  "~"|"~/"*) PI_CONFIG_DIR="$HOME${PI_CONFIG_DIR#\~}" ;;
  file://*)
    if _decoded="$(bun -e 'process.stdout.write(require("node:url").fileURLToPath(process.argv[1]))' "$PI_CONFIG_DIR" 2>/dev/null)" && [[ -n "$_decoded" ]]; then
      PI_CONFIG_DIR="$_decoded"
    fi
    unset _decoded
    ;;
esac
: "${GROK_CONFIG_DIR:=${GROK_HOME:-$HOME/.grok}}"
# The lifecycle installer owns only omp skills; native capture is managed
# separately through the package's omp extension. This config dir is solely
# the target for `~/.omp/agent/skills`.
: "${OMP_CONFIG_DIR:=$HOME/.omp/agent}"

# Platform detection flags (populated by recall_detect_platforms,
# possibly cleared again by recall_select_platforms when the user opts out)
: "${CLAUDE_CODE_DETECTED:=false}"
: "${OPENCODE_DETECTED:=false}"
: "${PI_DETECTED:=false}"
: "${GROK_DETECTED:=false}"
: "${EMPRYO_DETECTED:=false}"
: "${OMP_DETECTED:=false}"

# When true, recall_select_platforms / _confirm skip their interactive prompts.
# Set via install.sh --yes / -y, or implicitly when stdin is not a TTY.
: "${NO_CONFIRM:=false}"


# Files that install.sh / update.sh back up before modifying.
# Both the legacy DB path (~/.claude/memory.db) and the new canonical path
# (~/.agents/Recall/recall.db) are listed so a snapshot survives migration.
if [[ -z "${FILES_TO_BACKUP+x}" ]]; then
  FILES_TO_BACKUP=(
    "$CLAUDE_DIR/.mcp.json"
    "$HOME/.claude.json"
    "$CLAUDE_DIR/CLAUDE.md"
    "$CLAUDE_DIR/settings.json"
    "$CLAUDE_DIR/memory.db"
    "$RECALL_DIR/recall.db"
    "$OPENCODE_CONFIG_DIR/opencode.json"
    "$PI_CONFIG_DIR/mcp.json"
    "$PI_CONFIG_DIR/AGENTS.md"
    "$HOME/.empryo/config.json"
    "$GROK_CONFIG_DIR/hooks/RecallLifecycle.json"
  )
fi

# ── Log helpers (respect pre-existing definitions) ───────────────────────────
#
# Glyph-prefixed status lines, inspired by Starship's installer. Each level
# has a distinct character + color; the prefix is single-glyph so the rest of
# the line reads as natural prose.
#
#   →  info       (blue)    routine progress
#   ✓  success    (green)   step completed
#   ⚠  warn       (yellow)  non-fatal degradation
#   ✗  error      (red)     fatal; exit imminent
#

if ! declare -F log_info >/dev/null 2>&1; then
  log_info() { printf '%b→%b %s\n' "$BLUE" "$NC" "$1"; }
fi
if ! declare -F log_success >/dev/null 2>&1; then
  log_success() { printf '%b✓%b %s\n' "$GREEN" "$NC" "$1"; }
fi
if ! declare -F log_warn >/dev/null 2>&1; then
  log_warn() { printf '%b⚠%b %s\n' "$YELLOW" "$NC" "$1"; }
fi
if ! declare -F log_error >/dev/null 2>&1; then
  log_error() { printf '%b✗%b %s\n' "$RED" "$NC" "$1" >&2; }
fi

# _step "verb" "detail" — render a numbered step with right-aligned 12-char
# verb in bold green and a detail string. Increments STEP_NUM. Volta-inspired.
#
#   [3/9]   Installing  bun dependencies
#
if ! declare -F _step >/dev/null 2>&1; then
  _step() {
    STEP_NUM=$((STEP_NUM + 1))
    local verb="${1:-}"
    local detail="${2:-}"
    # CURRENT_STEP is read by the error trap (yellow-3.3) so failure messages
    # name the right step automatically.
    CURRENT_STEP="${verb} · ${detail}"
    if [[ "$STEP_TOTAL" -gt 0 ]]; then
      printf '\n%b[%d/%d]%b %b%12s%b  %s\n' \
        "$DIM" "$STEP_NUM" "$STEP_TOTAL" "$NC" \
        "${BOLD}${GREEN}" "$verb" "$NC" "$detail"
    else
      printf '\n%b%12s%b  %s\n' "${BOLD}${GREEN}" "$verb" "$NC" "$detail"
    fi
  }
fi

# ── Captured-output runner ──────────────────────────────────────────────────
#
# _run_quiet "label" command [args...] — runs command with stdout+stderr
# redirected to RECALL_INSTALL_LOG (default /tmp/recall-install.log). Renders
# a single status line that flips from "→ label..." to "✓ label (Ns)" on
# success or "✗ label (exit N)" + the last 10 log lines on failure.
#
# Set RECALL_VERBOSE=1 to bypass capture entirely (stdout passthrough).
#
: "${RECALL_INSTALL_LOG:=/tmp/recall-install.log}"

if ! declare -F _run_quiet >/dev/null 2>&1; then
  _run_quiet() {
    local label="${1:-running}"
    shift
    local logfile="$RECALL_INSTALL_LOG"

    if [[ "${RECALL_VERBOSE:-0}" == "1" ]]; then
      printf '  %b→%b  %s\n' "$BLUE" "$NC" "$label"
      "$@"
      return $?
    fi

    : >"$logfile" || logfile=/dev/null
    local start_ts
    start_ts=$(date +%s)
    printf '  %b→%b  %s' "$BLUE" "$NC" "$label"

    if "$@" >>"$logfile" 2>&1; then
      local elapsed=$(( $(date +%s) - start_ts ))
      printf '\r  %b✓%b  %s %b(%ds)%b\n' "$GREEN" "$NC" "$label" "$DIM" "$elapsed" "$NC"
      return 0
    else
      local rc=$?
      local elapsed=$(( $(date +%s) - start_ts ))
      printf '\r  %b✗%b  %s %b(exit %d, %ds)%b\n' "$RED" "$NC" "$label" "$RED" "$rc" "$elapsed" "$NC"
      if [[ -s "$logfile" ]]; then
        echo ""
        printf '  %blast 10 lines of %s:%b\n' "$DIM" "$logfile" "$NC"
        tail -n 10 "$logfile" | sed 's/^/    /'
      fi
      return "$rc"
    fi
  }
fi

# ── Gum integration ─────────────────────────────────────────────────────────
#
# Charmbracelet's gum gives us animated spinners, multi-select pickers, and
# styled banners — but it's an optional Go binary, not a hard dep. The flow:
#
#   1. _detect_gum()       — sets HAS_GUM=true|false based on what's present.
#   2. _try_install_gum()  — attempts brew (mac) then GitHub release binary.
#                            30s timeout per path; silent failure → bash mode.
#   3. _confirm/_choose/_spin/_style/_banner wrappers branch on $HAS_GUM.
#
# Opt-out: set RECALL_NO_GUM=1 or pass --no-gum. We never install gum without
# explicit consent given by the user running install.sh.
#
# Required minimum gum version: 0.14 (released 2024-09; first stable spin API).

: "${HAS_GUM:=}"
: "${RECALL_NO_GUM:=0}"
: "${RECALL_GUM_MIN_MAJOR:=0}"
: "${RECALL_GUM_MIN_MINOR:=14}"

_detect_gum() {
  if [[ "$RECALL_NO_GUM" == "1" ]]; then
    HAS_GUM=false
    return 0
  fi
  if ! command -v gum &>/dev/null; then
    HAS_GUM=false
    return 1
  fi
  local v major minor
  v=$(gum --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1)
  if [[ -z "$v" ]]; then
    HAS_GUM=false
    return 1
  fi
  major=${v%%.*}
  minor=${v#*.}; minor=${minor%%.*}
  if (( major > RECALL_GUM_MIN_MAJOR )) || \
     (( major == RECALL_GUM_MIN_MAJOR && minor >= RECALL_GUM_MIN_MINOR )); then
    HAS_GUM=true
    return 0
  fi
  HAS_GUM=false
  return 1
}

# Auto-install fallback chain. Each path is timeout-bounded; on any failure
# (including timeout), falls through. After exhausting paths, HAS_GUM stays
# false and the install continues in bash mode.
_try_install_gum() {
  if [[ "$RECALL_NO_GUM" == "1" ]]; then
    HAS_GUM=false
    return 0
  fi

  # Already installed and meets minimum?
  if _detect_gum; then return 0; fi

  # brew on macOS
  if [[ "$RECALL_OS" == "macos" ]] && command -v brew &>/dev/null; then
    if _run_quiet "Installing gum via brew" \
       bash -c 'timeout 30 brew install gum >/dev/null 2>&1'; then
      _detect_gum && return 0
    fi
  fi

  # GitHub release binary — universal fallback
  if _run_quiet "Installing gum from GitHub releases" _install_gum_binary; then
    # Make sure the new binary is on PATH for this session
    case ":$PATH:" in
      *":$HOME/.local/bin:"*) ;;
      *) export PATH="$HOME/.local/bin:$PATH" ;;
    esac
    _detect_gum && return 0
  fi

  # Bash-mode fallback is a supported outcome, not an error. Callers run
  # under `set -e` (install.sh, update.sh) and must not die because gum
  # could not be installed — HAS_GUM=false is the signal they act on.
  HAS_GUM=false
  return 0
}

_install_gum_binary() {
  local os arch version asset
  case "$(uname -s)" in
    Darwin) os="Darwin" ;;
    Linux)  os="Linux" ;;
    *) return 1 ;;
  esac
  case "$(uname -m)" in
    arm64|aarch64) arch="arm64" ;;
    x86_64|amd64)  arch="x86_64" ;;
    *) return 1 ;;
  esac

  # Discover latest version. Cap at 10s — we don't want to block the install.
  version=$(timeout 10 curl -fsSL \
    "https://api.github.com/repos/charmbracelet/gum/releases/latest" 2>/dev/null \
    | grep '"tag_name"' | head -1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1)
  [[ -z "$version" ]] && return 1

  asset="gum_${version}_${os}_${arch}.tar.gz"
  local dl="https://github.com/charmbracelet/gum/releases/download/v${version}/${asset}"
  local sumurl="https://github.com/charmbracelet/gum/releases/download/v${version}/checksums.txt"

  local tmpdir
  tmpdir=$(mktemp -d 2>/dev/null) || return 1

  if ! timeout 25 curl -fsSL "$dl" -o "$tmpdir/$asset" 2>/dev/null; then
    rm -rf "$tmpdir"
    return 1
  fi

  # SHA256 verify (best-effort: skip if checksum file unreachable)
  if timeout 10 curl -fsSL "$sumurl" -o "$tmpdir/checksums.txt" 2>/dev/null; then
    local expected actual
    expected=$(grep "  $asset\$" "$tmpdir/checksums.txt" 2>/dev/null | awk '{print $1}' | head -1)
    if [[ -n "$expected" ]]; then
      if command -v shasum &>/dev/null; then
        actual=$(shasum -a 256 "$tmpdir/$asset" | awk '{print $1}')
      elif command -v sha256sum &>/dev/null; then
        actual=$(sha256sum "$tmpdir/$asset" | awk '{print $1}')
      fi
      if [[ -n "$actual" ]] && [[ "$expected" != "$actual" ]]; then
        log_warn "gum checksum mismatch — refusing to install (expected $expected, got $actual)"
        rm -rf "$tmpdir"
        return 1
      fi
    fi
  fi

  if ! tar xzf "$tmpdir/$asset" -C "$tmpdir" 2>/dev/null; then
    rm -rf "$tmpdir"
    return 1
  fi

  # The release tarball extracts into a versioned subdir; the binary may
  # also be at the tarball root depending on Charm's packaging.
  local bin
  bin=$(find "$tmpdir" -name gum -type f -perm -u+x 2>/dev/null | head -1)
  if [[ -z "$bin" ]]; then
    bin=$(find "$tmpdir" -name gum -type f 2>/dev/null | head -1)
  fi
  if [[ -z "$bin" ]] || [[ ! -f "$bin" ]]; then
    rm -rf "$tmpdir"
    return 1
  fi

  mkdir -p "$HOME/.local/bin"
  cp "$bin" "$HOME/.local/bin/gum"
  chmod +x "$HOME/.local/bin/gum"
  rm -rf "$tmpdir"
  return 0
}

# ── UX wrapper functions ────────────────────────────────────────────────────
#
# Every interactive primitive routes through one of these. Each branches on
# $HAS_GUM. Bash fallbacks are cyan-1.x compatible: glyphs, gated colors,
# captured stdout for slow ops.

# _confirm "question" [default=Y]
# Returns 0 for yes, 1 for no. Honors NO_CONFIRM=true (bypasses prompt and
# returns the default).
_confirm() {
  local q="${1:-Continue?}"
  local default="${2:-Y}"

  if [[ "${NO_CONFIRM:-}" == "true" ]] || [[ ! -t 0 ]]; then
    [[ "$default" == "Y" ]] && return 0 || return 1
  fi

  if [[ "$HAS_GUM" == "true" ]]; then
    if [[ "$default" == "Y" ]]; then
      gum confirm --default=true "$q"
    else
      gum confirm --default=false "$q"
    fi
    return $?
  fi

  local prompt
  if [[ "$default" == "Y" ]]; then prompt="$q [Y/n] "; else prompt="$q [y/N] "; fi
  read -p "$prompt" -r
  if [[ "$default" == "Y" ]]; then
    [[ "$REPLY" =~ ^[Nn] ]] && return 1 || return 0
  else
    [[ "$REPLY" =~ ^[Yy] ]] && return 0 || return 1
  fi
}

# _choose "title" "opt1" "opt2" ... — multi-select picker.
# Prints selected options to stdout, one per line. NO_CONFIRM/non-TTY selects
# all options.
_choose() {
  local title="${1:-Select}"
  shift
  if [[ $# -eq 0 ]]; then return 0; fi

  if [[ "${NO_CONFIRM:-}" == "true" ]] || [[ ! -t 0 ]]; then
    printf '%s\n' "$@"
    return 0
  fi

  if [[ "$HAS_GUM" == "true" ]]; then
    local selected=""
    selected=$(IFS=,; echo "$*")
    gum choose --no-limit --selected="$selected" --header="$title" "$@"
    return $?
  fi

  # Bash fallback: per-option Y/n
  printf '%b→%b %s\n' "$BLUE" "$NC" "$title"
  local opt
  for opt in "$@"; do
    read -p "    Configure $opt? [Y/n] " -r
    if [[ ! "$REPLY" =~ ^[Nn] ]]; then
      echo "$opt"
    fi
  done
}

# _spin "label" -- command [args...]
# gum: animated spinner around the command. bash fallback: _run_quiet's
# captured-output path.
_spin() {
  local label="${1:-Working...}"
  shift
  [[ "${1:-}" == "--" ]] && shift

  if [[ "$HAS_GUM" == "true" ]] && [[ -t 1 ]]; then
    if gum spin --spinner dot --title "$label" --show-output -- "$@" \
        >>"$RECALL_INSTALL_LOG" 2>&1; then
      printf '  %b✓%b  %s\n' "$GREEN" "$NC" "$label"
      return 0
    else
      local rc=$?
      printf '  %b✗%b  %s %b(exit %d)%b\n' "$RED" "$NC" "$label" "$RED" "$rc" "$NC"
      tail -n 10 "$RECALL_INSTALL_LOG" 2>/dev/null | sed 's/^/    /'
      return "$rc"
    fi
  fi

  _run_quiet "$label" "$@"
}

# _style "text" — render a styled bordered text block (single line).
_style() {
  local text="${1:-}"
  if [[ "$HAS_GUM" == "true" ]]; then
    gum style --border rounded --padding "1 2" --foreground 214 "$text"
    return 0
  fi
  printf '%b┌─%b %s\n%b└──%b\n' "$YELLOW" "$NC" "$text" "$YELLOW" "$NC"
}

# _panel <tone> "TITLE" "line1" "line2" ...
#
# Multi-line bordered panel. Used for pre-flight summary, post-flight
# self-check, and error reports. gum: rounded styled box. bash: 60-col
# left-aligned ASCII box.
_panel() {
  local tone="${1:-info}"
  shift
  local title="${1:-}"
  shift
  local ansi gum_color
  case "$tone" in
    success) ansi="$GREEN";  gum_color=46  ;;
    warn)    ansi="$BLUE";   gum_color=39  ;;
    error)   ansi="$RED";    gum_color=196 ;;
    info|*)  ansi="$YELLOW"; gum_color=214 ;;
  esac

  if [[ "$HAS_GUM" == "true" ]]; then
    {
      [[ -n "$title" ]] && { printf '%s\n' "$title"; printf '\n'; }
      printf '%s\n' "$@"
    } | gum style --border rounded --padding "1 2" --width 60 \
                  --foreground "$gum_color" --border-foreground "$gum_color"
    return 0
  fi

  # Bash fallback: 60-col panel (58 inner) with left-aligned content
  local width=58
  local hr="──────────────────────────────────────────────────────────"
  printf '%b╭%s╮%b\n' "$ansi" "$hr" "$NC"
  if [[ -n "$title" ]]; then
    _panel_line "$ansi" "$width" "${BOLD}${title}${NC}" 1
    _panel_line "$ansi" "$width" "" 0
  fi
  local line
  for line in "$@"; do
    _panel_line "$ansi" "$width" "$line" 0
  done
  printf '%b╰%s╯%b\n' "$ansi" "$hr" "$NC"
}

# _panel_line color width text has-bold-codes — internal helper. When
# has-bold-codes=1, we strip ANSI before measuring length so padding lines up.
_panel_line() {
  local color="$1"
  local width="$2"
  local text="$3"
  local has_codes="${4:-0}"
  local visible="$text"
  if [[ "$has_codes" == "1" ]]; then
    # Strip ANSI escape sequences for length measurement
    visible=$(printf '%s' "$text" | sed 's/\x1b\[[0-9;]*[a-zA-Z]//g')
  fi
  local plen=${#visible}
  local pad=$(( width - plen - 2 ))
  [[ $pad -lt 0 ]] && pad=0
  printf '%b│%b  %b%*s%b│%b\n' "$color" "$NC" "$text" "$pad" '' "$color" "$NC"
}

# _banner <tone> "title" [subtitle ...]
#
#   tone: info | success | warn | error (controls border color)
#
# gum: rounded styled box. bash: 60-col ASCII box matching cyan-1.3 width.
_banner() {
  local tone="${1:-info}"
  shift
  local title="${1:-}"
  shift
  local ansi gum_color
  case "$tone" in
    success) ansi="$GREEN";  gum_color=46  ;;
    warn)    ansi="$BLUE";   gum_color=39  ;;
    error)   ansi="$RED";    gum_color=196 ;;
    info|*)  ansi="$YELLOW"; gum_color=214 ;;
  esac

  if [[ "$HAS_GUM" == "true" ]]; then
    if [[ $# -gt 0 ]]; then
      gum style --border double --padding "1 4" --align center \
                --width 60 --foreground "$gum_color" --border-foreground "$gum_color" \
                "$title" "$@"
    else
      gum style --border double --padding "1 4" --align center \
                --width 60 --foreground "$gum_color" --border-foreground "$gum_color" \
                "$title"
    fi
    return 0
  fi

  printf '%b╔══════════════════════════════════════════════════════════╗%b\n' "$ansi" "$NC"
  _banner_line "$ansi" "$title"
  local line
  for line in "$@"; do
    _banner_line "$ansi" "$line"
  done
  printf '%b╚══════════════════════════════════════════════════════════╝%b\n' "$ansi" "$NC"
}

_banner_line() {
  local color="${1:-}"
  local text="${2:-}"
  local width=58
  local plen=${#text}
  if (( plen > width )); then
    text="${text:0:$width}"
    plen=$width
  fi
  local left=$(( (width - plen) / 2 ))
  local right=$(( width - plen - left ))
  printf '%b║%b%*s%s%*s%b║%b\n' "$color" "$NC" "$left" "" "$text" "$right" "" "$color" "$NC"
}

# ── OS detection ─────────────────────────────────────────────────────────────

recall_detect_os() {
  case "$(uname -s)" in
  Darwin) RECALL_OS="macos" ;;
  Linux) RECALL_OS="linux" ;;
  *) RECALL_OS="unknown" ;;
  esac
}

# ── Prerequisites check ──────────────────────────────────────────────────────

recall_check_prerequisites() {
  local missing=()

  command -v node &>/dev/null || missing+=("node")
  command -v bun &>/dev/null || missing+=("bun")
  command -v npm &>/dev/null || missing+=("npm")

  if [[ ${#missing[@]} -gt 0 ]]; then
    log_error "Missing prerequisites: ${missing[*]}"
    echo ""
    if [[ "$RECALL_OS" == "macos" ]]; then
      echo "Install on macOS:"
      for dep in "${missing[@]}"; do
        case "$dep" in
        node | npm) echo "  brew install node" ;;
        bun) echo "  brew install oven-sh/bun/bun" ;;
        esac
      done
    elif [[ "$RECALL_OS" == "linux" ]]; then
      echo "Install on Linux:"
      for dep in "${missing[@]}"; do
        case "$dep" in
        node | npm) echo "  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs" ;;
        bun) echo "  curl -fsSL https://bun.sh/install | bash && source ~/.bashrc" ;;
        esac
      done
    else
      echo "Please install the missing tools first. See README.md."
    fi
    return 1
  fi

  log_success "Prerequisites OK (node, bun, npm) on $RECALL_OS"

  # Warn if cloned to a temporary directory (bun link will break on reboot)
  local install_dir="$(pwd)"
  if [[ "$install_dir" == /tmp/* ]] || [[ "$install_dir" == /var/tmp/* ]]; then
    echo ""
    log_warn "Recall is in a temporary directory ($install_dir)!"
    log_warn "bun link creates symlinks back here — if this directory"
    log_warn "is cleaned (e.g. on reboot), 'recall' commands will break."
    log_warn "Recommended: clone to a permanent directory instead."
    echo ""
  fi

  # Soft warning if Claude Code CLI is missing (used for session extraction)
  if ! command -v claude &>/dev/null; then
    echo ""
    log_warn "Claude Code CLI not found."
    log_warn "Session extraction uses 'claude -p' for parsing conversations."
    if [[ "$RECALL_OS" == "macos" ]]; then
      log_warn "Install it: npm install -g @anthropic-ai/claude-code"
    else
      log_warn "Install it: sudo npm install -g @anthropic-ai/claude-code"
    fi
    echo ""
  fi
}

# ── Platform detection ───────────────────────────────────────────────────────

recall_detect_platforms() {
  # Pass "--quiet" to set the *_DETECTED flags without re-announcing each
  # platform. update.sh's refresh step reuses this detector purely for the
  # flags and shouldn't reprint the "Detected:" lines the install run shows.
  local quiet="${1:-}"
  if [[ -d "$HOME/.claude" ]] || command -v claude &>/dev/null; then
    CLAUDE_CODE_DETECTED=true
    [[ "$quiet" == "--quiet" ]] || log_success "Detected: Claude Code"
  fi

  if command -v opencode &>/dev/null; then
    OPENCODE_DETECTED=true
    [[ "$quiet" == "--quiet" ]] || log_success "Detected: OpenCode"
  fi

  if command -v pi &>/dev/null; then
    PI_DETECTED=true
    [[ "$quiet" == "--quiet" ]] || log_success "Detected: Pi"
  fi

  if command -v empryo &>/dev/null || [[ -x "$HOME/.empryo/bin/empryo" && -f "$HOME/.empryo/bin/empryo" ]]; then
    EMPRYO_DETECTED=true
    [[ "$quiet" == "--quiet" ]] || log_success "Detected: Empryo"
  fi

  if command -v grok &>/dev/null; then
    GROK_DETECTED=true
    [[ "$quiet" == "--quiet" ]] || log_success "Detected: Grok"
  fi

  if command -v omp &>/dev/null; then
    OMP_DETECTED=true
    [[ "$quiet" == "--quiet" ]] || log_success "Detected: omp"
  fi

  if [[ "$CLAUDE_CODE_DETECTED" == "false" ]] \
    && [[ "$OPENCODE_DETECTED" == "false" ]] \
    && [[ "$PI_DETECTED" == "false" ]] \
    && [[ "$GROK_DETECTED" == "false" ]] \
    && [[ "$EMPRYO_DETECTED" == "false" ]] \
    && [[ "$OMP_DETECTED" == "false" ]]; then
    log_warn "No coding agents detected (Claude Code, OpenCode, Pi, Grok, Empryo, omp)"
    log_info "Recall will install core tools. Configure MCP manually later."
  fi
}

# ── Interactive platform selection ───────────────────────────────────────────
#
# Asks the user which detected agents should actually be configured. Uses
# the _choose wrapper — gum multi-select picker if available, bash Y/n loop
# otherwise. Skipped entirely when NO_CONFIRM=true or stdin is not a TTY.
recall_select_platforms() {
  if [[ "$NO_CONFIRM" == "true" ]] || [[ ! -t 0 ]]; then
    return 0
  fi

  local options=()
  [[ "$CLAUDE_CODE_DETECTED" == "true" ]] && options+=("Claude Code")
  [[ "$OPENCODE_DETECTED" == "true" ]] && options+=("OpenCode")
  [[ "$PI_DETECTED" == "true" ]] && options+=("Pi")
  [[ "$GROK_DETECTED" == "true" ]] && options+=("Grok")
  [[ "$EMPRYO_DETECTED" == "true" ]] && options+=("Empryo")
  [[ "$OMP_DETECTED" == "true" ]] && options+=("omp")

  if [[ ${#options[@]} -eq 0 ]]; then
    return 0
  fi

  local selected
  selected=$(_choose "Select which agents to configure" "${options[@]}")

  local was_cc="$CLAUDE_CODE_DETECTED"
  local was_oc="$OPENCODE_DETECTED"
  local was_pi="$PI_DETECTED"
  local was_grok="$GROK_DETECTED"
  local was_empryo="$EMPRYO_DETECTED"
  local was_omp="$OMP_DETECTED"
  CLAUDE_CODE_DETECTED=false
  OPENCODE_DETECTED=false
  PI_DETECTED=false
  GROK_DETECTED=false
  EMPRYO_DETECTED=false
  OMP_DETECTED=false
  while IFS= read -r line; do
    case "$line" in
      "Claude Code") [[ "$was_cc" == "true" ]] && CLAUDE_CODE_DETECTED=true ;;
      "OpenCode")    [[ "$was_oc" == "true" ]] && OPENCODE_DETECTED=true ;;
      "Pi")          [[ "$was_pi" == "true" ]] && PI_DETECTED=true ;;
      "Grok")        [[ "$was_grok" == "true" ]] && GROK_DETECTED=true ;;
      "Empryo")        [[ "$was_empryo" == "true" ]] && EMPRYO_DETECTED=true ;;
      "omp")         [[ "$was_omp" == "true" ]] && OMP_DETECTED=true ;;
    esac
  done <<<"$selected"

  if [[ "$CLAUDE_CODE_DETECTED" == "false" ]] \
    && [[ "$OPENCODE_DETECTED" == "false" ]] \
    && [[ "$PI_DETECTED" == "false" ]] \
    && [[ "$GROK_DETECTED" == "false" ]] \
    && [[ "$EMPRYO_DETECTED" == "false" ]] \
    && [[ "$OMP_DETECTED" == "false" ]]; then
    log_warn "All agents skipped — Recall will install core tools only."
    log_info "Re-run ./packaging/install.sh later to configure agent integrations."
  fi
}


# ── Interactive DB-path prompt ───────────────────────────────────────────────
#
# Prompts the user for a custom database location during install. Defaults to
# $RECALL_DIR/recall.db. Sets $RECALL_DB_PATH to the chosen value (exported so
# downstream install steps and auto_migrate see it), or leaves the variable
# unset to fall through to the default.
#
# Skipped when:
#   - NO_CONFIRM=true (passed via --yes / -y)
#   - stdin is not a TTY (curl|bash, CI, scripts)
#   - RECALL_DB_PATH is already set (--db-path flag handler exports it)
recall_prompt_db_path() {
  if [[ "$NO_CONFIRM" == "true" ]] || [[ ! -t 0 ]]; then
    return 0
  fi
  if [[ -n "${RECALL_DB_PATH:-}" ]]; then
    log_info "Using DB path from environment: $RECALL_DB_PATH"
    return 0
  fi

  local default_path="$RECALL_DIR/recall.db"
  local default_short="${default_path/#$HOME/\~}"
  local chosen=""

  echo ""
  log_info "Recall stores its database at the path below. Press Enter to accept,"
  log_info "or type a custom absolute path (parent directory must be writable)."
  echo ""

  if [[ -n "${HAS_GUM:-}" ]] && [[ "$HAS_GUM" == "true" ]]; then
    # gum input doesn't honor an empty default, so we pre-seed the field.
    chosen="$(gum input --value "$default_path" --prompt "Database path: " || echo "")"
  else
    printf "Database path [%s]: " "$default_short"
    read -r chosen
  fi

  # Empty answer (just hit Enter) → accept default.
  if [[ -z "$chosen" ]]; then
    chosen="$default_path"
  fi

  # Expand a leading tilde so we always store/export an absolute path.
  if [[ "$chosen" == "~"* ]]; then
    chosen="${chosen/#\~/$HOME}"
  fi

  # Validate parent directory is creatable. We don't require the file to
  # exist — fresh installs create it. But the parent path needs to be
  # writable (or creatable) so `mkdir -p` succeeds later.
  local parent
  parent="$(dirname "$chosen")"
  if ! mkdir -p "$parent" 2>/dev/null; then
    log_error "Cannot create parent directory: $parent"
    log_error "Re-run install and choose a different path."
    return 1
  fi
  if [[ ! -w "$parent" ]]; then
    log_error "Parent directory is not writable: $parent"
    return 1
  fi

  export RECALL_DB_PATH="$chosen"
  log_success "Database path set to: ${chosen/#$HOME/\~}"
}

# ── Backup ───────────────────────────────────────────────────────────────────

recall_backup_file() {
  local file="$1"
  local destination="$2"
  local filename
  filename="$(basename "$file")"
  if [[ "$file" == "$HOME/.empryo/config.json" ]]; then
    [[ ! -L "$file" && ! -L "$HOME/.empryo" ]] || return 0
    filename=empryo-config.json
  fi
  if [[ "$filename" == "RecallLifecycle.json" && -L "$file" ]]; then
    cp -pL "$file" "$destination/$filename"
    readlink "$file" >"$destination/$filename.symlink-target"
  else
    cp -p "$file" "$destination/$filename"
    rm -f "$destination/$filename.symlink-target"
  fi
}

recall_create_backup() {
  log_info "Creating backup at: $BACKUP_DIR"
  mkdir -p "$BACKUP_DIR"

  local backed_up=0
  for file in "${FILES_TO_BACKUP[@]}"; do
    if [[ -f "$file" ]]; then
      recall_backup_file "$file" "$BACKUP_DIR"
      log_success "Backed up: $(basename "$file")"
      backed_up=$((backed_up + 1))
    fi
  done

  {
    echo "Recall Backup Manifest"
    echo "===================="
    echo "Timestamp: $TIMESTAMP"
    echo "Date: $(date)"
    echo "Files backed up: $backed_up"
    echo ""
    echo "To restore: ./packaging/install.sh restore $TIMESTAMP"
  } >"$BACKUP_DIR/manifest.txt"

  # Record the git SHA at backup time (used by update.sh for rollback recipes)
  local pre_sha
  if pre_sha="$(git rev-parse HEAD 2>/dev/null)"; then
    echo "PRE_SHA: $pre_sha" >>"$BACKUP_DIR/manifest.txt"
  fi

  if [[ $backed_up -eq 0 ]]; then
    log_warn "No existing files to backup (fresh install)"
  else
    log_success "Backup complete: $backed_up file(s) saved"
  fi

  echo "$TIMESTAMP" >"$BACKUP_BASE/latest"
  recall_prune_backups || log_warn "Backup rotation failed; left older backups in place"
}

# Drop old full backups under $BACKUP_BASE. A full backup is a direct child
# directory with manifest.txt (written by recall_create_backup) and a non-empty
# recall.db or memory.db. Config-only runs (no DB to copy) never count, so they
# cannot rotate away the older DB snapshots. Keeps the newest
# $RECALL_BACKUP_KEEP full backups plus the directory named by latest.
# Loose files, non-full dirs (pre-migrate, doctor-fix, pre_restore, config-only),
# symlinks, dot-directories, and anything outside $BACKUP_BASE are left alone.
# Failures warn and never fail install/update.
recall_prune_backups() {
  local base="${BACKUP_BASE:-}"
  # Trailing slashes must not change the scan root. dirname of a
  # slash-terminated path is its parent, so never derive the root from
  # basename/dirname of BACKUP_DIR — that deletes BACKUP_DIR or its parent.
  while [[ "$base" == */ && "$base" != "/" ]]; do
    base="${base%/}"
  done
  [[ -n "$base" && "$base" != "/" && "$base" != "." && "$base" != ".." && -d "$base" && ! -L "$base" ]] || return 0
  local parent="${base%/*}"
  [[ -n "$parent" ]] || parent="/"

  local snap="${BACKUP_DIR:-}"
  while [[ "$snap" == */ && "$snap" != "/" ]]; do
    snap="${snap%/}"
  done
  local snap_parent="${snap%/*}"
  [[ -n "$snap" && -z "$snap_parent" ]] && snap_parent="/"

  local latest=""
  if [[ -f "$base/latest" && ! -L "$base/latest" ]]; then
    # One record. Do not tr -d '[:space:]': that turns "old backup" into
    # "oldbackup" and rotation deletes the real latest once it leaves the top two.
    IFS= read -r latest <"$base/latest" || true
    latest="${latest%$'\r'}"
  fi
  case "$latest" in
    ''|'.'|'..'|*'/'*) latest="" ;;
  esac

  local -a names=()
  local dir name
  # Direct children only. NUL records so a space or newline in the name stays one entry.
  while IFS= read -r -d '' dir; do
    while [[ "$dir" == */ && "$dir" != "/" ]]; do
      dir="${dir%/}"
    done
    [[ "$dir" == "$base/"* ]] || continue
    # ${var##*/}, not $(basename): $() drops a trailing newline, and basename
    # of a slash-terminated path can be the parent component.
    name="${dir##*/}"
    case "$name" in
      ''|'.'|'..'|*'/'*|.*) continue ;;
    esac
    [[ "$dir" == "$base/$name" ]] || continue
    [[ -L "$dir" ]] && continue
    [[ -f "$dir/manifest.txt" ]] || continue
    [[ -s "$dir/recall.db" || -s "$dir/memory.db" ]] || continue
    names+=("$name")
  done < <(find "$base" -mindepth 1 -maxdepth 1 -type d -print0 2>/dev/null)
  [[ ${#names[@]} -gt 0 ]] || return 0

  local tmp=""
  tmp="$(mktemp)" || {
    log_warn "Backup rotation failed; left older backups in place"
    return 0
  }
  if ! printf '%s\0' "${names[@]}" | sort -zr >"$tmp"; then
    rm -f -- "$tmp"
    log_warn "Backup rotation failed; left older backups in place"
    return 0
  fi

  local -a sorted=()
  local line
  while IFS= read -r -d '' line; do
    [[ -n "$line" ]] || continue
    sorted+=("$line")
  done <"$tmp"
  rm -f -- "$tmp"
  [[ ${#sorted[@]} -gt 0 ]] || return 0

  local -a keepers=()
  local kept=0
  for line in "${sorted[@]}"; do
    kept=$((kept + 1))
    if [[ "$kept" -le "${RECALL_BACKUP_KEEP}" ]]; then
      keepers+=("$line")
    fi
  done
  if [[ -n "$latest" ]]; then
    keepers+=("$latest")
  fi

  local target skip keep
  for line in "${sorted[@]}"; do
    skip=0
    if [[ ${#keepers[@]} -gt 0 ]]; then
      for keep in "${keepers[@]}"; do
        if [[ "$line" == "$keep" ]]; then
          skip=1
          break
        fi
      done
    fi
    [[ "$skip" -eq 1 ]] && continue
    case "$line" in
      ''|'.'|'..'|*'/'*|.*) continue ;;
    esac
    target="$base/$line"
    [[ "${target%/*}" == "$base" ]] || continue
    [[ "$target" == "$base" || "$target" == "$parent" ]] && continue
    if [[ -n "$snap" && "$target" == "$snap" ]]; then
      continue
    fi
    if [[ -n "$snap" && "$target" == "$snap_parent" ]]; then
      continue
    fi
    [[ -d "$target" && ! -L "$target" ]] || continue
    if ! rm -rf -- "$target"; then
      log_warn "Could not remove old backup: $target"
    fi
  done
  return 0
}

recall_list_backups() {
  if [[ ! -d "$BACKUP_BASE" ]]; then
    log_warn "No backups directory found"
    return
  fi

  echo ""
  echo "Available Recall backups:"
  echo "======================="

  for dir in "$BACKUP_BASE"/*/; do
    if [[ -d "$dir" ]]; then
      local name=$(basename "$dir")
      local file_count=$(ls -1A "$dir" 2>/dev/null | grep -v manifest.txt | wc -l)
      local latest_marker=""
      if [[ -f "$BACKUP_BASE/latest" ]] \
        && [[ "$(cat "$BACKUP_BASE/latest")" == "$name" ]]; then
        latest_marker=" (latest)"
      fi
      echo "  $name - $file_count file(s)$latest_marker"
    fi
  done

  echo ""
  echo "To restore: ./packaging/install.sh restore [TIMESTAMP]"
  echo "           (omit timestamp to restore latest)"
}

recall_check_empryo_restore() {
  local file="$HOME/.empryo/config.json"
  if [[ -L "$HOME/.empryo" || ( -e "$HOME/.empryo" && ! -d "$HOME/.empryo" ) || -L "$file" || ( -e "$file" && ! -f "$file" ) ]]; then
    log_error "Refusing to restore unsafe Empryo config"
    return 1
  fi
  return 0
}

recall_do_restore() {
  local target_backup="$1"

  if [[ -z "$target_backup" ]]; then
    if [[ -f "$BACKUP_BASE/latest" ]]; then
      target_backup=$(cat "$BACKUP_BASE/latest")
    else
      log_error "No backups found. Nothing to restore."
      return 1
    fi
  fi

  local restore_dir="$BACKUP_BASE/$target_backup"

  if [[ ! -d "$restore_dir" ]]; then
    log_error "Backup not found: $restore_dir"
    echo ""
    echo "Available backups:"
    recall_list_backups
    return 1
  fi

  echo ""
  _banner warn "Recall Restore"
  echo ""
  log_info "Restoring from backup: $target_backup"
  echo ""

  echo "Files to restore:"
  ls -la "$restore_dir" | grep -v manifest.txt | tail -n +2
  echo ""

  if ! _confirm "Proceed with restore?" "N"; then
    log_warn "Restore cancelled"
    return 0
  fi

  if [[ -f "$restore_dir/empryo-config.json" ]]; then
    recall_check_empryo_restore || return 1
  fi
  log_info "Backing up current state before restore..."
  local pre_restore_dir="$BACKUP_BASE/pre_restore_$TIMESTAMP"
  mkdir -p "$pre_restore_dir"
  local pre_backed=0
  for file in "${FILES_TO_BACKUP[@]}"; do
    if [[ -f "$file" ]]; then
      recall_backup_file "$file" "$pre_restore_dir"
      pre_backed=$((pre_backed + 1))
    fi
  done
  if [[ $pre_backed -gt 0 ]]; then
    log_success "Current state saved to: pre_restore_$TIMESTAMP ($pre_backed files)"
  else
    log_warn "No current files to backup"
  fi

  local restored=0
  shopt -s dotglob
  for file in "$restore_dir"/*; do
    [[ ! -f "$file" ]] && continue
    local filename=$(basename "$file")
    [[ "$filename" == "manifest.txt" ]] && continue
    [[ "$filename" == *.symlink-target ]] && continue

    local target
    case "$filename" in
      empryo-config.json)
        target="$HOME/.empryo/config.json"
        recall_check_empryo_restore || return 1
        ;;
      .claude.json)
        target="$HOME/.claude.json"
        ;;
      RecallLifecycle.json)
        target="$GROK_CONFIG_DIR/hooks/RecallLifecycle.json"
        ;;
      *)
        target="$CLAUDE_DIR/$filename"
        ;;
    esac
    mkdir -p "$(dirname "$target")"
    local symlink_target_file="$restore_dir/$filename.symlink-target"
    if [[ "$filename" == "RecallLifecycle.json" && -f "$symlink_target_file" ]]; then
      local saved_symlink_target
      saved_symlink_target="$(<"$symlink_target_file")"
      local managed_grok_canonical="$RECALL_GROK_HOOKS_DIR/RecallLifecycle.json"
      if [[ "$saved_symlink_target" == "$managed_grok_canonical" ]]; then
        mkdir -p "$(dirname "$managed_grok_canonical")"
        cp -p "$file" "$managed_grok_canonical"
      fi
      rm -f "$target"
      ln -s "$saved_symlink_target" "$target"
    else
      if [[ "$filename" == "RecallLifecycle.json" && -L "$target" ]]; then
        rm "$target"
      fi
      cp -p "$file" "$target"
    fi
    log_success "Restored: $filename → $target"
    restored=$((restored + 1))
  done
  shopt -u dotglob

  echo ""
  log_success "Restore complete: $restored file(s) restored"

  log_info "Validating restored files..."
  if [[ -f "$CLAUDE_DIR/.mcp.json" ]]; then
    if MCP_FILE="$CLAUDE_DIR/.mcp.json" JSONC_LIB="$_RECALL_JSONC_LIB" bun -e \
      'const { parseJsonc } = await import(process.env.JSONC_LIB); parseJsonc(require("fs").readFileSync(process.env.MCP_FILE, "utf8"))' 2>/dev/null; then
      log_success "Validated: .mcp.json is valid JSONC"
    else
      log_error "Restored .mcp.json is NOT valid JSON!"
      log_warn "You may need to manually fix $CLAUDE_DIR/.mcp.json"
    fi
  fi
  if [[ -f "$CLAUDE_DIR/memory.db" ]] && command -v sqlite3 &>/dev/null; then
    if sqlite3 "$CLAUDE_DIR/memory.db" "PRAGMA integrity_check;" 2>/dev/null \
      | grep -q "ok"; then
      log_success "Validated: memory.db integrity OK"
    else
      log_warn "Could not verify memory.db integrity"
    fi
  fi

  echo ""
  log_info "If you had MCP changes, restart Claude Code to apply"
  echo ""
  echo "To undo this restore: ./packaging/install.sh restore pre_restore_$TIMESTAMP"
}

# ── Install root + symlink helpers ───────────────────────────────────────────
#
# Recall stores canonical runtime files under $RECALL_DIR. Claude/OpenCode
# homes receive PER-FILE symlinks back to those files; Pi receives only its
# guide link because native package discovery reads extensions + skills from
# the Recall package itself.
#
# Functions:
#   recall_create_install_root         — mkdir the full $RECALL_DIR tree
#   recall_resolve_db_path             — resolve DB path honoring env vars
#   recall_copy_canonical SRC DEST     — install a canonical file (with mkdirs)
#   recall_link TARGET CANONICAL       — create a per-file symlink with the
#                                        collision rule (skip/replace/backup)
#   recall_unlink_if_managed TARGET    — remove a Recall-managed symlink, leave
#                                        regular files and foreign symlinks alone

# Create the canonical install root and all its expected subdirectories.
# Idempotent: re-running on an existing install is a no-op.
recall_create_install_root() {
  mkdir -p \
    "$RECALL_DIR" \
    "$RECALL_SHARED_HOOKS_LIB_DIR" \
    "$RECALL_SHARED_SKILLS_DIR" \
    "$RECALL_OPENCODE_PLUGINS_DIR" \
    "$RECALL_GROK_HOOKS_DIR" \
    "$RECALL_MEMORY_DIR" \
    "$BACKUP_BASE"
}

# Resolve the configured DB path. Precedence matches src/db/connection.ts
# and hooks/lib/db-path.ts:
#   1. RECALL_DB_PATH
#   2. MEM_DB_PATH (deprecated; still honored)
#   3. $RECALL_DIR/recall.db (default)
# Expands the current user's leading tilde without evaluating path contents.
recall_resolve_db_path() {
  local destination="${1:-}" raw resolved
  if [[ -n "${RECALL_DB_PATH:-}" ]]; then
    raw="$RECALL_DB_PATH"
  elif [[ -n "${MEM_DB_PATH:-}" ]]; then
    raw="$MEM_DB_PATH"
  else
    raw="$RECALL_DIR/recall.db"
  fi
  if [[ "$raw" == "~" ]]; then
    resolved="$HOME"
  elif [[ "$raw" == "~/"* ]]; then
    resolved="$HOME/${raw:2}"
  else
    resolved="$raw"
  fi
  if [[ -n "$destination" ]]; then
    printf -v "$destination" '%s' "$resolved"
  else
    printf '%s\n' "$resolved"
  fi
}

# Copy a file from the repo into its canonical location under $RECALL_DIR.
# Creates parent directories. Overwrites unconditionally so update.sh refresh
# always replaces stale canonicals from the previous release.
#
# Args: SRC_PATH  CANONICAL_PATH
recall_copy_canonical() {
  local src="$1"
  local dest="$2"
  if [[ ! -f "$src" ]]; then
    log_warn "recall_copy_canonical: source not found: $src"
    return 1
  fi
  mkdir -p "$(dirname "$dest")"
  cp "$src" "$dest"
}

# Move a regular file, directory, or foreign symlink at TARGET into the backup tree
# preserving its relative path under $HOME, so we never lose user edits.
# Used by the collision rule before replacing an existing target with a
# Recall-managed symlink.
#
# Args: TARGET_PATH
_recall_backup_collision() {
  local target="$1"
  local rel
  if [[ "$target" == "$HOME/"* ]]; then
    rel="${target#$HOME/}"
  else
    rel="${target#/}"
  fi
  local dest="$BACKUP_DIR/collisions/$rel"
  mkdir -p "$(dirname "$dest")"
  # `mv` preserves the original file type (regular file or symlink).
  mv "$target" "$dest"
}

# Create a per-file symlink at TARGET pointing to CANONICAL. Applies the
# collision rule:
#   - TARGET missing                              → create symlink (silent).
#   - TARGET is symlink pointing at CANONICAL     → skip (idempotent re-run).
#   - TARGET is regular file, hash matches        → unlink, create symlink.
#   - TARGET is regular file, hash differs        → backup, create symlink.
#   - TARGET is symlink pointing elsewhere        → backup, create symlink.
#
# Always emits at most one log line per call. Returns 0 unless the canonical
# is missing (operator error — abort hard).
#
# Args: TARGET_PATH  CANONICAL_PATH
recall_link() {
  local target="$1"
  local canonical="$2"

  if [[ ! -e "$canonical" ]]; then
    log_error "recall_link: canonical missing: $canonical"
    return 1
  fi

  mkdir -p "$(dirname "$target")"

  # Already correct — nothing to do.
  if [[ -L "$target" ]]; then
    local current_target
    current_target="$(readlink "$target")"
    if [[ "$current_target" == "$canonical" ]]; then
      return 0
    fi
    # Foreign symlink — back it up and replace.
    _recall_backup_collision "$target"
    ln -s "$canonical" "$target"
    log_info "Replaced foreign symlink: $target"
    return 0
  fi

  if [[ -e "$target" ]]; then
    # Regular file. Compare hashes; if identical, replace silently. If drifted,
    # back up the user's version then symlink.
    local target_hash canonical_hash
    target_hash="$(_recall_hash_file "$target")"
    canonical_hash="$(_recall_hash_file "$canonical")"
    if [[ "$target_hash" == "$canonical_hash" ]]; then
      rm -f "$target"
      ln -s "$canonical" "$target"
      return 0
    fi
    _recall_backup_collision "$target"
    ln -s "$canonical" "$target"
    log_warn "Backed up drifted file before linking: $target"
    return 0
  fi

  # Missing — fresh link.
  ln -s "$canonical" "$target"
}

# Hash a file using whichever sha256 tool is available. Returns empty string on
# failure — callers treat empty hashes as "uncomparable" and fall through to
# the backup-then-link path (safe default).
_recall_hash_file() {
  local f="$1"
  if [[ ! -f "$f" ]]; then
    echo ""
    return
  fi
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$f" 2>/dev/null | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$f" 2>/dev/null | awk '{print $1}'
  else
    echo ""
  fi
}

# Remove a symlink only if it's Recall-managed (its resolved target lives
# under $RECALL_DIR). Regular files and foreign symlinks are left alone.
# readlink -f, not a string prefix: a relative link still points into the
# install root. -ef covers a symlink install root and its real path.
#
# Args: TARGET_PATH
recall_link_is_managed() {
  local target="$1"
  [[ -L "$target" ]] || return 1
  local resolved root
  resolved="$(readlink -f "$target" 2>/dev/null || true)"
  if [[ -z "$resolved" ]]; then
    resolved="$(readlink "$target")"
    if [[ "$resolved" != /* ]]; then
      resolved="$(cd "$(dirname "$target")" && pwd)/$resolved"
    fi
  fi
  root="$(readlink -f "$RECALL_DIR" 2>/dev/null || echo "$RECALL_DIR")"
  [[ "$resolved" == "$root"/* || "$resolved" == "$root" || ( -e "$resolved" && -e "$root" && "$resolved" -ef "$root" ) ]]
}

recall_unlink_if_managed() {
  local target="$1"
  recall_link_is_managed "$target" || return 0
  rm -f "$target"
}


_recall_warn_leftover_files() {
  local dir="$1" leftover
  for leftover in "$dir"/* "$dir"/.[!.]* "$dir"/..?*; do
    [[ -e "$leftover" || -L "$leftover" ]] || continue
    [[ -L "$leftover" ]] && continue
    log_warn "Left user file in place: $leftover"
  done
}
# ── Legacy slash-command cleanup ─────────────────────────────────────────────
#
# All Recall slash commands (`/Recall:*`) migrated to Agent Skills
# (`recall-*`, agent-skills/) — see issue #228. Existing installs still carry
# the old symlinks at ~/.claude/commands/Recall/ plus their canonicals under
# $RECALL_CLAUDE_COMMANDS_DIR; remove them so retired commands don't sit next
# to the skills that replaced them. Only Recall-managed symlinks are unlinked —
# user-authored files in the directory survive, and the dir is removed only
# when that leaves it empty.
recall_remove_legacy_slash_commands() {
  local dir="$CLAUDE_DIR/commands/Recall"
  local legacy="$CLAUDE_DIR/commands/recall"

  if [[ -d "$dir" ]]; then
    local f
    for f in "$dir"/*.md; do
      [[ -e "$f" || -L "$f" ]] || continue
      recall_unlink_if_managed "$f"
    done
    rmdir "$dir" 2>/dev/null || true
    if [[ -d "$dir" ]]; then
      _recall_warn_leftover_files "$dir"
    else
      log_info "Removed legacy slash commands at $dir"
    fi
  fi

  # -ef (same device+inode), not a string compare: on case-insensitive macOS
  # filesystems "commands/recall" IS "commands/Recall", so only clean the
  # lowercase dir when it is a distinct directory. Same managed-link rule.
  if [[ -d "$legacy" ]] && ! [[ "$legacy" -ef "$dir" ]]; then
    local g
    for g in "$legacy"/*.md; do
      [[ -e "$g" || -L "$g" ]] || continue
      recall_unlink_if_managed "$g"
    done
    rmdir "$legacy" 2>/dev/null || true
    [[ -d "$legacy" ]] || log_info "Removed legacy lowercase slash commands at $legacy"
    [[ -d "$legacy" ]] && _recall_warn_leftover_files "$legacy"
  fi

  # Command canonicals under $RECALL_CLAUDE_COMMANDS_DIR are no longer shipped.
  if [[ -d "$RECALL_CLAUDE_COMMANDS_DIR" ]]; then
    rm -rf "$RECALL_CLAUDE_COMMANDS_DIR"
  fi
}

# ── Agent Skills ─────────────────────────────────────────────────────────────
#
# Recall ships Agent Skills (SKILL.md, one per skill directory) under
# $RECALL_REPO_DIR/agent-skills/<skill-name>/. These are host-agnostic — the
# same canonical files get symlinked into whichever agent skills directories
# are present: Claude Code (~/.claude/skills), Pi (~/.pi/agent/skills), and
# omp (~/.omp/agent/skills). Canonicals live once under
# $RECALL_SHARED_SKILLS_DIR/<skill-name>/, matching the shared-hooks pattern.

# Copy every file from each agent-skills/<name>/ directory into its canonical
# home under $RECALL_SHARED_SKILLS_DIR/<name>/. Idempotent — recall_copy_canonical
# overwrites unconditionally so re-runs always pick up the latest source.
#
# Converges the retired recall-* surface FIRST so a missing agent-skills/
# source cannot skip cleanup (early return below) and leave leftover
# canonicals for _recall_link_skills_to to re-publish.
_recall_copy_skill_files() {
  recall_remove_legacy_skill_names

  local skills_src="$RECALL_REPO_DIR/agent-skills"
  [[ -d "$skills_src" ]] || return 0

  recall_create_install_root

  local skill_dir skill_name f base
  for skill_dir in "$skills_src"/*/; do
    [[ -d "$skill_dir" ]] || continue
    skill_name="$(basename "$skill_dir")"
    for f in "$skill_dir"*; do
      [[ -f "$f" ]] || continue
      base="$(basename "$f")"
      recall_copy_canonical "$f" "$RECALL_SHARED_SKILLS_DIR/$skill_name/$base"
    done
  done
}

# Symlink every canonical skill file into TARGET_ROOT/<skill-name>/<file>.
# Per-file symlinks (never directory-level), matching recall_link's collision
# rule everywhere else in this file.
#
# Converges leftover recall-* canonicals before linking so an omp-only call
# cannot republish a stale name even when copy early-returned.
#
# Args: TARGET_ROOT (e.g. "$CLAUDE_DIR/skills")
_recall_link_skills_to() {
  local target_root="$1"
  recall_remove_legacy_skill_names
  [[ -d "$RECALL_SHARED_SKILLS_DIR" ]] || return 0

  local skill_dir skill_name f base
  for skill_dir in "$RECALL_SHARED_SKILLS_DIR"/*/; do
    [[ -d "$skill_dir" ]] || continue
    skill_name="$(basename "$skill_dir")"
    if [[ -L "$target_root/$skill_name" ]]; then
      log_warn "Skipped $target_root/$skill_name: it is a symlink you manage, so Recall leaves it alone"
      continue
    fi
    for f in "$skill_dir"*; do
      [[ -f "$f" ]] || continue
      base="$(basename "$f")"
      recall_link "$target_root/$skill_name/$base" "$f"
    done
  done
}

# Skill directories were renamed recall-* → do-recall-*. The pre-rename names
# are shared with uninstall.sh (which removes both eras) and with the cleanup
# below (which converges existing installs).
RECALL_LEGACY_SKILL_NAMES=(
  recall-add recall-doctor recall-dump recall-loa recall-recent
  recall-scout recall-search recall-stats recall-update
)

# Remove Recall-managed skill entries from a host skills root.
# Args: SKILLS_ROOT NAME [NAME...]
# Unlinks only symlinks whose target resolves into $RECALL_DIR. Real files,
# user-authored skills, and foreign links are never touched. A skill directory
# is removed only when that leaves it empty. Honors uninstall DRY_RUN.
# Sets _RECALL_REMOVED_SKILL_LINKS to the unlink count.
_recall_remove_managed_skill_dirs_from() {
  local skills_root="$1"
  shift
  _RECALL_REMOVED_SKILL_LINKS=0
  [[ -d "$skills_root" ]] || return 0
  [[ $# -gt 0 ]] || return 0

  local name dir f target removed=0
  for name in "$@"; do
    dir="$skills_root/$name"
    if [[ -L "$dir" ]]; then
      if recall_link_is_managed "$dir"; then
        if [[ "${DRY_RUN:-false}" == "true" ]]; then
          echo "  [dry-run] would rm -f $dir"
        else
          rm -f "$dir"
        fi
        removed=$((removed + 1))
      fi
      continue
    fi
    [[ -d "$dir" ]] || continue
    for f in "$dir"/*; do
      [[ -L "$f" ]] || continue
      if recall_link_is_managed "$f"; then
        if [[ "${DRY_RUN:-false}" == "true" ]]; then
          echo "  [dry-run] would rm -f $f"
        else
          rm -f "$f"
        fi
        removed=$((removed + 1))
      fi
    done
    if [[ "${DRY_RUN:-false}" != "true" ]]; then
      rmdir "$dir" 2>/dev/null || true
      [[ -d "$dir" ]] && _recall_warn_leftover_files "$dir"
    fi
  done
  _RECALL_REMOVED_SKILL_LINKS=$removed
}

_recall_remove_legacy_skill_dirs_from() {
  _recall_remove_managed_skill_dirs_from "$1" "${RECALL_LEGACY_SKILL_NAMES[@]}"
  if [[ ${_RECALL_REMOVED_SKILL_LINKS:-0} -gt 0 ]]; then
    log_success "Removed $_RECALL_REMOVED_SKILL_LINKS legacy recall-* skill symlink(s) from $1"
  fi
}

# The recall-* → do-recall-* rename left existing installs carrying the old
# canonicals under $RECALL_SHARED_SKILLS_DIR plus per-file symlinks in every
# host skills dir; remove them so the retired surface doesn't sit next to the
# renamed one. Same ownership rule as recall_remove_legacy_slash_commands:
# only Recall-managed symlinks are unlinked — user-authored files survive,
# and a directory is removed only when that leaves it empty. The old
# canonicals are Recall-owned copies and are removed outright.
recall_remove_legacy_skill_names() {
  local skills_root name
  for skills_root in "$CLAUDE_DIR/skills" "$OMP_CONFIG_DIR/skills" "$PI_CONFIG_DIR/skills"; do
    _recall_remove_legacy_skill_dirs_from "$skills_root"
  done

  for name in "${RECALL_LEGACY_SKILL_NAMES[@]}"; do
    if [[ -d "$RECALL_SHARED_SKILLS_DIR/$name" ]]; then
      rm -rf "$RECALL_SHARED_SKILLS_DIR/$name"
      log_info "Removed legacy skill canonicals: $RECALL_SHARED_SKILLS_DIR/$name"
    fi
  done
}

# ── Claude Code native plugin ────────────────────────────────────────────────
#
# Claude Code can install Recall as a native plugin (docs/CLAUDE_INTEGRATION.md).
# The plugin ships the same nine skills and registers recall-memory from its own
# bundle. Claude NAMESPACES plugin components: the plugin's server appears as
# `plugin:recall:recall-memory` and does not override a user-scope `recall-memory`.
# Both therefore load at once — the session pays for a duplicated skill surface and
# two servers exposing the same tools. So whenever the plugin is active the
# lifecycle scripts hand it ownership of the Claude skill surface and MCP entry.
#
# Hooks stay lifecycle-owned: plugin hooks MERGE with settings.json hooks rather
# than replacing them, so shipping them in the bundle would double every capture.
#
# `src/hosts/claude.ts` carries the same plugin id for the TypeScript side.
: "${RECALL_CLAUDE_PLUGIN_ID:=recall@recall-marketplace}"

# With bun available, returns 0 when Claude has the Recall plugin installed and
# enabled, 1 when it is absent or disabled, and 2 when its state is unreadable or
# invalid. Reads Claude's own state files instead of spawning the CLI mid-install.
recall_claude_plugin_active() {
  local installed="$CLAUDE_DIR/plugins/installed_plugins.json"
  command -v bun &>/dev/null || return 1
  INSTALLED_FILE="$installed" SETTINGS_FILE="$CLAUDE_DIR/settings.json" JSONC_LIB="$_RECALL_JSONC_LIB" \
    PLUGIN_ID="$RECALL_CLAUDE_PLUGIN_ID" bun -e '
    const { classifyClaudePluginState, readJsoncObjectState } = await import(process.env.JSONC_LIB);
    const installed = readJsoncObjectState(process.env.INSTALLED_FILE);
    const settings = installed === undefined ? undefined : readJsoncObjectState(process.env.SETTINGS_FILE);
    const state = classifyClaudePluginState(installed, settings, process.env.PLUGIN_ID);
    process.exit(state.status === "active" ? 0 : state.status === "unknown" ? 2 : 1);
  ' 2>/dev/null
}

# Remove ONLY Recall-owned skill symlinks under ~/.claude/skills — links whose
# target resolves into $RECALL_SHARED_SKILLS_DIR. Real files, user-authored
# skills, and links owned by other tools are never touched, and a skill
# directory is removed only when it is already empty. Idempotent.
_recall_unlink_claude_skill_links() {
  local skills_root="$CLAUDE_DIR/skills"
  [[ -d "$skills_root" ]] || return 0
  [[ -d "$RECALL_SHARED_SKILLS_DIR" ]] || return 0

  local skill_dir skill_name installed_dir f target removed=0
  for skill_dir in "$RECALL_SHARED_SKILLS_DIR"/*/; do
    [[ -d "$skill_dir" ]] || continue
    skill_name="$(basename "$skill_dir")"
    installed_dir="$skills_root/$skill_name"
    [[ -d "$installed_dir" ]] || continue
    for f in "$installed_dir"/*; do
      [[ -L "$f" ]] || continue
      target="$(readlink "$f")"
      case "$target" in
        "$RECALL_SHARED_SKILLS_DIR"/*) rm -f "$f" && removed=$((removed + 1)) ;;
      esac
    done
    rmdir "$installed_dir" 2>/dev/null || true
  done

  if [[ $removed -gt 0 ]]; then
    log_success "Removed $removed legacy skill symlink(s) — the Claude plugin now owns the do-recall-* surface"
  fi
}

_recall_reconcile_claude_mcp() {
  local mode="$1"
  local bun_path="$2"
  local mem_mcp_path="$3"
  local default_db="$RECALL_DIR/recall.db"
  local explicit_db=""
  if [[ -n "${RECALL_DB_PATH:-}" ]] || [[ -n "${MEM_DB_PATH:-}" ]]; then
    explicit_db="$(recall_resolve_db_path)"
  fi
  export -f recall_backup_file
  export BACKUP_DIR
  local outcome status
  if outcome="$(MODE="$mode" LEGACY_FILE="$HOME/.claude.json" SETTINGS_FILE="$CLAUDE_DIR/settings.json" \
    DEFAULT_DB="$default_db" EXPLICIT_DB="$explicit_db" BUN_PATH="$bun_path" MCP_PATH="$mem_mcp_path" \
    JSONC_LIB="$_RECALL_JSONC_LIB" bun -e '
    const { execFileSync } = require("child_process");
    const { existsSync } = require("fs");
    const {
      configuredMcpDbPath,
      readClaudeRecallOwner: ownedConfig,
      readJsoncObject,
      selectMcpDbPath,
      validateClaudeConfigShape,
      writeJsonAtomic,
      writeJsonAtomicOrRemoveEmpty,
    } = await import(process.env.JSONC_LIB);

    function backup(file) {
      if (!existsSync(file)) return;
      execFileSync("bash", ["-c", "mkdir -p \"$BACKUP_DIR\" && recall_backup_file \"$CFG_FILE\" \"$BACKUP_DIR\""], {
        env: { ...process.env, CFG_FILE: file },
      });
    }

    function configure(owner, selectedPath) {
      owner.entry.command = process.env.BUN_PATH;
      owner.entry.args = ["run", process.env.MCP_PATH];
      if (!owner.entry.env || typeof owner.entry.env !== "object" || Array.isArray(owner.entry.env)) {
        owner.entry.env = {};
      }
      owner.entry.env.RECALL_DB_PATH = selectedPath;
      delete owner.entry.env.MEM_DB_PATH;
    }

    let writeAttempted = false;
    function persist(owners, removeEmpty) {
      for (const owner of owners) {
        backup(owner.file);
        writeAttempted = true;
        if (removeEmpty) writeJsonAtomicOrRemoveEmpty(owner.file, owner.config);
        else writeJsonAtomic(owner.file, owner.config);
      }
    }

    try {
      const files = [process.env.LEGACY_FILE, process.env.SETTINGS_FILE];
      const owners = files.map(ownedConfig).filter(Boolean);
      const hadOwners = owners.length > 0;
      const previousPaths = owners.map(owner => configuredMcpDbPath(owner.entry.env) ?? process.env.DEFAULT_DB);
      const discardedCustomPaths = [...new Set(previousPaths.filter(path => path !== process.env.DEFAULT_DB))];
      const selection = selectMcpDbPath(
        previousPaths,
        process.env.DEFAULT_DB,
        process.env.EXPLICIT_DB || undefined,
      );
      if (selection.status === "conflict") process.exit(3);
      if (process.env.MODE === "plugin" && selection.path === process.env.DEFAULT_DB) {
        for (const owner of owners) {
          delete owner.config.mcpServers["recall-memory"];
          if (Object.keys(owner.config.mcpServers).length === 0) delete owner.config.mcpServers;
        }
        persist(owners, true);
        if (!hadOwners) {
          console.log("success:recall-memory MCP provided by the Claude plugin");
        } else if (discardedCustomPaths.length > 0) {
          console.log(`warn:Removed the user recall-memory registration and discarded stored custom database path ${discardedCustomPaths.join(", ")} because the explicit database override selects the plugin default ${process.env.DEFAULT_DB}`);
        } else {
          console.log("success:Removed the default user recall-memory registration; recall-memory MCP is now provided by the Claude plugin");
        }
      } else {
        const registrationsNeedUpdate = owners.some(owner => {
          const args = owner.entry.args;
          const env = owner.entry.env;
          return owner.entry.command !== process.env.BUN_PATH
            || !Array.isArray(args)
            || args.length !== 2
            || args[0] !== "run"
            || args[1] !== process.env.MCP_PATH
            || configuredMcpDbPath(env) !== selection.path
            || Object.prototype.hasOwnProperty.call(env ?? {}, "MEM_DB_PATH");
        });
        if (owners.length === 0) {
          const config = readJsoncObject(process.env.SETTINGS_FILE, true);
          validateClaudeConfigShape(config);
          config.mcpServers ||= {};
          const entry = {};
          config.mcpServers["recall-memory"] = entry;
          owners.push({ file: process.env.SETTINGS_FILE, config, entry });
        }
        for (const owner of owners) configure(owner, selection.path);
        persist(owners, false);
        if (process.env.MODE !== "plugin") {
          console.log("success:Configured recall-memory MCP registration");
        } else if (!hadOwners) {
          console.log(`warn:Added a user recall-memory registration for custom database path ${selection.path} because the Claude plugin cannot carry it`);
        } else {
          const replacedPaths = [...new Set(previousPaths.filter(path => path !== selection.path))];
          if (replacedPaths.length > 0) {
            const discarded = replacedPaths.filter(path => path !== process.env.DEFAULT_DB);
            const prior = discarded.length > 0
              ? `discarded stored custom database path ${discarded.join(", ")}`
              : `replaced the default database path ${process.env.DEFAULT_DB}`;
            console.log(`warn:Replaced the user recall-memory registration: ${prior} in favor of explicit database override ${selection.path}`);
          } else if (registrationsNeedUpdate) {
            console.log(`warn:Updated the user recall-memory registration while keeping stored custom database path ${selection.path} because the Claude plugin cannot carry it`);
          } else {
            console.log(`warn:Kept the user recall-memory registration for stored custom database path ${selection.path} because the Claude plugin cannot carry it`);
          }
        }
      }
    } catch (error) {
      console.error(error instanceof Error ? error.stack ?? error.message : String(error));
      process.exit(writeAttempted ? 4 : 2);
    }
  ')"; then
    case "$outcome" in
      warn:*) log_warn "${outcome#warn:}" ;;
      success:*) log_success "${outcome#success:}" ;;
      *) log_success "$outcome" ;;
    esac
    return 0
  else
    status=$?
  fi

  if [[ $status -eq 3 ]]; then
    log_error "Conflicting recall-memory database paths found in Claude user config (left unchanged)"
  elif [[ $status -eq 4 ]]; then
    log_error "Could not finish recall-memory Claude reconciliation; config may be partially updated"
    log_error "Restore the Claude config backups from $BACKUP_DIR, then rerun the command"
  else
    log_error "Could not reconcile recall-memory Claude config before any write (existing config is invalid or inaccessible - left unchanged)"
  fi
  return "$status"
}

# Claude Code skills — core platform, installed unconditionally regardless of
# CLAUDE_CODE_DETECTED. Skills are the single command surface (#228); the old
# /Recall:* slash commands are gone. Canonicals are always refreshed (Pi, omp,
# and doctor read them); only the ~/.claude/skills links are conditional.
#
# Rename cleanup lives in _recall_copy_skill_files, which this function and
# recall_install_omp_platform both call, so leftover recall-* canonicals are
# gone before any host is linked.
recall_install_claude_skills() {
  _recall_copy_skill_files
  if recall_claude_plugin_active; then
    _recall_unlink_claude_skill_links
    return 0
  else
    local plugin_status=$?
    if [[ $plugin_status -ne 1 ]]; then
      log_error "Could not read Claude plugin state (existing config is invalid or inaccessible - left unchanged)"
      return "$plugin_status"
    fi
  fi
  _recall_link_skills_to "$CLAUDE_DIR/skills"
}

# The lifecycle installer owns only omp skills; native capture is package-managed
# separately (see docs/OMP_INTEGRATION.md). Gate skill linking behind OMP_DETECTED
# so we never create ~/.omp on a machine that doesn't use it.
recall_install_omp_platform() {
  _recall_copy_skill_files
  _recall_link_skills_to "$OMP_CONFIG_DIR/skills"
}

recall_install_cursor_skills() {
  [[ -d "$HOME/.cursor" ]] || return 0
  _recall_copy_skill_files
  _recall_link_skills_to "$HOME/.cursor/skills"
}

# ── Post-install symlink verification ────────────────────────────────────────
#
# After install completes, walk every symlink the installer was supposed to
# create and report any that are missing or point at the wrong target. This
# catches the class of failure where individual steps silently exit early
# (e.g. interrupted between recall_copy_canonical and recall_link inside a
# loop, leaving canonicals in place but no symlinks at the platform home).
#
# Returns 0 if every expected symlink resolves correctly, 1 otherwise.
# Prints a structured failure list with a recovery hint.
#
# Coverage:
#   - Each hook symlink (Recall*.ts → ~/.agents/Recall/shared/hooks/)
#   - Each agent-skill symlink (discovered from canonical dir)
#   - The Claude Code Recall_GUIDE.md symlink
recall_verify_install() {
  local missing=()
  local wrong_target=()

  _check_symlink() {
    local target="$1"
    local expected_canonical="$2"
    if [[ ! -e "$target" ]] && [[ ! -L "$target" ]]; then
      missing+=("$target")
      return
    fi
    if [[ ! -L "$target" ]]; then
      wrong_target+=("$target (regular file, expected symlink → $expected_canonical)")
      return
    fi
    local actual
    actual="$(readlink "$target")"
    if [[ "$actual" != "$expected_canonical" ]]; then
      wrong_target+=("$target (points at $actual, expected $expected_canonical)")
    fi
  }

  # Hooks
  local hook
  for hook in RecallExtract RecallStart RecallPreCompact RecallInSession RecallBatchExtract RecallClearExtract; do
    local canonical="$RECALL_SHARED_HOOKS_DIR/$hook.ts"
    [[ ! -f "$canonical" ]] && continue
    _check_symlink "$CLAUDE_DIR/hooks/$hook.ts" "$canonical"
  done

  if [[ "$EMPRYO_DETECTED" == true && -f "$RECALL_DIR/empryo-links.json" ]]; then
    command -v recall >/dev/null || log_warn "Empryo: recall must be on the hook PATH"
  fi

  # Grok global lifecycle hook. Grok 1.0.4 headless mode ignores plugin
  # hooks, so this user-level managed symlink is the supported capture surface.
  if [[ "$GROK_DETECTED" == "true" ]] \
    && [[ -f "$RECALL_GROK_HOOKS_DIR/RecallLifecycle.json" ]]; then
    _check_symlink \
      "$GROK_CONFIG_DIR/hooks/RecallLifecycle.json" \
      "$RECALL_GROK_HOOKS_DIR/RecallLifecycle.json"
  fi

  # Recall_GUIDE.md (Claude)
  if [[ -f "$RECALL_CLAUDE_ROOT/Recall_GUIDE.md" ]]; then
    _check_symlink "$CLAUDE_DIR/Recall_GUIDE.md" "$RECALL_CLAUDE_ROOT/Recall_GUIDE.md"
  fi

  # Agent Skills — derived from the canonical dir so we adapt to whatever
  # skills ship in this release. Skipped when the native plugin owns the surface:
  # the ~/.claude/skills links are removed on purpose there, so probing them
  # would fail a correctly converged install.
  if [[ -d "$RECALL_SHARED_SKILLS_DIR" ]]; then
    local plugin_active=false plugin_status=0
    if recall_claude_plugin_active; then
      plugin_active=true
    else
      plugin_status=$?
    fi
    if [[ $plugin_status -gt 1 ]]; then
      missing+=("Claude plugin state: existing config is invalid or inaccessible")
    elif [[ "$plugin_active" != "true" ]]; then
      local skill_dir skill_name skillfile base
      for skill_dir in "$RECALL_SHARED_SKILLS_DIR"/*/; do
        [[ -d "$skill_dir" ]] || continue
        skill_name="$(basename "$skill_dir")"
        [[ -L "$CLAUDE_DIR/skills/$skill_name" ]] && continue
        for skillfile in "$skill_dir"*; do
          [[ -f "$skillfile" ]] || continue
          base="$(basename "$skillfile")"
          _check_symlink "$CLAUDE_DIR/skills/$skill_name/$base" "$skillfile"
        done
      done
    fi
  fi

  # extract_prompt.md (lives under Claude's MEMORY dir, not owned by us, but
  # the symlink points back at our canonical).
  if [[ -f "$RECALL_SHARED_DIR/extract_prompt.md" ]]; then
    _check_symlink "$CLAUDE_DIR/MEMORY/extract_prompt.md" "$RECALL_SHARED_DIR/extract_prompt.md"
  fi

  # Skill command surface floor (#235). Since #228 the agent skills are the
  # SOLE command surface, and the loop above derives its probes from whatever
  # canonicals happen to exist — so a bad npm pack, partial checkout, or an
  # interrupt before _recall_copy_skill_files yields zero/fewer probes, `missing`
  # stays empty, and verification would pass green on a blank surface. Assert a
  # floor instead: if the source tree ships skill dirs, the canonical dir must
  # hold at least as many, else the copy step didn't complete — fail red. The
  # glob matches directories only, so agent-skills/AGENTS.md never inflates the
  # source count (the copy loop excludes it identically).
  local skills_src="$RECALL_REPO_DIR/agent-skills"
  if [[ -d "$skills_src" ]]; then
    local sd src_count=0 canon_count=0
    for sd in "$skills_src"/*/; do
      [[ -d "$sd" ]] && src_count=$((src_count + 1))
    done
    if [[ -d "$RECALL_SHARED_SKILLS_DIR" ]]; then
      for sd in "$RECALL_SHARED_SKILLS_DIR"/*/; do
        [[ -d "$sd" ]] && canon_count=$((canon_count + 1))
      done
    fi
    if [[ $src_count -gt 0 ]] && [[ $canon_count -lt $src_count ]]; then
      missing+=("agent skill canonicals: found $canon_count of $src_count under $RECALL_SHARED_SKILLS_DIR (command surface incomplete)")
    fi
  fi

  if [[ ${#missing[@]} -eq 0 ]] && [[ ${#wrong_target[@]} -eq 0 ]]; then
    return 0
  fi

  log_error "Install verification failed — these symlinks are not in their expected state:"
  # Length-guard each iteration. macOS ships bash 3.2, where expanding
  # "${arr[@]}" on an empty array under `set -u` errors with "unbound
  # variable". Either branch can be empty here (only `missing` has entries
  # in the cwd-mismatch failure mode that triggered this), so guard both.
  local m
  if [[ ${#missing[@]} -gt 0 ]]; then
    for m in "${missing[@]}"; do
      log_error "  MISSING:   $m"
    done
  fi
  if [[ ${#wrong_target[@]} -gt 0 ]]; then
    for m in "${wrong_target[@]}"; do
      log_error "  MISLINKED: $m"
    done
  fi
  log_error ""
  recall_print_recovery log_error
  return 1
}

# ── Completion sentinel + canonical recovery story ───────────────────────────
#
# Recall heals a partial install on a plain re-run — every step runs
# unconditionally and the copy/link primitives are idempotent. The one gap is
# an interrupt *before* the post-install self-check runs (SIGKILL, closed
# terminal, power loss): nothing durable records that an install was in flight.
# The sentinel below closes that gap with a marker file, and the shared
# recovery printer keeps a single canonical recovery story (#27).

# Emit the canonical recovery guidance — recommended first action, then the
# alternative. The single source of truth reused by the verify-gate failure
# block, the stale-marker warning, and the install finalizer, so the wording
# never drifts (AGENTS.md DRY rule). Pass the logger to route through:
# log_error for failures, log_warn for the stale-marker advisory.
recall_print_recovery() {
  local logger="${1:-log_info}"
  "$logger" "Recovery options:"
  "$logger" "  Recommended: re-run ./packaging/install.sh — it heals canonicals AND symlinks (idempotent)."
  "$logger" "  Alternative: run 'recall doctor --fix' - repairs install and configuration drift (no reinstall)."
}

# Write the in-flight marker. Called once $RECALL_DIR exists, before the first
# artifact-mutating step. Records a timestamp + version for human context.
recall_mark_install_incomplete() {
  local ver="unknown"
  if [[ -f "$RECALL_REPO_DIR/package.json" ]]; then
    # bun-always repo: read the version with no node/bun subprocess so this
    # never silently degrades to "unknown" on a node-less host.
    local parsed
    parsed="$(grep -m1 '"version"' "$RECALL_REPO_DIR/package.json" \
      | sed -E 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/')" || true
    [[ -n "$parsed" ]] && ver="$parsed"
  fi
  mkdir -p "$RECALL_DIR"
  printf 'interrupted_at=%s version=%s\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$ver" > "$RECALL_INSTALL_MARKER"
}

# Remove the in-flight marker. Called only after the self-check passes.
recall_clear_install_marker() {
  rm -f "$RECALL_INSTALL_MARKER"
}

# Warn (only) when a prior install left the marker behind (only install.sh
# writes it). Warn-only by design — re-running converges; we never auto-repair
# or auto-rerun on startup (Ed, OQ#2). Safe to call before $RECALL_DIR exists
# (reads a maybe-absent path). Called by both install.sh and update.sh.
recall_warn_if_install_incomplete() {
  [[ -f "$RECALL_INSTALL_MARKER" ]] || return 0
  log_warn "A previous install did not finish (marker: $RECALL_INSTALL_MARKER)."
  log_warn "Re-running converges — it is idempotent."
  recall_print_recovery log_warn
}

# Finalize the post-install self-check. On success: clear the marker and return
# 0. On failure: leave the marker in place, print the canonical recovery, and
# return 1 so the caller fails loudly (matching update.sh:step_verify — #27).
recall_finalize_install() {
  local check_ok="$1"
  if [[ "$check_ok" == "true" ]]; then
    recall_clear_install_marker
    return 0
  fi
  log_error "Self-check failed — the install did not fully verify; left marked incomplete."
  recall_print_recovery log_error
  return 1
}

# ── Auto-migration ───────────────────────────────────────────────────────────
#
# recall_auto_migrate moves a legacy database (typically ~/.claude/memory.db)
# to the new canonical location ($RECALL_DIR/recall.db) and renames sidecar
# files. Designed to be safe to run on every install/update invocation:
#   - If the canonical DB already exists, do nothing.
#   - If no legacy DB is found, do nothing (fresh install).
#   - Otherwise: snapshot the source first, then atomic-move main + sidecars,
#     and migrate user-authored MEMORY files (identity.md, DISTILLED.md).
#
# Config rewrites (adding RECALL_DB_PATH to MCP/hook configs) are handled by
# the regular install-flow functions (recall_configure_mcp,
# recall_configure_opencode_mcp, recall_configure_pi_mcp) — auto_migrate's
# job is just data movement.
recall_auto_migrate() {
  local target
  target="$(recall_resolve_db_path)"

  # Already at canonical location → nothing to migrate.
  if [[ -f "$target" ]]; then
    return 0
  fi

  # Locate a legacy DB. Order matters: an explicit env var override takes
  # precedence over the historical default at $CLAUDE_DIR/memory.db.
  local source=""
  if [[ -n "${MEM_DB_PATH:-}" ]] && [[ -f "$MEM_DB_PATH" ]] && [[ "$MEM_DB_PATH" != "$target" ]]; then
    source="$MEM_DB_PATH"
  elif [[ -f "$CLAUDE_DIR/memory.db" ]]; then
    source="$CLAUDE_DIR/memory.db"
  fi

  [[ -n "$source" ]] || return 0

  EMPRYO_LIB="${_RECALL_JSONC_LIB%/*}/empryo-mcp.ts" bun -e '
    const { empryoMigrationBlock } = await import(process.env.EMPRYO_LIB);
    const reason = empryoMigrationBlock(process.env.HOME);
    if (reason) { console.error(reason); process.exit(1); }' || return 1

  # Refuse to migrate if a process has the DB open. SQLite WAL mode lets
  # readers and writers coexist, but moving a file out from under an active
  # connection corrupts the WAL pointer. lsof's absence is treated as
  # "probably safe" — best-effort check.
  if command -v lsof >/dev/null 2>&1; then
    if lsof -- "$source" >/dev/null 2>&1; then
      log_error "Refusing to migrate: a process has $source open."
      log_error "Stop recall-mcp (\`pkill -f recall-mcp\`) and any active \`recall\` CLI, then retry."
      return 1
    fi
  fi

  if [[ "${1:-}" == "--dry-run" ]]; then
    echo "  [dry-run] would migrate $source → $target"
    return 0
  fi
  log_info "Auto-migrating legacy database: $source → $target"

  # Pre-migration snapshot. Source DB + sidecars + relevant configs go into
  # $BACKUP_DIR/pre-migrate/ before any state change.
  local snap_dir="$BACKUP_DIR/pre-migrate"
  mkdir -p "$snap_dir"
  cp "$source" "$snap_dir/$(basename "$source")" 2>/dev/null || true
  for ext in -wal -shm; do
    if [[ -f "${source}${ext}" ]]; then
      cp "${source}${ext}" "$snap_dir/$(basename "$source")${ext}"
    fi
  done
  for cfg in "$HOME/.claude.json" "$CLAUDE_DIR/settings.json" \
             "$OPENCODE_CONFIG_DIR/opencode.json" "$PI_CONFIG_DIR/mcp.json"; do
    if [[ -f "$cfg" ]]; then
      local rel="${cfg#$HOME/}"
      mkdir -p "$snap_dir/$(dirname "$rel")"
      cp "$cfg" "$snap_dir/$rel"
    fi
  done

  # Move the DB + sidecars atomically. Sidecars are renamed to match the new
  # base name ($target without the .db extension) so SQLite finds them.
  mkdir -p "$(dirname "$target")"
  mv "$source" "$target"
  local target_base="${target%.db}"
  local source_base="${source%.db}"
  for ext in -wal -shm; do
    if [[ -f "${source_base}.db${ext}" ]]; then
      mv "${source_base}.db${ext}" "${target_base}.db${ext}"
    fi
  done
  log_success "Database migrated: $target"

  # Migrate user-authored MEMORY artifacts (identity.md, DISTILLED.md only).
  # extract_prompt.md is handled by the symlink+collision flow during the
  # regular hook-install step. sessions/ subdirs are left in place.
  for fname in identity.md DISTILLED.md; do
    local src_file="$CLAUDE_DIR/MEMORY/$fname"
    local dest_file="$RECALL_MEMORY_DIR/$fname"
    if [[ -f "$src_file" ]] && [[ ! -L "$src_file" ]] && [[ ! -f "$dest_file" ]]; then
      mkdir -p "$RECALL_MEMORY_DIR"
      mv "$src_file" "$dest_file"
      log_info "Migrated MEMORY file: $fname"
    fi
  done

  log_success "Migration snapshot: $snap_dir"
}

# ── MCP registration ─────────────────────────────────────────────────────────

_recall_mcp_paths() {
  mem_mcp_path="$(which recall-mcp 2>/dev/null || echo "$HOME/.bun/bin/recall-mcp")"
  bun_path="$(which bun 2>/dev/null || echo "$HOME/.bun/bin/bun")"
}

recall_install_empryo_platform() {
  local mode="${1:-install}" mem_mcp_path bun_path db
  if [[ "$mode" != install && ! -f "$RECALL_DIR/empryo-links.json" ]]; then return 0; fi
  _recall_mcp_paths
  recall_resolve_db_path db
  [[ "$db" == /* ]] || db="$PWD/$db"
  EMPRYO_LIB="${_RECALL_JSONC_LIB%/*}/empryo-mcp.ts" MODE="$mode" ROOT="$RECALL_DIR" DB="$db" SERVER="$mem_mcp_path" BUN_EXE="$bun_path" "$bun_path" -e '
    const e = process.env;
    const { reconcileEmpryo, inheritedStop } = await import(e.EMPRYO_LIB);
    try {
      const status = reconcileEmpryo(e.HOME, e.ROOT, e.MODE, { bun:e.BUN_EXE, server:e.SERVER, db:e.DB });
      console.log("Empryo MCP: " + status);
      if (e.MODE !== "remove") {
        let registered = false;
        try { registered = inheritedStop(e.HOME); }
        catch { console.warn("Empryo: could not read Claude settings"); }
        if (!registered) console.warn("Empryo: check Claude Stop registration with /hooks");
      }
    } catch {
      console.error("Empryo setup failed. Check config.json, registration conflicts and file permissions.");
      process.exit(1);
    }'
}

recall_uninstall_empryo_platform() {
  recall_install_empryo_platform remove
}

recall_configure_mcp() {
  local mem_mcp_path bun_path
  _recall_mcp_paths
  mkdir -p "$CLAUDE_DIR"

  if recall_claude_plugin_active; then
    local reconcile_status
    if _recall_reconcile_claude_mcp plugin "$bun_path" "$mem_mcp_path"; then
      return 0
    else
      reconcile_status=$?
      return "$reconcile_status"
    fi
  else
    local plugin_status=$?
    if [[ $plugin_status -gt 1 ]]; then
      log_error "Could not read Claude plugin state (existing config is invalid or inaccessible - left unchanged)"
      return "$plugin_status"
    fi
  fi

  if command -v claude &>/dev/null; then
    if claude mcp list 2>/dev/null | grep -q "recall-memory"; then
      log_success "MCP already configured for recall-memory"
    else
      log_info "Registering recall-memory MCP server..."
      if claude mcp add --transport stdio --scope user recall-memory -- \
        "$bun_path" "run" "$mem_mcp_path" 2>/dev/null; then
        log_success "Registered recall-memory MCP server via Claude Code CLI"
      else
        log_warn "claude mcp add failed — reconciling user config directly"
      fi
    fi
  else
    log_warn "Claude Code CLI not found — reconciling user config directly"
  fi

  _recall_reconcile_claude_mcp user "$bun_path" "$mem_mcp_path"
}

# ── Hooks ────────────────────────────────────────────────────────────────────
#
# Hook registration is split into two concerns:
#   _recall_copy_hook_files — refreshes canonical TypeScript hooks and
#                             extract_prompt.md, then links Claude targets
#   recall_register_hook    — idempotent single-hook writer for settings.json
#   recall_register_all_hooks — convenience entry point for current Claude hooks
#
# The PREVIOUS install.sh had a blanket early-return after finding one hook,
# which silently skipped the other three on re-install. `recall_register_hook`
# fixes that class of bug permanently: each call is self-contained.

_recall_copy_hook_files() {
  local hooks_dir="$CLAUDE_DIR/hooks"
  local src_dir="$RECALL_REPO_DIR/hooks"

  # RecallExtract is required; log and bail early if missing.
  if [[ ! -f "$src_dir/RecallExtract.ts" ]]; then
    log_warn "RecallExtract.ts not found in $src_dir — skipping hook setup"
    return 1
  fi

  # Hooks now live canonically under $RECALL_SHARED_HOOKS_DIR. The platform
  # home (~/.claude/hooks/) gets per-file symlinks back to those canonicals.
  recall_create_install_root
  mkdir -p "$hooks_dir"

  local hook
  for hook in RecallExtract RecallBatchExtract RecallStart RecallPreCompact RecallInSession RecallClearExtract; do
    if [[ -f "$src_dir/$hook.ts" ]]; then
      recall_copy_canonical "$src_dir/$hook.ts" "$RECALL_SHARED_HOOKS_DIR/$hook.ts"
      recall_link "$hooks_dir/$hook.ts" "$RECALL_SHARED_HOOKS_DIR/$hook.ts"
      log_success "Installed hook: $hook.ts"
    fi
  done

  if [[ -d "$src_dir/lib" ]]; then
    mkdir -p "$hooks_dir/lib"
    local libfile relative canonical installed count=0
    while IFS= read -r libfile; do
      relative="${libfile#"$src_dir/lib/"}"
      canonical="$RECALL_SHARED_HOOKS_LIB_DIR/$relative"
      installed="$hooks_dir/lib/$relative"
      mkdir -p "$(dirname "$canonical")" "$(dirname "$installed")"
      recall_copy_canonical "$libfile" "$canonical"
      recall_link "$installed" "$canonical"
      count=$((count + 1))
    done < <(find "$src_dir/lib" -type f -name '*.ts' -print | sort)
    log_success "Installed hooks/lib/ ($count files)"
  fi

  local memory_dir="$CLAUDE_DIR/MEMORY"
  mkdir -p "$memory_dir"
  if [[ -f "$src_dir/extract_prompt.md" ]]; then
    recall_copy_canonical "$src_dir/extract_prompt.md" "$RECALL_SHARED_DIR/extract_prompt.md"
    recall_link "$memory_dir/extract_prompt.md" "$RECALL_SHARED_DIR/extract_prompt.md"
    log_success "Installed extraction prompt template"
  fi
}

# Grok 1.0.4 headless mode discovers user-level hook files but does not
# compose hooks from installed plugins. Install one Recall-owned global hook
# file so headless and interactive sessions share the supported hook surface.
# The companion adapter collects `grok export` text and calls `recall capture`.
recall_install_grok_platform() {
  local source="$RECALL_REPO_DIR/hooks/grok/RecallLifecycle.json"
  local script_source="$RECALL_REPO_DIR/hooks/grok/capture.ts"
  local canonical="$RECALL_GROK_HOOKS_DIR/RecallLifecycle.json"
  local script_canonical="$RECALL_GROK_HOOKS_DIR/capture.ts"
  local target="$GROK_CONFIG_DIR/hooks/RecallLifecycle.json"

  if [[ ! -f "$source" || ! -f "$script_source" ]]; then
    log_warn "Grok lifecycle hook not found at $source"
    return 1
  fi
  mkdir -p "$RECALL_GROK_HOOKS_DIR" "$GROK_CONFIG_DIR/hooks"
  recall_copy_canonical "$script_source" "$script_canonical"
  recall_copy_canonical "$source" "$canonical"
  recall_link "$target" "$canonical"
  log_success "Installed Grok lifecycle capture hook"
}

recall_uninstall_grok_platform() {
  local target="$GROK_CONFIG_DIR/hooks/RecallLifecycle.json"
  recall_unlink_if_managed "$target"
}

# recall_register_hook <event> <hook_name> <command> [timeout_ms] [matcher]
#
# Registers ONE hook in settings.json if an entry for this hook name is not
# already present. `hook_name` is the substring used to detect an existing
# registration (e.g. "RecallExtract"). `event` is the settings.json key
# (Stop, SessionStart, PreCompact, UserPromptSubmit). `matcher` defaults to
# "" (matches all) — pass "clear" / "startup" / "resume" / "compact" to
# restrict a SessionStart hook to a specific source.
recall_register_hook() {
  local event="$1"
  local hook_name="$2"
  local command="$3"
  local timeout="${4:-}"
  local matcher="${5:-}"
  local settings_file="$CLAUDE_DIR/settings.json"

  if SETTINGS_FILE="$settings_file" \
    EVENT="$event" \
    HOOK_NAME="$hook_name" \
    COMMAND="$command" \
    TIMEOUT="$timeout" \
    MATCHER="$matcher" \
    JSONC_LIB="$_RECALL_JSONC_LIB" \
    bun -e '
      const settingsFile = process.env.SETTINGS_FILE;
      const event = process.env.EVENT;
      const hookName = process.env.HOOK_NAME;
      const command = process.env.COMMAND;
      const timeout = process.env.TIMEOUT;
      const matcher = process.env.MATCHER || "";

      const { readJsoncObject, validateClaudeConfigShape, writeJsonAtomic } = await import(process.env.JSONC_LIB);
      const config = readJsoncObject(settingsFile, true);
      validateClaudeConfigShape(config);
      config.hooks ||= {};
      config.hooks[event] ||= [];

      const exists = config.hooks[event].some(e =>
        e.hooks && e.hooks.some(h => h.command && h.command.includes(hookName))
      );
      if (exists) process.exit(0);

      const hookObj = { type: "command", command };
      if (timeout) hookObj.timeout = Number(timeout);
      config.hooks[event].push({ matcher, hooks: [hookObj] });

      writeJsonAtomic(settingsFile, config);
    '; then
    log_success "Registered $hook_name hook ($event) in settings.json"
  else
    log_error "Failed to register $hook_name in $settings_file (existing config is invalid - left unchanged)"
    return 1
  fi
}

# recall_register_all_hooks
#
# Wires up all four runtime hooks that Recall ships. Always safe to re-run:
# hooks already present are skipped.
recall_register_all_hooks() {
  local hooks_dir="$CLAUDE_DIR/hooks"
  local bun_path
  bun_path="$(which bun 2>/dev/null || echo "$HOME/.bun/bin/bun")"

  recall_retire_hooks || return

  if [[ -f "$hooks_dir/RecallExtract.ts" ]]; then
    recall_register_hook "Stop" "RecallExtract" \
      "$bun_path run $hooks_dir/RecallExtract.ts" || return
  fi

  if [[ -f "$hooks_dir/RecallStart.ts" ]]; then
    recall_register_hook "SessionStart" "RecallStart" \
      "$bun_path run $hooks_dir/RecallStart.ts" || return
  fi

  if [[ -f "$hooks_dir/RecallPreCompact.ts" ]]; then
    recall_register_hook "PreCompact" "RecallPreCompact" \
      "$bun_path run $hooks_dir/RecallPreCompact.ts" 10000 || return
  fi

  # Mid-session learning loop (#51). Registered unconditionally on BOTH events;
  # the runtime master flag RECALL_INSESSION_ENABLED gates BEHAVIOR (OFF by
  # default), not registration — the disabled hook exits ~free on every fire.
  if [[ -f "$hooks_dir/RecallInSession.ts" ]]; then
    recall_register_hook "PostToolUse" "RecallInSession" \
      "$bun_path run $hooks_dir/RecallInSession.ts" 10000 || return
    recall_register_hook "UserPromptSubmit" "RecallInSession" \
      "$bun_path run $hooks_dir/RecallInSession.ts" 10000 || return
  fi

  if [[ -f "$hooks_dir/RecallClearExtract.ts" ]]; then
    recall_register_hook "SessionStart" "RecallClearExtract" \
      "$bun_path run $hooks_dir/RecallClearExtract.ts" "" "clear" || return
  fi
}

RECALL_RETIRED_HOOKS=(RecallTelosSync)

# Unregister hooks Recall no longer ships. Only the exact registration Recall
# wrote is removed; the script files stay because a user command may still run them.
recall_retire_hooks() {
  local settings_file="$CLAUDE_DIR/settings.json"
  [[ -f "$settings_file" ]] || return 0
  if SETTINGS_FILE="$settings_file" HOOKS_DIR="$CLAUDE_DIR/hooks" CANON_DIR="$RECALL_SHARED_HOOKS_DIR" RETIRED="${RECALL_RETIRED_HOOKS[*]}" JSONC_LIB="$_RECALL_JSONC_LIB" bun -e '
    const { readJsoncObject, validateClaudeConfigShape, writeJsonAtomic } = await import(process.env.JSONC_LIB);
    const { dirname, resolve } = await import("node:path");
    const { lstatSync, readlinkSync } = await import("node:fs");
    const file = process.env.SETTINGS_FILE;
    const cfg = readJsoncObject(file, true);
    validateClaudeConfigShape(cfg);
    const tidy = p => p.replace(/\/(\.\/)+/g, "/").replace(/\/{2,}/g, "/");
    const owned = n => {
      const path = process.env.HOOKS_DIR + "/" + n + ".ts";
      try {
        const st = lstatSync(path);
        return st.isSymbolicLink() && resolve(dirname(path), readlinkSync(path)) === resolve(process.env.CANON_DIR, n + ".ts");
      } catch { return true; }
    };
    const paths = new Set(process.env.RETIRED.split(" ").filter(Boolean).filter(owned).map(n => tidy(process.env.HOOKS_DIR + "/" + n + ".ts")));
    const retired = h => {
      if (!h || typeof h.command !== "string") return false;
      const parts = h.command.trim().split(/\s+/);
      return parts.length === 3 && parts[1] === "run" && /(^|\/)bun$/.test(parts[0]) && paths.has(tidy(parts[2]));
    };
    let changed = false;
    for (const event of Object.keys(cfg.hooks || {})) {
      const kept = [];
      for (const entry of cfg.hooks[event]) {
        const inner = (entry && entry.hooks) || [];
        const left = inner.filter(h => !retired(h));
        if (left.length === inner.length) { kept.push(entry); continue; }
        changed = true;
        if (left.length > 0) kept.push({ ...entry, hooks: left });
      }
      if (kept.length > 0) cfg.hooks[event] = kept; else delete cfg.hooks[event];
    }
    if (changed) writeJsonAtomic(file, cfg);
  '; then
    return 0
  fi
  log_error "Failed to remove retired hooks from $settings_file (existing config is invalid - left unchanged)"
  return 1
}

# Back-compat wrapper: preserves the `configure_hooks` entry point that older
# test harnesses awk-extract out of install.sh. New code should call
# _recall_copy_hook_files + recall_register_all_hooks directly.
configure_hooks() {
  _recall_copy_hook_files || return
  recall_register_all_hooks
}

# Rewrite legacy hook names (SessionExtract, SessionRecall, etc.) to their
# new Recall* equivalents inside ~/.claude/settings.json. Used by update.sh
# to migrate existing installs from the Phase 1 naming to Phase 2 naming.
# Idempotent: re-running on already-migrated configs is a no-op. Also strips
# stale file paths under ~/.claude/hooks/<old-name>.ts so the next install
# round can register the new symlinks cleanly.
recall_rename_hooks_in_settings() {
  local settings_file="$CLAUDE_DIR/settings.json"
  [[ ! -f "$settings_file" ]] && return 0

  if SETTINGS_FILE="$settings_file" JSONC_LIB="$_RECALL_JSONC_LIB" bun -e '
    const { readJsoncObject, validateClaudeConfigShape, writeJsonAtomic } = await import(process.env.JSONC_LIB);
    const file = process.env.SETTINGS_FILE;
    const cfg = readJsoncObject(file, true);
    validateClaudeConfigShape(cfg);
    if (!cfg.hooks) process.exit(0);

    // Map of old hook name → new hook name. Order matters in the substitution
    // loop: longest patterns first so we never rename a substring that
    // becomes the prefix of another rename.
    const renames = [
      ["SessionPreCompact", "RecallPreCompact"],
      ["SessionExtract",    "RecallExtract"],
      ["SessionRecall",     "RecallStart"],
      ["BatchExtract",      "RecallBatchExtract"],
      ["TelosSync",         "RecallTelosSync"],
      ["ClearExtract",      "RecallClearExtract"],
    ];

    let changed = false;
    for (const event of Object.keys(cfg.hooks)) {
      const list = cfg.hooks[event];
      for (const entry of list) {
        const inner = (entry && entry.hooks) || [];
        for (const h of inner) {
          if (!h || typeof h.command !== "string") continue;
          let cmd = h.command;
          for (const [oldName, newName] of renames) {
            // Match only the filename, not a substring inside another name.
            // \b before, then OldName, then .ts or end.
            const re = new RegExp("(?<=[/\\b])" + oldName + "(?=\\.ts|$|\\s|\\b)", "g");
            if (re.test(cmd)) {
              cmd = cmd.replace(re, newName);
              changed = true;
            }
          }
          // Guard against double-prefix runaway from a partially-migrated
          // settings file (e.g. someone hand-edited "RecallSessionExtract").
          cmd = cmd.replace(/RecallRecall/g, "Recall");
          h.command = cmd;
        }
      }
    }

    if (changed) {
      writeJsonAtomic(file, cfg);
      console.log("Migrated hook names in " + file);
    }
  '; then
    return 0
  fi
  log_error "Failed to migrate hooks in $settings_file (existing config is invalid - left unchanged)"
  return 1
}

# ── CLAUDE.md ────────────────────────────────────────────────────────────────

# recall_memory_section_mutate FILE PLATFORM ACTION [REPLACEMENT]
#
# Single ownership classifier and mutator for Claude/Pi `## MEMORY` sections.
# Current Recall sections carry RECALL_MANAGED_MEMORY; pre-marker sections are
# owned only when the complete normalized body exactly matches that platform's
# legacy generator. Returns 0 when an owned section was handled, 3 when absent,
# and 4 when the section is customized/externally owned.
recall_memory_section_mutate() {
  local file="$1"
  local platform="$2"
  local action="$3"
  local replacement="${4:-}"

  [[ -f "$file" ]] || return 3

  MEMORY_FILE="$file" \
    MEMORY_PLATFORM="$platform" \
    MEMORY_ACTION="$action" \
    MEMORY_REPLACEMENT="$replacement" \
    MEMORY_DRY_RUN="${DRY_RUN:-false}" \
    CLAUDE_ROOT="$CLAUDE_DIR" \
    bun -e '
      const fs = require("fs");
      const file = process.env.MEMORY_FILE;
      const platform = process.env.MEMORY_PLATFORM;
      const action = process.env.MEMORY_ACTION;
      const replacement = process.env.MEMORY_REPLACEMENT || "";
      const src = fs.readFileSync(file, "utf8");
      const eol = src.includes("\r\n") ? "\r\n" : "\n";
      const lines = src.replace(/\r\n/g, "\n").split("\n");

      const startIdx = lines.findIndex((line) => /^## MEMORY\b/.test(line));
      if (startIdx === -1) process.exit(3);

      let endIdx = lines.length;
      for (let i = startIdx + 1; i < lines.length; i++) {
        if (/^#{1,2} \S/.test(lines[i])) {
          endIdx = i;
          break;
        }
      }

      const normalizedSection = lines
        .slice(startIdx, endIdx)
        .join("\n")
        .trim();
      const claudeRoot = process.env.CLAUDE_ROOT;
      const legacyClaudeSection = [
        "## MEMORY",
        "",
        "You have persistent memory via Recall. **Read the full guide:** " + claudeRoot + "/Recall_GUIDE.md",
        "",
        "A SessionStart hook automatically loads recent memory context. Review it before your first response.",
        "",
        "Core rules:",
        "1. **Memory-first** → Review SessionStart hook output, then search Recall before falling back to git log",
        "2. Before asking user to repeat anything → search first with `memory_search` or `memory_hybrid_search`",
        "3. Before spawning agents (Task tool) → call `context_for_agent`",
        "4. When decisions are made → record with `memory_add`",
        "5. End of session when user says `/dump` or `/Recall:dump` → call `memory_dump({ title: \"Descriptive Title\" })`",
        "",
        "Context resolution order:",
        "1. SessionStart hook output (already loaded)",
        "2. `memory_hybrid_search` (keyword + semantic search)",
        "3. `memory_recall` (recent LoA, decisions, breadcrumbs)",
        "4. Native Claude memory / conversation context",
        "5. `git log` / `git show` (last resort)",
        "",
        "Tool syntax:",
        "- `memory_search({ query: \"search terms\" })`",
        "- `memory_hybrid_search({ query: \"natural language question\" })`",
        "- `memory_add({ type: \"decision\", content: \"what\", detail: \"why\" })`",
        "- `memory_dump({ title: \"Session title\", skip_fabric: true })`",
        "- `context_for_agent({ task_description: \"what the agent will do\" })`",
      ].join("\n");
      const legacyPiSection = [
        "## MEMORY",
        "",
        "You have persistent memory via Recall. **Read the full guide:** ~/.pi/agent/Recall_GUIDE.md",
        "",
        "Core rules:",
        "1. Before asking user to repeat anything → search first with `recall-memory_memory_search`",
        "2. When decisions are made → record with `recall-memory_memory_add`",
        "3. End of session when user says `/dump` → call `recall-memory_memory_dump({ title: \"Descriptive Title\" })`",
        "4. Dumped sessions are immediately searchable from new sessions via `recall-memory_memory_search`",
        "",
        "Tool syntax:",
        "- `recall-memory_memory_search({ query: \"search terms\" })`",
        "- `recall-memory_memory_add({ type: \"decision\", content: \"what\", detail: \"why\" })`",
        "- `recall-memory_memory_dump({ title: \"Session title\", skip_fabric: true })`",
        "- `recall-memory_context_for_agent({ task_description: \"what the agent will do\" })`",
      ].join("\n");
      const legacySection =
        platform === "claude" ? legacyClaudeSection :
        platform === "pi" ? legacyPiSection :
        null;
      if (!legacySection || !["migrate", "remove"].includes(action)) process.exit(2);

      const owned =
        normalizedSection.includes("<!-- RECALL_MANAGED_MEMORY -->") ||
        normalizedSection === legacySection;
      if (!owned) process.exit(4);
      if (process.env.MEMORY_DRY_RUN === "true") process.exit(0);

      let nextLines;
      if (action === "remove") {
        let trimStart = startIdx;
        if (trimStart > 0 && lines[trimStart - 1].trim() === "") trimStart--;
        nextLines = [...lines.slice(0, trimStart), ...lines.slice(endIdx)];
      } else {
        const replacementLines = replacement.replace(/\r\n/g, "\n").trim().split("\n");
        const separator = endIdx < lines.length ? [""] : [];
        nextLines = [
          ...lines.slice(0, startIdx),
          ...replacementLines,
          ...separator,
          ...lines.slice(endIdx),
        ];
      }

      let next = nextLines.join(eol);
      if (src.endsWith(eol) && !next.endsWith(eol)) next += eol;
      if (next !== src) fs.writeFileSync(file, next);
    '
}

# Append one generated MEMORY section with a blank separator, preserving an
# unterminated final line instead of joining the heading onto user content.
recall_append_memory_section() {
  local file="$1"
  local section="$2"

  MEMORY_FILE="$file" MEMORY_SECTION="$section" bun -e '
    const fs = require("fs");
    const file = process.env.MEMORY_FILE;
    const section = process.env.MEMORY_SECTION || "";
    const src = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    const eol = src.includes("\r\n") ? "\r\n" : "\n";
    const renderedSection = section
      .replace(/\r\n/g, "\n")
      .trim()
      .split("\n")
      .join(eol);

    let next = src;
    if (next.length > 0) {
      if (!next.endsWith("\n")) next += eol;
      if (!next.endsWith(eol + eol)) next += eol;
    }
    next += renderedSection + eol;
    fs.writeFileSync(file, next);
  '
}

recall_configure_claude_md() {
  local claude_md="$CLAUDE_DIR/CLAUDE.md"
  local memory_section="## MEMORY
<!-- RECALL_MANAGED_MEMORY -->

Read and follow the canonical Recall guide at \`$CLAUDE_DIR/Recall_GUIDE.md\`. Use the live \`recall-memory\` MCP schemas as the source of truth for tool call shapes."

  if [[ -f "$CLAUDE_DIR/rules/memory.md" ]] \
    && grep -Eq 'Recall_GUIDE\.md|recall-memory' "$CLAUDE_DIR/rules/memory.md"; then
    log_success "CLAUDE.md MEMORY contract provided by $CLAUDE_DIR/rules/memory.md"
    return
  fi

  if [[ -f "$claude_md" ]] && grep -q "^## MEMORY" "$claude_md"; then
    if recall_memory_section_mutate "$claude_md" claude migrate "$memory_section"; then
      log_success "Migrated/refreshed Recall-generated CLAUDE.md MEMORY section"
    else
      local status=$?
      if [[ "$status" -eq 4 ]]; then
        log_success "Preserved externally owned CLAUDE.md MEMORY section"
      else
        return "$status"
      fi
    fi
    return
  fi

  if [[ -f "$claude_md" ]]; then
    recall_append_memory_section "$claude_md" "$memory_section"
    log_success "Added MEMORY section to existing CLAUDE.md"
  else
    recall_append_memory_section "$claude_md" "$memory_section"
    log_success "Created CLAUDE.md with MEMORY section"
  fi
}

# ── Shared MCP config writer ─────────────────────────────────────────────────
#
# _recall_jsonc_merge_mcp_entry FILE PARENT_KEY VALUE_JSON [PRESERVE_KEYS] [DROP_KEYS]
#
# Single hardened JSONC merge used by every platform's MCP registration
# (OpenCode's opencode.json under "mcp", Pi's mcp.json under "mcpServers").
# Reads FILE (tolerating // and /* */ comments), validates it, deep-merges the
# recall-memory entry described by VALUE_JSON under PARENT_KEY, and rewrites the
# file. Returns non-zero WITHOUT writing when the existing file cannot be safely
# modified, so the caller can report failure and leave the file untouched.
#
#   FILE        absolute path to the config file
#   PARENT_KEY  container key for MCP servers ("mcp" or "mcpServers")
#   VALUE_JSON  JSON object of the owned fields for the recall-memory entry;
#               its `environment` or `env` (if any) is deep-merged over the existing one
#   PRESERVE_KEYS  optional comma-separated entry keys whose existing explicit
#                  values win over VALUE_JSON defaults
#   DROP_KEYS      optional comma-separated entry keys removed from the merged
#                  entry (keys the host's own config format does not define)
#
# Hardening invariants (architect/RedTeam V-1, V-3, V-4):
#   V-1  Unparseable input → exit non-zero BEFORE any write (file untouched).
#   V-3  Deep-merge: we own only the keys in VALUE_JSON (and the env vars it
#        names); every other key on the entry and every other env var survive.
#   V-4  PARENT_KEY present but not a plain object → refuse, file unchanged.
_recall_jsonc_merge_mcp_entry() {
  bun run "$RECALL_REPO_DIR/lib/jsonc-mcp.ts" merge "$1" "$2" "$3" "${4:-}" "${5:-}"
  return $?

}

# _recall_jsonc_remove_mcp_entry FILE PARENT_KEY
#
# Remove only Recall's MCP entry while preserving JSONC comments, trailing
# commas, sibling entries, and the rest of the user's formatting. Invalid
# input is a hard failure before any write so uninstall cannot claim success
# after damaging or ignoring a user config.
_recall_jsonc_remove_mcp_entry() {
  bun run "$RECALL_REPO_DIR/lib/jsonc-mcp.ts" remove "$1" "$2"
}

# ── OpenCode ─────────────────────────────────────────────────────────────────

recall_configure_opencode_mcp() {
  local config="$OPENCODE_CONFIG_DIR/opencode.json"
  local mem_mcp_path bun_path
  mem_mcp_path="$(which recall-mcp 2>/dev/null || echo "$HOME/.bun/bin/recall-mcp")"
  bun_path="$(which bun 2>/dev/null || echo "$HOME/.bun/bin/bun")"

  local db_path_abs
  db_path_abs="$(recall_resolve_db_path)"

  mkdir -p "$OPENCODE_CONFIG_DIR"

  # Build the owned entry shape via JSON.stringify (never shell-interpolated
  # into JS source). Always overwrite the env block so existing installs pick
  # up RECALL_DB_PATH even when the registration is already present.
  local entry_json
  entry_json="$(INSTALL_MCP_PATH="$mem_mcp_path" BUN_PATH="$bun_path" DB_PATH_ABS="$db_path_abs" \
    bun -e 'process.stdout.write(JSON.stringify({
      type: "local",
      command: [process.env.BUN_PATH, "run", process.env.INSTALL_MCP_PATH],
      enabled: true,
      environment: { RECALL_DB_PATH: process.env.DB_PATH_ABS }
    }))')"

  if _recall_jsonc_merge_mcp_entry "$config" "mcp" "$entry_json"; then
    log_success "Registered recall-memory MCP server in opencode.json"
  else
    log_error "Failed to register recall-memory MCP server in opencode.json (existing config is invalid or unsupported — left unchanged)"
    return 1
  fi
}

recall_install_opencode_plugins() {
  local plugin_dir="$OPENCODE_CONFIG_DIR/plugins"
  local src_dir="$RECALL_REPO_DIR/hosts/opencode"

  recall_create_install_root
  mkdir -p "$plugin_dir"

  local plugin
  for plugin in "${RECALL_OPENCODE_PLUGINS[@]}"; do
    if [[ -f "$src_dir/$plugin" ]]; then
      recall_copy_canonical "$src_dir/$plugin" "$RECALL_OPENCODE_PLUGINS_DIR/$plugin"
      recall_link "$plugin_dir/$plugin" "$RECALL_OPENCODE_PLUGINS_DIR/$plugin"
      log_success "Installed $plugin plugin"
    fi
  done

  # Shared helpers the plugins import at runtime. They MUST land in a
  # subdirectory: OpenCode globs plugins/*.ts and calls every export of each
  # match as a plugin factory, so a helper module sitting beside the plugins
  # would make OpenCode log a plugin-load error on every launch.
  mkdir -p "$plugin_dir/lib"
  local helper
  for helper in "${RECALL_OPENCODE_PLUGIN_HELPERS[@]}"; do
    if [[ -f "$src_dir/lib/$helper" ]]; then
      recall_copy_canonical "$src_dir/lib/$helper" "$RECALL_OPENCODE_PLUGINS_DIR/lib/$helper"
      recall_link "$plugin_dir/lib/$helper" "$RECALL_OPENCODE_PLUGINS_DIR/lib/$helper"
      log_success "Installed OpenCode plugin helper: $helper"
    fi
  done
}

recall_install_opencode_agent() {
  local agent_dir="$OPENCODE_CONFIG_DIR/agents"
  local src_dir="$RECALL_REPO_DIR/hosts/opencode"

  mkdir -p "$agent_dir"

  if [[ -f "$src_dir/recall-memory.md" ]]; then
    cp "$src_dir/recall-memory.md" "$agent_dir/"
    log_success "Installed recall-memory agent definition"
  fi
}

recall_install_opencode_guide() {
  if [[ -f "$RECALL_REPO_DIR/docs/hosts/FOR_OPENCODE.md" ]]; then
    recall_create_install_root
    mkdir -p "$OPENCODE_CONFIG_DIR"
    recall_copy_canonical "$RECALL_REPO_DIR/docs/hosts/FOR_OPENCODE.md" "$RECALL_OPENCODE_ROOT/Recall_GUIDE.md"
    recall_link "$OPENCODE_CONFIG_DIR/Recall_GUIDE.md" "$RECALL_OPENCODE_ROOT/Recall_GUIDE.md"
    log_success "Installed Recall guide for OpenCode"
  fi
}

# Canonical OpenCode platform install entry point — composes the four idempotent
# OpenCode surfaces (MCP config, plugins, agent definition, guide) in the order
# install.sh has always used. install.sh and update.sh both call this; whatever
# install.sh wires for first-install runs through the same path on every update.
#
# Scope (honest): this helper eliminates drift WITHIN the OpenCode platform —
# adding a fifth OpenCode surface here applies to both scripts automatically.
# It does NOT prevent drift for top-level update.sh steps added OUTSIDE the
# platform block, nor for a third platform added to install.sh without being
# wired into update.sh's step_refresh_runtime. A declarative surface manifest
# (see plan "Deferred" section) would close that broader gap class.
recall_install_opencode_platform() {
  recall_configure_opencode_mcp
  recall_install_opencode_plugins
  recall_install_opencode_agent
  recall_install_opencode_guide
}

# ── Pi ───────────────────────────────────────────────────────────────────────

recall_install_pi_adapter() {
  log_info "Ensuring pi-mcp-adapter is installed..."
  if PI_CODING_AGENT_DIR="$PI_CONFIG_DIR" pi install npm:pi-mcp-adapter --no-approve 2>/dev/null; then
    log_success "pi-mcp-adapter ready"
    return 0
  fi

  # Preserve an existing working adapter when a reinstall cannot reach npm.
  # A fresh install without the adapter is incomplete and must fail loudly.
  if PI_CODING_AGENT_DIR="$PI_CONFIG_DIR" PI_OFFLINE=1 pi list --no-approve 2>/dev/null \
    | grep -Fq 'npm:pi-mcp-adapter'; then
    log_warn "Could not refresh pi-mcp-adapter; preserving the installed copy"
    return 0
  fi

  log_error "Could not install pi-mcp-adapter; Pi has no native MCP client"
  log_error "Retry when npm is reachable: PI_CODING_AGENT_DIR=\"$PI_CONFIG_DIR\" pi install npm:pi-mcp-adapter"
  return 1
}

# Remove Recall resources installed by the pre-package integration only after
# Pi has accepted the native Recall package. Keeping both would make Pi discover
# each extension and skill twice. Recall-managed symlinks can be discarded;
# drifted files and foreign links are moved into the install backup first.
recall_remove_legacy_pi_resources() {
  local ext_dir="$PI_CONFIG_DIR/extensions"
  local ext target
  for ext in RecallExtract.ts RecallPreCompact.ts; do
    target="$ext_dir/$ext"
    if [[ -L "$target" ]] && [[ "$(readlink "$target")" == "$RECALL_DIR"/* ]]; then
      rm -f "$target"
      log_info "Removed legacy Pi extension symlink: $target"
    elif [[ -e "$target" || -L "$target" ]]; then
      _recall_backup_collision "$target"
      log_warn "Backed up legacy Pi extension before enabling the package: $target"
    fi
  done
  rmdir "$ext_dir" 2>/dev/null || true

  local skills_src="$RECALL_REPO_DIR/agent-skills"
  local skill_src skill_name skill_dir child
  if [[ -d "$skills_src" ]]; then
    for skill_src in "$skills_src"/*/; do
      [[ -d "$skill_src" ]] || continue
      skill_name="$(basename "$skill_src")"
      skill_dir="$PI_CONFIG_DIR/skills/$skill_name"
      [[ -d "$skill_dir" || -L "$skill_dir" ]] || continue

      if [[ -L "$skill_dir" ]]; then
        if [[ "$(readlink "$skill_dir")" == "$RECALL_DIR"/* ]]; then
          rm -f "$skill_dir"
          log_info "Removed legacy Pi skill symlink: $skill_dir"
        else
          _recall_backup_collision "$skill_dir"
          log_warn "Backed up legacy Pi skill link before enabling the package: $skill_dir"
        fi
        continue
      fi

      for child in "$skill_dir"/*; do
        [[ -e "$child" || -L "$child" ]] || continue
        if [[ -L "$child" ]] && [[ "$(readlink "$child")" == "$RECALL_DIR"/* ]]; then
          rm -f "$child"
        fi
      done
      if rmdir "$skill_dir" 2>/dev/null; then
        log_info "Removed legacy Pi skill links: $skill_name"
      else
        _recall_backup_collision "$skill_dir"
        log_warn "Backed up customized legacy Pi skill before enabling the package: $skill_dir"
      fi
    done
  fi
  rmdir "$PI_CONFIG_DIR/skills" 2>/dev/null || true
}

# Pi keeps one settings.json "packages" entry per path, and GAP installs each
# Recall commit from its own ~/.gap/store/recall/<commit> folder, so every
# update would add another entry that loads the same skills and extension.
# Print the absolute path of every Recall package except the one being
# installed. A store folder that GAP already pruned has no package.json left to
# read, so a path shaped like a GAP store folder counts as Recall's too.
recall_other_pi_recall_packages() {
  local settings="$PI_CONFIG_DIR/settings.json"
  [[ -f "$settings" ]] || return 0
  SETTINGS_FILE="$settings" CURRENT_DIR="$RECALL_REPO_DIR" \
    bun -e '
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
const file = process.env.SETTINGS_FILE;
let doc;
try { doc = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")); } catch { process.exit(2); }
if (!doc || !Array.isArray(doc.packages)) process.exit(0);
const current = resolve(process.env.CURRENT_DIR);
const name = JSON.parse(readFileSync(join(process.env.CURRENT_DIR, "package.json"), "utf8").replace(/^\uFEFF/, "")).name;
const found = new Map();
const bom = (text) => text.replace(/^\uFEFF/, "");
for (const entry of doc.packages) {
  const raw = typeof entry === "string" ? entry : entry && typeof entry.source === "string" ? entry.source : "";
  const source = raw.trim();
  if (!source) continue;
  let path;
  if (source.startsWith("file://")) { try { path = fileURLToPath(source); } catch { continue; } }
  else if (/^[a-z][a-z0-9+.-]*:/i.test(source)) continue;
  else path = source.startsWith("~/") ? join(homedir(), source.slice(2)) : isAbsolute(source) ? source : resolve(dirname(file), source);
  if (resolve(path) === current) continue;
  let owned = false;
  try {
    const manifest = JSON.parse(bom(readFileSync(join(path, "package.json"), "utf8")));
    owned = manifest.name === name && manifest.pi !== undefined && existsSync(join(path, "lib", "install-lib.sh"));
  } catch {}
  if (!owned && !existsSync(path) && /\/\.gap\/store\/recall\/[0-9a-f]{7,40}$/.test(resolve(path))) owned = true;
  if (!owned) continue;
  const { source: _source, autoload, ...filters } = typeof entry === "string" ? {} : entry;
  const filtered = Object.keys(filters).length > 0 || autoload === false;
  const key = resolve(path);
  found.set(key, (found.get(key) ?? false) || filtered);
}
for (const [path, filtered] of found) console.log(JSON.stringify({ path, filters: filtered ? { filtered: true } : {} }));
'
}

# True when Pi's settings.json holds an entry that resolves to exactly this
# package folder. `pi list` output is only a substring match, so a package
# registered inside this folder would pass it.
recall_pi_package_registered() {
  local settings="$PI_CONFIG_DIR/settings.json"
  [[ -f "$settings" ]] || return 1
  SETTINGS_FILE="$settings" CURRENT_DIR="$RECALL_REPO_DIR" \
    bun -e '
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
const file = process.env.SETTINGS_FILE;
let doc;
try { doc = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")); } catch { process.exit(1); }
const current = resolve(process.env.CURRENT_DIR);
const hit = (doc?.packages ?? []).some((entry) => {
  const source = (typeof entry === "string" ? entry : entry?.source ?? "").trim();
  if (!source) return false;
  let path;
  if (source.startsWith("file://")) { try { path = fileURLToPath(source); } catch { return false; } }
  else if (/^[a-z][a-z0-9+.-]*:/i.test(source)) return false;
  else path = source.startsWith("~/") ? join(homedir(), source.slice(2)) : isAbsolute(source) ? source : resolve(dirname(file), source);
  return resolve(path) === current;
});
process.exit(hit ? 0 : 1);
'
}

# Pi packages can own extensions and skills, but not MCP servers. Register the
# root Recall package for those two native resources; the adapter and mcp.json
# remain deliberately separate steps in recall_install_pi_platform.
recall_install_pi_package() {
  log_info "Installing Recall's native Pi extension + skill package..."
  local superseded
  if ! superseded="$(recall_other_pi_recall_packages)"; then
    log_warn "Could not read Pi's settings.json; left any older Recall packages in place"
    superseded=""
  fi
  if ! PI_CODING_AGENT_DIR="$PI_CONFIG_DIR" pi install "$RECALL_REPO_DIR" --no-approve 2>/dev/null; then
    log_error "Pi rejected the Recall package at $RECALL_REPO_DIR"
    return 1
  fi

  local package_list
  if ! package_list="$(PI_CODING_AGENT_DIR="$PI_CONFIG_DIR" PI_OFFLINE=1 pi list --no-approve 2>/dev/null)" \
    || ! grep -Fq "$RECALL_REPO_DIR" <<<"$package_list"; then
    log_error "Pi did not retain Recall's package registration at $RECALL_REPO_DIR"
    return 1
  fi

  if ! recall_pi_package_registered; then
    log_error "Pi did not persist Recall's package registration at $RECALL_REPO_DIR; left every older Recall package in place"
    return 1
  fi

  local line stale filters remaining
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    stale="$(bun -e 'process.stdout.write(JSON.parse(process.argv[1]).path)' "$line")"
    filters="$(bun -e 'process.stdout.write(Object.keys(JSON.parse(process.argv[1]).filters).length ? "yes" : "")' "$line")"
    if [[ -n "$filters" ]]; then
      log_warn "Left the older Recall Pi package in place because it carries your resource filters: $stale (run pi remove on it once you have moved the filters to the new entry)"
    elif PI_CODING_AGENT_DIR="$PI_CONFIG_DIR" pi remove "$stale" --no-approve >/dev/null 2>&1 \
      && remaining="$(recall_other_pi_recall_packages)" \
      && recall_pi_package_registered \
      && ! grep -Fq "\"path\":$(bun -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$stale")" <<<"$remaining"; then
      log_info "Removed superseded Recall Pi package: $stale"
    else
      log_warn "Could not remove superseded Recall Pi package: $stale"
    fi
  done <<<"$superseded"

  recall_remove_legacy_pi_resources
  log_success "Recall Pi package ready (extensions + skills)"
}

recall_configure_pi_mcp() {
  local config="$PI_CONFIG_DIR/mcp.json"
  local db_path_abs
  db_path_abs="$(recall_resolve_db_path)"
  local mem_mcp_path
  mem_mcp_path="$(which recall-mcp 2>/dev/null || echo "$HOME/.bun/bin/recall-mcp")"

  mkdir -p "$PI_CONFIG_DIR"

  # Build the owned entry shape via JSON.stringify (never shell-interpolated
  # into JS source). Always rewrite the env block so existing installs pick up
  # RECALL_DB_PATH even when the registration is already present.
  #
  # Pi's mcp.json is native MCP config: command, args, env, url and exposure.
  # pi-mcp-adapter maps exposure: "direct" to direct tools (recall-memory_<tool>)
  # and warns at every start about adapter-format keys (lifecycle, directTools,
  # environment) in this file, so none are written and earlier installs' copies
  # are dropped. An explicit exposure wins. A saved directTools value with no
  # exposure is translated first so the opt-out still applies.
  local entry_json
  if ! entry_json="$(MEM_MCP_PATH="$mem_mcp_path" DB_PATH_ABS="$db_path_abs" MCP_FILE="$config" JSONC_LIB="$_RECALL_JSONC_LIB" \
    bun -e '
import { existsSync, readFileSync } from "node:fs";
const { parseJsonc } = await import(process.env.JSONC_LIB);
function exposureFor(directTools) {
  if (directTools === false) return "codemode";
  if (directTools === "search") return "deferred";
  if (Array.isArray(directTools)) return "codemode";
  return "direct";
}
let previous = {};
if (process.env.MCP_FILE && existsSync(process.env.MCP_FILE)) {
  const text = readFileSync(process.env.MCP_FILE, "utf8");
  if (text.trim()) {
    const parsed = parseJsonc(text);
    const servers = parsed && typeof parsed === "object" ? parsed.mcpServers : undefined;
    const entry = servers && typeof servers === "object" && !Array.isArray(servers) ? servers["recall-memory"] : undefined;
    if (entry && typeof entry === "object" && !Array.isArray(entry)) previous = entry;
  }
}
const hasExposure = Object.prototype.hasOwnProperty.call(previous, "exposure");
const entry = {
  command: process.env.MEM_MCP_PATH,
  args: [],
  exposure: hasExposure ? previous.exposure : exposureFor(previous.directTools),
  env: { RECALL_DB_PATH: process.env.DB_PATH_ABS },
};
if (!hasExposure && !Object.prototype.hasOwnProperty.call(previous, "toolExposure") && Array.isArray(previous.directTools)) {
  entry.toolExposure = Object.fromEntries(previous.directTools.filter((name) => typeof name === "string").map((name) => [name, "direct"]));
}
process.stdout.write(JSON.stringify(entry));
')"; then
    log_error "Failed to read Pi mcp.json before registering recall-memory (left unchanged)"
    return 1
  fi

  if _recall_jsonc_merge_mcp_entry "$config" "mcpServers" "$entry_json" "exposure,toolExposure" "lifecycle,directTools,environment"; then
    log_success "Registered recall-memory in Pi mcp.json"
  else
    log_error "Failed to register recall-memory in Pi mcp.json (existing config is invalid or unsupported — left unchanged)"
    return 1
  fi
}

recall_install_pi_guide() {
  recall_create_install_root
  mkdir -p "$PI_CONFIG_DIR"

  if [[ -f "$RECALL_REPO_DIR/docs/hosts/FOR_PI.md" ]]; then
    recall_copy_canonical "$RECALL_REPO_DIR/docs/hosts/FOR_PI.md" "$RECALL_PI_ROOT/Recall_GUIDE.md"
    recall_link "$PI_CONFIG_DIR/Recall_GUIDE.md" "$RECALL_PI_ROOT/Recall_GUIDE.md"
    log_success "Installed Recall guide for Pi"
  fi

  local agents_md="$PI_CONFIG_DIR/AGENTS.md"
  local pi_guide_display="${PI_CONFIG_DIR/#$HOME/\~}/Recall_GUIDE.md"
  local memory_section="## MEMORY
<!-- RECALL_MANAGED_MEMORY -->

Read and follow the canonical Recall guide at \`$pi_guide_display\`. Use the live \`recall-memory\` MCP schemas as the source of truth for tool call shapes."

  if [[ -f "$agents_md" ]] && grep -q "^## MEMORY" "$agents_md"; then
    if recall_memory_section_mutate "$agents_md" pi migrate "$memory_section"; then
      log_success "Migrated/refreshed Recall-generated Pi AGENTS.md MEMORY section"
    else
      local status=$?
      if [[ "$status" -eq 4 ]]; then
        log_success "Preserved externally owned Pi AGENTS.md MEMORY section"
      else
        return "$status"
      fi
    fi
    return
  fi

  recall_append_memory_section "$agents_md" "$memory_section"
  log_success "Added MEMORY section to AGENTS.md"
}

# Canonical Pi platform install entry point. There is intentionally no single
# bundle spanning these surfaces: Pi's package owns extensions + skills, the
# third-party adapter owns MCP client behavior, Recall owns mcp.json, and the
# guide remains a separately linked context file.
recall_install_pi_platform() {
  recall_install_pi_adapter
  recall_install_pi_package
  recall_configure_pi_mcp
  recall_install_pi_guide
}

# ── Runtime file refresh (shared between install.sh and update.sh) ───────────
#
# Copies hooks/, hooks/lib/, agent-skills/, FOR_CLAUDE.md →
# Recall_GUIDE.md, and extract_prompt.md, then refreshes managed host links. Called by
# install.sh Step 7+8b and update.sh Step 7 to keep runtime artifacts in sync
# with the source tree.

recall_copy_runtime_files() {
  recall_create_install_root
  _recall_copy_hook_files

  # FOR_CLAUDE.md → Recall_GUIDE.md (canonical lives under $RECALL_CLAUDE_ROOT,
  # symlink at $CLAUDE_DIR/Recall_GUIDE.md).
  if [[ -f "$RECALL_REPO_DIR/docs/hosts/FOR_CLAUDE.md" ]]; then
    recall_copy_canonical "$RECALL_REPO_DIR/docs/hosts/FOR_CLAUDE.md" "$RECALL_CLAUDE_ROOT/Recall_GUIDE.md"
    recall_link "$CLAUDE_DIR/Recall_GUIDE.md" "$RECALL_CLAUDE_ROOT/Recall_GUIDE.md"
    log_success "Installed Recall guide at $CLAUDE_DIR/Recall_GUIDE.md"
  fi

  # Slash commands migrated to Agent Skills (#228) — clean up what older
  # releases installed so retired /Recall:* commands don't linger.
  recall_remove_legacy_slash_commands

  # Agent Skills: canonicals under $RECALL_SHARED_SKILLS_DIR/<name>/, per-file
  # symlinks at $CLAUDE_DIR/skills/<name>/.
  if [[ -d "$RECALL_REPO_DIR/agent-skills" ]]; then
    recall_install_claude_skills
    log_success "Installed Recall: agent skills to $CLAUDE_DIR/skills"
  fi

  # Symlink any user-authored MEMORY files that auto_migrate already moved.
  # Idempotent: if a symlink already exists pointing at the canonical, recall_link
  # is a no-op. If no canonical exists yet (user hasn't run /onboard), skip.
  local fname
  for fname in identity.md DISTILLED.md; do
    if [[ -f "$RECALL_MEMORY_DIR/$fname" ]]; then
      mkdir -p "$CLAUDE_DIR/MEMORY"
      recall_link "$CLAUDE_DIR/MEMORY/$fname" "$RECALL_MEMORY_DIR/$fname"
    fi
  done
}

# ── Global link verification ─────────────────────────────────────────────────
#
# Confirm that `bun link` (or `npm link`) actually created the bin-level
# symlinks we need: ~/.bun/bin/recall and ~/.bun/bin/recall-mcp, each pointing at
# a target file that exists and is readable.
#
# 0.7.22 hardening: `bun link` without args REGISTERS the package globally and
# SHOULD create bin symlinks for package.json's `bin` entries, but if that
# symlink step silently no-ops (e.g., a race with an in-use file, an edge
# case in bun's linking semantics, or the bin dir being non-writable at the
# moment of the call), install/update would report "[OK] Re-linked" while
# the bin dir stayed stale. This function catches that failure mode.
#
# Returns 0 if both symlinks exist and resolve to readable targets; non-zero
# otherwise. Prints a diagnostic block on failure.
recall_verify_global_link() {
  local bun_bin_dir="${HOME}/.bun/bin"
  local mem_link="$bun_bin_dir/recall"
  local mcp_link="$bun_bin_dir/recall-mcp"
  local failed=0

  _recall_check_one_link() {
    local link="$1"
    local name="$2"
    if [[ ! -L "$link" ]]; then
      log_error "Missing symlink: $link (expected: $name)"
      failed=1
      return 1
    fi
    local target
    target="$(readlink -f "$link" 2>/dev/null || readlink "$link" 2>/dev/null)"
    if [[ -z "$target" ]] || [[ ! -r "$target" ]]; then
      log_error "Dangling symlink: $link → ${target:-<unresolved>}"
      failed=1
      return 1
    fi
    return 0
  }

  _recall_check_one_link "$mem_link" "recall" || true
  _recall_check_one_link "$mcp_link" "recall-mcp" || true

  if [[ $failed -ne 0 ]]; then
    echo ""
    log_error "Global link verification failed."
    log_error "Expected both of these symlinks to resolve to built dist/ files:"
    log_error "  $mem_link"
    log_error "  $mcp_link"
    log_error ""
    log_error "Current ~/.bun/bin listing for recall*:"
    ls -la "$bun_bin_dir"/recall* 2>&1 | sed 's/^/  /' || true
    return 1
  fi
  return 0
}

# Remove legacy `mem` / `mem-mcp` bin symlinks left behind by older package
# metadata after the new `recall` / `recall-mcp` links have been verified. This
# only removes symlinks that resolve to this checkout's dist files or to Bun's
# global `node_modules/recall/dist/*`; regular files and foreign symlinks are
# left untouched.
recall_cleanup_legacy_bins() {
  local bun_bin_dir="${HOME}/.bun/bin"
  local repo_real
  repo_real="$(cd "$RECALL_REPO_DIR" 2>/dev/null && pwd -P || echo "$RECALL_REPO_DIR")"
  local link target

  for link in "$bun_bin_dir/mem" "$bun_bin_dir/mem-mcp"; do
    [[ -L "$link" ]] || continue
    target="$(readlink -f "$link" 2>/dev/null || readlink "$link" 2>/dev/null || true)"
    case "$target" in
      "$RECALL_REPO_DIR"/dist/*|"$repo_real"/dist/*|*/node_modules/recall/dist/*)
        rm -f "$link"
        log_success "Removed legacy bin symlink: $link"
        ;;
      *)
        log_warn "Leaving non-Recall legacy bin symlink untouched: $link"
        ;;
    esac
  done
}


# Re-link the global `recall` and `recall-mcp` binaries with verification.
#
# Flow: bun link → verify → (on failure) npm link → verify → (on failure)
# exit 1 with diagnostic. Used by both install.sh Step 4 and update.sh
# step_link_global for consistent behavior.
recall_link_global() {
  recall_isolate_global_links
  log_info "Linking globally (bun link)..."
  if bun link 2>&1 | grep -v '^$' | sed 's/^/  /'; then
    if recall_verify_global_link; then
      recall_cleanup_legacy_bins
      log_success "Linked: recall and recall-mcp verified"
      return 0
    fi
    log_warn "bun link reported success but bin symlinks are missing/stale."
  else
    log_warn "bun link exited non-zero."
  fi

  log_warn "Falling back to npm link..."
  local npm_link_ok=false
  if [[ "$RECALL_OS" == "linux" ]] && ! _recall_sandbox_home; then
    sudo npm link && npm_link_ok=true
  else
    npm link && npm_link_ok=true
  fi

  if [[ "$npm_link_ok" == "true" ]] && recall_verify_global_link; then
    recall_cleanup_legacy_bins
    log_success "Linked via npm: recall and recall-mcp verified"
    return 0
  fi

  log_error "Failed to establish working global link (bun + npm both declined)."
  [[ "$RECALL_OS" != "linux" ]] && log_info "On macOS, try: sudo npm link"
  log_error "Recovery: exit Claude Code / OpenCode / Pi, then run:"
  log_error "  cd $RECALL_REPO_DIR && bun install && bun run build && bun link"
  log_error "  ls -la ~/.bun/bin/recall ~/.bun/bin/recall-mcp"
  return 1
}

# ─── Embedding model provisioning (#240) ─────────────────────────────────────
# Recall's semantic tier needs a local Ollama embedding model. Before this,
# nothing in the install/update lifecycle provisioned it: the default model was
# swapped (nomic-embed-text/768 → qwen3-embedding:0.6b/1024, #107/#160) and every
# existing install silently lost semantic search — hybrid search degraded to
# keyword-only with no FAIL anywhere. See #240.
#
# 🔒 Respects the Ed-locked OPTIONAL invariant (src/lib/embedding-marker.ts):
# embeddings stay optional. No Ollama → informational, never an error, never a
# non-zero exit. This function reports and repairs; it never gates the install.
#
# DRY: the model name is READ FROM src/lib/embeddings.ts, never hardcoded here.
# Hardcoding it in bash is precisely how the last swap drifted out of sync — a
# duplicated constant is what created #240 in the first place.

# Echo the embedding model the current build expects. Empty on any failure.
recall_expected_embedding_model() {
  bun -e 'import("./src/lib/embeddings.ts").then(m => console.log(m.EMBEDDING_MODEL)).catch(() => process.exit(1))' \
    2>/dev/null | tr -d '[:space:]'
}

# Ensure the expected embedding model is present. Best-effort, never fatal.
recall_provision_embedding_model() {
  local model
  model="$(cd "$RECALL_REPO_DIR" && recall_expected_embedding_model)" || model=""

  if [[ -z "$model" ]]; then
    log_warn "Could not determine the expected embedding model — skipping semantic-tier check"
    return 0
  fi

  if ! command -v ollama >/dev/null 2>&1; then
    log_info "Ollama not installed — semantic search stays disabled (optional; keyword search is unaffected)"
    log_info "  To enable later: install Ollama, then 'ollama pull $model' and 'recall embed backfill'"
    return 0
  fi

  if ! curl -sf -m 3 http://localhost:11434/api/tags >/dev/null 2>&1; then
    log_warn "Ollama installed but not running — semantic search is degraded to keyword-only"
    log_warn "  Start it: 'brew services start ollama' (macOS) or 'ollama serve'"
    log_warn "  Then:     'ollama pull $model' && 'recall embed backfill' && 'recall embed reindex'"
    return 0
  fi

  if ollama list 2>/dev/null | awk 'NR>1 {print $1}' | grep -qxF "$model"; then
    log_success "Embedding model present: $model"
    return 0
  fi

  log_info "Embedding model '$model' missing — pulling it (required for semantic search)..."
  if ollama pull "$model" >/dev/null 2>&1; then
    log_success "Pulled embedding model: $model"
    log_info "  Existing records still need embeddings: 'recall embed backfill' && 'recall embed reindex'"
  else
    log_warn "Failed to pull '$model' — semantic search stays degraded to keyword-only"
    log_warn "  Retry manually: ollama pull $model"
  fi
  return 0
}

# Use /bin/sh explicitly so a user SHELL override cannot change wrapper startup.
# Replace active entries in place to retain preceding CRON_TZ settings.
# Scheduling policy: docs/installation.md#quarterly-aging-cron.
RECALL_AGE_CRON_MARKER='# recall-memory: quarterly age'
RECALL_AGE_CRON_SCHEDULE='0 3 1 1,4,7,10 *'

_recall_abs_path() {
  local p="$1"
  if [[ "$p" == /* ]]; then
    printf '%s' "$p"
    return
  fi
  if [[ -e "$p" ]]; then
    printf '%s/%s' "$(cd "$(dirname "$p")" && pwd)" "$(basename "$p")"
    return
  fi
  printf '%s' "$p"
}

# POSIX single quotes. Reject a newline before any command substitution can
# strip it. A NUL cannot survive in a bash string.
_recall_sh_quote() {
  local value="$1" out="'" rest="$1" chunk
  [[ "$value" == *$'\n'* ]] && return 1
  while [[ "$rest" == *"'"* ]]; do
    chunk="${rest%%\'*}"
    out+="${chunk}'\\''"
    rest="${rest#*\'}"
  done
  printf '%s' "${out}${rest}'"
}

_recall_age_dir_rejected() {
  local dir="$1"
  [[ "$dir" == *"%"* || "$dir" == *"'"* || "$dir" =~ [[:cntrl:]] ]]
}

_recall_age_parse_db_line() {
  local rest="${1#export RECALL_DB_PATH=}" value=""
  [[ "${rest:0:1}" == "'" ]] || return 1
  rest="${rest:1}"
  while [[ -n "$rest" ]]; do
    if [[ "$rest" == "'\\''"* ]]; then
      value+="'"
      rest="${rest:4}"
      continue
    fi
    if [[ "${rest:0:1}" == "'" ]]; then
      [[ ${#rest} -eq 1 ]] || return 1
      printf '%s' "$value"
      return 0
    fi
    value+="${rest:0:1}"
    rest="${rest:1}"
  done
  return 1
}

_recall_age_script_db() {
  local file="$1" line="" found="" parsed=""
  [[ -f "$file" ]] || return 1
  while IFS= read -r line || [[ -n "$line" ]]; do
    if [[ "$line" == "export RECALL_DB_PATH="* ]]; then
      [[ -n "$found" ]] && return 2
      found="$line"
    fi
  done < "$file"
  [[ -n "$found" ]] || return 1
  parsed="$(_recall_age_parse_db_line "$found")" || return 2
  [[ -n "$parsed" ]] || return 2
  printf '%s' "$parsed"
}

# Prefer the package that ran install. A stale ~/.bun/bin/recall is not enough.
_recall_age_cron_runner() {
  local runner="$RECALL_REPO_DIR/dist/index.js" build_planned="${1:-false}" global repo_real global_real
  [[ "$RECALL_REPO_DIR" == *$'\n'* || "$runner" == *$'\n'* ]] && return 1
  [[ -f "$runner" || "$build_planned" == true ]] || return 1
  if [[ -e "$RECALL_REPO_DIR/.git" ]]; then
    printf '%s' "$(_recall_abs_path "$runner")"
    return 0
  fi
  global="$HOME/.bun/install/global/node_modules/recall-memory"
  [[ -d "$global" ]] || return 1
  repo_real="$(cd "$RECALL_REPO_DIR" && pwd -P)" || return 1
  global_real="$(cd "$global" && pwd -P)" || return 1
  [[ "$repo_real" == "$global_real" ]] || return 1
  printf '%s' "$(_recall_abs_path "$runner")"
}

_recall_age_bun_path() {
  local bun_path=""
  bun_path="$(command -v bun 2>/dev/null)" || return 1
  [[ "$bun_path" == *$'\n'* ]] && return 1
  bun_path="$(_recall_abs_path "$bun_path")"
  [[ "$bun_path" == *$'\n'* ]] && return 1
  printf '%s' "$bun_path"
}

_recall_age_script_body() {
  local db="$1" bun="$2" runner="$3" log="$4"
  local db_q bun_q runner_q log_q
  db_q="$(_recall_sh_quote "$db")" || return 1
  bun_q="$(_recall_sh_quote "$bun")" || return 1
  runner_q="$(_recall_sh_quote "$runner")" || return 1
  log_q="$(_recall_sh_quote "$log")" || return 1
  printf '%s\n' \
    '#!/bin/sh' \
    "export RECALL_DB_PATH=${db_q}" \
    "exec ${bun_q} ${runner_q} age --execute >> ${log_q} 2>&1"
}

_recall_age_cron_line_text() {
  printf "%s /bin/sh '%s/shared/age-quarterly.sh' %s" \
    "$RECALL_AGE_CRON_SCHEDULE" \
    "$RECALL_DIR" \
    "$RECALL_AGE_CRON_MARKER"
}

# Read-only. Same owner files and DEFAULT_DB input as
# _recall_reconcile_claude_mcp. Selection stays in lib/jsonc-mcp.ts.
_recall_age_mcp_db_path() {
  local default_db="$RECALL_DIR/recall.db" selected=""
  selected="$(LEGACY_FILE="$HOME/.claude.json" SETTINGS_FILE="$CLAUDE_DIR/settings.json" \
    DEFAULT_DB="$default_db" JSONC_LIB="$_RECALL_JSONC_LIB" \
    bun -e '
    const {
      configuredMcpDbPath,
      readClaudeRecallOwner,
      selectMcpDbPath,
    } = await import(process.env.JSONC_LIB);
    function ownedPath(file) {
      const owner = readClaudeRecallOwner(file);
      return owner ? configuredMcpDbPath(owner.entry.env) ?? process.env.DEFAULT_DB : undefined;
    }
    const paths = [process.env.LEGACY_FILE, process.env.SETTINGS_FILE]
      .map(ownedPath)
      .filter((path) => path !== undefined);
    const selection = selectMcpDbPath(paths, process.env.DEFAULT_DB);
    if (selection.status !== "selected") process.exit(3);
    if (selection.path.includes("\n") || selection.path.includes("\0")) process.exit(2);
    process.stdout.write(selection.path);
  ')" || return 1
  [[ -n "$selected" ]] || return 1
  printf '%s' "$selected"
}

# Validate the raw override before command substitution. Otherwise: stored
# wrapper, then the MCP selection above, then the default.
_recall_age_select_db() {
  local script="$1" raw="" stored="" status=0
  _RECALL_AGE_DB=""
  _RECALL_AGE_DB_ERROR=""
  if [[ -n "${RECALL_DB_PATH:-}" ]]; then
    raw="$RECALL_DB_PATH"
  elif [[ -n "${MEM_DB_PATH:-}" ]]; then
    raw="$MEM_DB_PATH"
  fi
  if [[ -n "$raw" ]]; then
    if [[ "$raw" == *$'\n'* ]]; then
      _RECALL_AGE_DB_ERROR="a path contains a newline or NUL"
      return 1
    fi
    recall_resolve_db_path _RECALL_AGE_DB
    [[ "$_RECALL_AGE_DB" == /* ]] || _RECALL_AGE_DB="${PWD%/}/$_RECALL_AGE_DB"
  elif [[ -f "$script" ]]; then
    stored="$(_recall_age_script_db "$script")" || status=$?
    if [[ $status -ne 0 || -z "$stored" ]]; then
      _RECALL_AGE_DB_ERROR="the stored database path cannot be read"
      return 1
    fi
    _RECALL_AGE_DB="$stored"
  else
    # The selector returns the default when no pin exists, so any failure
    # (unreadable config, conflicting pins, newline) means not scheduled.
    if ! _RECALL_AGE_DB="$(_recall_age_mcp_db_path)"; then
      _RECALL_AGE_DB=""
      _RECALL_AGE_DB_ERROR="the Claude MCP database path cannot be determined"
      return 1
    fi
  fi
  if [[ "$_RECALL_AGE_DB" == *$'\n'* ]]; then
    _RECALL_AGE_DB_ERROR="a path contains a newline or NUL"
    return 1
  fi
  if [[ "$_RECALL_AGE_DB" != /* ]]; then
    _RECALL_AGE_DB_ERROR="the stored database path is relative"
    return 1
  fi
}

# Account home, independent of $HOME. Tilde-user expansion does not follow HOME.
_recall_account_home() {
  local user home
  user="$(id -un)"
  home="$(eval echo "~${user}")"
  if [[ -d "$home" ]]; then
    (cd "$home" && pwd -P)
  else
    printf '%s' "$home"
  fi
}

_recall_sandbox_home() {
  local real="${HOME%/}"
  [[ -d "$real" ]] && real="$(cd "$real" && pwd -P)"
  [[ "$real" != "$(_recall_account_home)" ]]
}

recall_isolate_global_links() {
  _recall_sandbox_home || return 0
  export BUN_INSTALL="$HOME/.bun"
  export BUN_INSTALL_GLOBAL_DIR="$BUN_INSTALL/install/global" BUN_INSTALL_BIN="$BUN_INSTALL/bin"
  export NPM_CONFIG_PREFIX="$BUN_INSTALL" npm_config_prefix="$BUN_INSTALL"
}

_recall_age_cron_blocked() {
  [[ -z "${RECALL_CRONTAB_BIN:-}" ]] && _recall_sandbox_home
}

_recall_crontab_bin() {
  local bin="${RECALL_CRONTAB_BIN:-crontab}"
  if [[ "$bin" == /* ]]; then
    if [[ -x "$bin" ]]; then
      printf '%s' "$bin"
    fi
    return 0
  fi
  command -v "$bin" 2>/dev/null || true
  return 0
}

_recall_age_cron_read_state() {
  _RECALL_AGE_CRON_READ_STATUS=ok
  _RECALL_AGE_CRON_BIN=""
  _RECALL_AGE_CRON_EXISTING=""
  _RECALL_AGE_CRON_PRESENT=false
  _RECALL_AGE_CRON_ACTIVE=false

  if _recall_age_cron_blocked; then
    _RECALL_AGE_CRON_READ_STATUS=sandbox
    return 0
  fi

  _RECALL_AGE_CRON_BIN="$(_recall_crontab_bin)"
  if [[ -z "$_RECALL_AGE_CRON_BIN" ]]; then
    _RECALL_AGE_CRON_READ_STATUS=missing
    return 0
  fi

  local read_output="" read_status=0 candidate=""
  read_output="$(LC_ALL=C "$_RECALL_AGE_CRON_BIN" -l 2>&1)" || read_status=$?
  if [[ $read_status -eq 0 ]]; then
    _RECALL_AGE_CRON_EXISTING="$read_output"
  elif [[ $read_status -ne 1 ]] || [[ "$read_output" != *"no crontab for "* ]]; then
    _RECALL_AGE_CRON_READ_STATUS=read-error
    return 0
  fi

  while IFS= read -r candidate || [[ -n "$candidate" ]]; do
    if [[ "$candidate" == *"$RECALL_AGE_CRON_MARKER"* ]]; then
      _RECALL_AGE_CRON_PRESENT=true
      if [[ ! "$candidate" =~ ^[[:space:]]*# ]]; then
        _RECALL_AGE_CRON_ACTIVE=true
      fi
    fi
  done <<< "$_RECALL_AGE_CRON_EXISTING"
}

# One decision for preview and apply: add, refresh, keep, remove, or
# "not scheduled" plus a reason.
_recall_age_cron_decide() {
  local mode="$1" build_planned="${2:-false}" script="$RECALL_DIR/shared/age-quarterly.sh"
  local has_script=false runner="" bun_path=""
  _RECALL_AGE_CRON_ACTION=""
  _RECALL_AGE_CRON_REASON=""
  _RECALL_AGE_CRON_LINE=""
  _RECALL_AGE_CRON_SCRIPT=""
  _RECALL_AGE_CRON_STATUS=""
  [[ -f "$script" ]] && has_script=true

  _recall_age_cron_read_state
  if [[ "$_RECALL_AGE_CRON_READ_STATUS" == sandbox ]]; then
    _RECALL_AGE_CRON_ACTION=keep
    _RECALL_AGE_CRON_REASON="HOME is not the account home"
    _RECALL_AGE_CRON_STATUS=sandbox
    return 0
  fi
  if [[ "$_RECALL_AGE_CRON_READ_STATUS" == missing ]]; then
    _RECALL_AGE_CRON_ACTION="not scheduled"
    _RECALL_AGE_CRON_REASON="crontab not found"
    _RECALL_AGE_CRON_STATUS=missing
    return 0
  fi
  if [[ "$_RECALL_AGE_CRON_READ_STATUS" == read-error ]]; then
    _RECALL_AGE_CRON_ACTION=keep
    _RECALL_AGE_CRON_REASON="crontab could not be read"
    _RECALL_AGE_CRON_STATUS=read-error
    return 0
  fi

  if [[ "$mode" == remove ]]; then
    if [[ "$_RECALL_AGE_CRON_PRESENT" == true || "$has_script" == true ]]; then
      _RECALL_AGE_CRON_ACTION=remove
      _RECALL_AGE_CRON_STATUS=removed
    else
      _RECALL_AGE_CRON_ACTION="not scheduled"
      _RECALL_AGE_CRON_REASON="no managed schedule was present"
      _RECALL_AGE_CRON_STATUS=absent
    fi
    return 0
  fi
  if [[ "$_RECALL_AGE_CRON_PRESENT" == true && "$_RECALL_AGE_CRON_ACTIVE" != true ]]; then
    _RECALL_AGE_CRON_ACTION=keep
    _RECALL_AGE_CRON_STATUS=disabled
    return 0
  fi
  if [[ "$mode" == refresh && "$_RECALL_AGE_CRON_PRESENT" != true ]]; then
    _RECALL_AGE_CRON_ACTION="not scheduled"
    _RECALL_AGE_CRON_REASON="no managed schedule was present"
    _RECALL_AGE_CRON_STATUS=absent
    return 0
  fi

  if _recall_age_dir_rejected "$RECALL_DIR"; then
    _RECALL_AGE_CRON_ACTION="not scheduled"
    _RECALL_AGE_CRON_REASON="the install path cannot be written to crontab"
    _RECALL_AGE_CRON_STATUS=invalid-path
    return 0
  fi
  if [[ "$RECALL_REPO_DIR" == *$'\n'* ]]; then
    _RECALL_AGE_CRON_ACTION="not scheduled"
    _RECALL_AGE_CRON_REASON="a path contains a newline or NUL"
    _RECALL_AGE_CRON_STATUS=invalid-path
    return 0
  fi
  if ! runner="$(_recall_age_cron_runner "$build_planned")"; then
    if [[ "$_RECALL_AGE_CRON_PRESENT" == true ]]; then
      _RECALL_AGE_CRON_ACTION=keep
      _RECALL_AGE_CRON_STATUS=kept
    else
      _RECALL_AGE_CRON_ACTION="not scheduled"
      _RECALL_AGE_CRON_STATUS=unsupported
    fi
    _RECALL_AGE_CRON_REASON="recall does not resolve to a durable install"
    return 0
  fi
  if ! _recall_age_select_db "$script"; then
    _RECALL_AGE_CRON_ACTION="not scheduled"
    _RECALL_AGE_CRON_REASON="$_RECALL_AGE_DB_ERROR"
    _RECALL_AGE_CRON_STATUS=invalid-path
    return 0
  fi
  if ! bun_path="$(_recall_age_bun_path)"; then
    _RECALL_AGE_CRON_ACTION="not scheduled"
    _RECALL_AGE_CRON_REASON="Bun could not be resolved from PATH"
    _RECALL_AGE_CRON_STATUS=invalid-path
    return 0
  fi
  if ! _RECALL_AGE_CRON_SCRIPT="$(_recall_age_script_body "$_RECALL_AGE_DB" "$bun_path" "$runner" "$RECALL_DIR/logs/age.log")"; then
    _RECALL_AGE_CRON_ACTION="not scheduled"
    _RECALL_AGE_CRON_REASON="a path contains a newline or NUL"
    _RECALL_AGE_CRON_STATUS=invalid-path
    return 0
  fi
  _RECALL_AGE_CRON_LINE="$(_recall_age_cron_line_text)"
  if [[ "$_RECALL_AGE_CRON_PRESENT" == true ]]; then
    _RECALL_AGE_CRON_ACTION=refresh
  else
    _RECALL_AGE_CRON_ACTION=add
  fi
  _RECALL_AGE_CRON_STATUS=ok
}

_recall_age_cron_render() {
  local new_line="$1" remove_only="$2"
  local existing="$_RECALL_AGE_CRON_EXISTING" line="" out="" replaced=false
  if [[ -n "$existing" ]]; then
    existing="${existing%$'\n'}"
    while IFS= read -r line || [[ -n "$line" ]]; do
      if [[ "$line" == *"$RECALL_AGE_CRON_MARKER"* && ( "$remove_only" == true || ! "$line" =~ ^[[:space:]]*# ) ]]; then
        if [[ "$remove_only" == true ]]; then
          continue
        fi
        if [[ "$replaced" == false ]]; then
          line="$new_line"
          replaced=true
        else
          continue
        fi
      fi
      out+="${line}"$'\n'
    done <<< "$existing"
  fi
  if [[ "$remove_only" != true && "$replaced" == false ]]; then
    out+="${new_line}"$'\n'
  fi
  printf '%s' "$out"
}

_recall_age_crontab_write() {
  local body="$1" cron_bin="$_RECALL_AGE_CRON_BIN"
  if [[ -n "$body" ]]; then
    printf '%s\n' "$body" | "$cron_bin" -
  else
    printf '' | "$cron_bin" -
  fi
}

_recall_age_script_install() {
  local content="$1" dest="$RECALL_DIR/shared/age-quarterly.sh" tmp=""
  [[ ! -d "$dest" ]] || return 1
  mkdir -p "$RECALL_DIR/shared" "$RECALL_DIR/logs" || return 1
  tmp="$(mktemp "$RECALL_DIR/shared/.age-quarterly.XXXXXX")" || return 1
  if ! printf '%s\n' "$content" > "$tmp"; then
    rm -f "$tmp"
    return 1
  fi
  if ! chmod 0700 "$tmp"; then
    rm -f "$tmp"
    return 1
  fi
  if ! mv -f "$tmp" "$dest"; then
    rm -f "$tmp"
    return 1
  fi
}

_recall_age_cron_commit() {
  local updated=""
  updated="$(_recall_age_cron_render "$_RECALL_AGE_CRON_LINE" false)"
  if ! _recall_age_crontab_write "$updated"; then
    log_warn "Could not update crontab; left the quarterly recall age schedule unchanged"
    _RECALL_AGE_CRON_STATUS=write-error
    return 0
  fi
  if ! _recall_age_script_install "$_RECALL_AGE_CRON_SCRIPT"; then
    if _recall_age_crontab_write "$_RECALL_AGE_CRON_EXISTING"; then
      log_warn "Could not write the quarterly aging wrapper; left the schedule unchanged"
      _RECALL_AGE_CRON_STATUS=write-error
    else
      log_warn "Could not write the quarterly aging wrapper and could not restore the previous crontab"
      _RECALL_AGE_CRON_STATUS=rollback-error
    fi
    return 0
  fi
  log_success "Scheduled quarterly recall age"
  _RECALL_AGE_CRON_STATUS=ok
}

_recall_age_cron_remove_files() {
  local script="$RECALL_DIR/shared/age-quarterly.sh" updated=""
  if [[ "$_RECALL_AGE_CRON_PRESENT" == true ]]; then
    updated="$(_recall_age_cron_render "" true)"
    if ! _recall_age_crontab_write "$updated"; then
      log_warn "Could not update crontab; left the quarterly recall age schedule unchanged"
      _RECALL_AGE_CRON_STATUS=write-error
      return 0
    fi
  fi
  if [[ -e "$script" || -L "$script" ]]; then
    if ! rm -f "$script"; then
      log_warn "Quarterly aging is disabled, but the wrapper could not be removed; left it in place"
      _RECALL_AGE_CRON_STATUS=wrapper-remove-error
      return 0
    fi
  fi
  log_success "Removed quarterly recall age cron and wrapper script"
  _RECALL_AGE_CRON_STATUS=removed
}

_recall_age_cron_apply() {
  local mode="$1"
  _recall_age_cron_decide "$mode"
  case "$_RECALL_AGE_CRON_STATUS" in
    sandbox)
      echo "Skipping quarterly age cron: HOME is not the account home (set RECALL_CRONTAB_BIN to schedule anyway)"
      return 0
      ;;
    missing)
      log_warn "crontab not found; left the quarterly recall age schedule unchanged"
      return 0
      ;;
    read-error)
      log_warn "Could not read crontab; left the quarterly recall age schedule unchanged"
      return 0
      ;;
    kept)
      log_warn "Kept the existing quarterly aging schedule: recall does not resolve to a durable source checkout or Bun-global install"
      return 0
      ;;
    unsupported)
      log_warn "Quarterly aging was NOT scheduled: recall does not resolve to a durable source checkout or Bun-global install"
      return 0
      ;;
    invalid-path)
      log_warn "Quarterly aging was NOT scheduled: ${_RECALL_AGE_CRON_REASON}"
      return 0
      ;;
    absent|disabled)
      return 0
      ;;
  esac

  if [[ "${DRY_RUN:-}" == "true" ]]; then
    echo "  [dry-run] ${mode} quarterly age cron: ${_RECALL_AGE_CRON_LINE}"
    _RECALL_AGE_CRON_STATUS=dry-run
    return 0
  fi
  if [[ "$_RECALL_AGE_CRON_ACTION" == remove ]]; then
    _recall_age_cron_remove_files
    return 0
  fi
  _recall_age_cron_commit
}

recall_install_age_cron() {
  _recall_age_cron_apply install
}

recall_refresh_age_cron() {
  _recall_age_cron_apply refresh
}

recall_remove_age_cron() {
  _recall_age_cron_apply remove
}

recall_print_age_cron_plan() {
  local mode="$1" build_planned=false
  if [[ "$mode" == refresh || ( "$mode" == install && "${RECALL_PACKAGED:-}" != 1 ) ]]; then
    build_planned=true
  fi
  _recall_age_cron_decide "$mode" "$build_planned"
  if [[ "$_RECALL_AGE_CRON_STATUS" == disabled ]]; then
    recall_print_age_cron_notice
    return 0
  fi
  echo "Quarterly aging cron: ${_RECALL_AGE_CRON_ACTION}"
  if [[ -n "${_RECALL_AGE_CRON_REASON:-}" ]]; then
    echo "  Reason: ${_RECALL_AGE_CRON_REASON}"
  fi
  if [[ "$_RECALL_AGE_CRON_ACTION" == add || "$_RECALL_AGE_CRON_ACTION" == refresh ]]; then
    echo "  Database: ${_RECALL_AGE_DB}"
  fi
  echo "  Schedule: $RECALL_AGE_CRON_SCHEDULE | Command: recall age --execute"
}

recall_print_age_cron_notice() {
  local status="${_RECALL_AGE_CRON_STATUS:-}" reason="${_RECALL_AGE_CRON_REASON:-}"
  if [[ "$status" == disabled ]]; then
    echo "Quarterly aging: disabled by user, kept"
  elif [[ "$status" == removed ]]; then
    echo "Quarterly aging: disabled; removed the existing managed schedule and wrapper script."
  elif [[ "$status" == absent ]]; then
    echo "Quarterly aging: disabled; no managed schedule was present."
  elif [[ "$status" == kept ]]; then
    echo "Quarterly aging: Existing quarterly schedule kept unchanged because the current recall runner is not durable."
  elif [[ "$status" == unsupported ]]; then
    echo "Quarterly aging: NOT scheduled because recall does not resolve to a durable install."
    echo "After making recall durable, schedule it with: recall install"
  elif [[ "$status" == missing ]]; then
    echo "Quarterly aging: Schedule unchanged because crontab is not on PATH."
  elif [[ "$status" == sandbox ]]; then
    echo "Quarterly aging: Schedule unchanged because HOME is not the account home."
  elif [[ "$status" == read-error ]]; then
    echo "Quarterly aging: Schedule unchanged because crontab could not be read."
  elif [[ "$status" == write-error ]]; then
    echo "Quarterly aging: Schedule unchanged because the quarterly aging update failed."
  elif [[ "$status" == rollback-error ]]; then
    echo "Quarterly aging: Crontab changed and could not be restored after the aging wrapper failed. Review it with: crontab -e"
  elif [[ "$status" == wrapper-remove-error ]]; then
    echo "Quarterly aging: disabled; no managed schedule remains, but the wrapper could not be removed."
  elif [[ "$status" == invalid-path ]]; then
    echo "Quarterly aging: NOT scheduled or changed because ${reason}."
    if [[ "$reason" == "the install path cannot be written to crontab" ]]; then
      echo "Schedule it manually with: crontab -e"
    fi
  elif [[ "$status" == dry-run ]]; then
    echo "Quarterly aging: dry run only; the existing schedule was not changed."
  else
    echo "Quarterly aging: scheduled."
  fi
  echo "Details: https://github.com/edheltzel/Recall/blob/main/docs/installation.md#quarterly-aging-cron"
}
