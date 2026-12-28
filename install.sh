#!/usr/bin/env bash
# MultiToolMod Linux-first one-command installer.
# Preserves the zero-touch mod-loader approach: app.asar is NEVER modified.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLI_SCRIPT="$SCRIPT_DIR/cli/manage.mjs"
MIN_NODE_MAJOR=18

ACTION="install"
DRY_RUN=0
FOUND_APP_DIR=""
FOUND_APPIMAGES=()
FOUND_DATA_DIRS=()
CHECKED_PATHS=()

usage() {
  cat <<'EOF'
MultiToolMod Installer (Linux-first)

Usage:
  ./install.sh [options]
  MULTITOOL_PATH=/path/to/app ./install.sh [options]

Options:
  --dry-run     Show what would be checked/changed without modifying anything
  --status      Show current mod installation status
  --uninstall   Remove the mod stub and restore stock app.asar
  --help, -h    Show this help message

Environment variables:
  MULTITOOL_PATH   Explicit path to the extracted MultiTool application directory
                   (the folder containing resources/app.asar or resources/_app.asar)

Examples:
  ./install.sh
  ./install.sh --dry-run
  MULTITOOL_PATH="$HOME/.local/share/multitool-app" ./install.sh
  ./install.sh --status
  ./install.sh --uninstall
EOF
}

log() {
  printf '[MultiToolMod] %s\n' "$*"
}

warn() {
  printf '[MultiToolMod] Warning: %s\n' "$*" >&2
}

err() {
  printf '[MultiToolMod] Error: %s\n' "$*" >&2
}

# Parse command-line arguments
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      ;;
    --status)
      ACTION="status"
      ;;
    --uninstall)
      ACTION="uninstall"
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      err "Unknown option: $1"
      usage >&2
      exit 1
      ;;
  esac
  shift
done

is_multitool_app_dir() {
  local dir="$1"
  [ -d "$dir" ] || return 1
  if [ -f "$dir/resources/app.asar" ] || [ -f "$dir/resources/_app.asar" ]; then
    return 0
  fi
  return 1
}

check_node() {
  if ! command -v node >/dev/null 2>&1; then
    err "Node.js is required (v${MIN_NODE_MAJOR}+), but 'node' was not found in PATH."
    err "Install Node.js from https://nodejs.org/ or your distribution's package manager."
    exit 1
  fi

  local node_ver node_major
  node_ver="$(node -p 'process.versions.node')"
  node_major="${node_ver%%.*}"
  if [ "$node_major" -lt "$MIN_NODE_MAJOR" ]; then
    err "Node.js v${MIN_NODE_MAJOR}+ is required, found v${node_ver}."
    exit 1
  fi

  log "Node.js: v${node_ver} (OK)"
}

ensure_dependencies() {
  if [ ! -f "$SCRIPT_DIR/package.json" ]; then
    return 0
  fi

  if [ -d "$SCRIPT_DIR/node_modules/@opencode-ai/models" ]; then
    log "Dependencies: node_modules present (OK)"
    return 0
  fi

  if ! command -v npm >/dev/null 2>&1; then
    err "npm is required to install mod dependencies (@opencode-ai/models), but 'npm' was not found in PATH."
    exit 1
  fi

  if [ "$DRY_RUN" -eq 1 ]; then
    log "[dry-run] Would install runtime dependencies in $SCRIPT_DIR (npm ci --omit=dev)"
    return 0
  fi

  log "Installing runtime dependencies (npm ci --omit=dev)..."
  if [ -f "$SCRIPT_DIR/package-lock.json" ]; then
    npm --prefix "$SCRIPT_DIR" ci --omit=dev
  else
    npm --prefix "$SCRIPT_DIR" install --omit=dev
  fi
}

record_candidate() {
  local candidate="$1"
  CHECKED_PATHS+=("$candidate")

  if [ -n "$FOUND_APP_DIR" ]; then
    return 0
  fi

  if is_multitool_app_dir "$candidate"; then
    FOUND_APP_DIR="$candidate"
    return 0
  fi

  # Also check one level down (e.g., Flatpak / Snap / custom wrapper dirs)
  if [ -d "$candidate" ]; then
    if is_multitool_app_dir "$candidate/files"; then
      FOUND_APP_DIR="$candidate/files"
      return 0
    fi
    if is_multitool_app_dir "$candidate/current"; then
      FOUND_APP_DIR="$candidate/current"
      return 0
    fi
    # Record data-only directory for clearer error reporting (never treat as app dir)
    if [ -f "$candidate/opencode.db" ] || [ -d "$candidate/log" ]; then
      FOUND_DATA_DIRS+=("$candidate")
    fi
  fi
}

detect_appimages() {
  local search_dir
  for search_dir in "$HOME/.local/bin" "$HOME/Applications" "$HOME/Downloads" "/opt"; do
    [ -d "$search_dir" ] || continue
    local f
    for f in "$search_dir"/*[mM]ulti[tT]ool*.AppImage "$search_dir"/*[gG]iga[tT]ool*.AppImage; do
      [ -f "$f" ] || continue
      FOUND_APPIMAGES+=("$f")
    done
  done
}

detect_multitool() {
  if [ -n "${MULTITOOL_PATH:-}" ]; then
    local override_path
    override_path="${MULTITOOL_PATH%/}"
    CHECKED_PATHS+=("$override_path (from MULTITOOL_PATH)")
    if is_multitool_app_dir "$override_path"; then
      FOUND_APP_DIR="$override_path"
      return 0
    fi
    if [ -f "$override_path" ] && [[ "$override_path" == *.AppImage ]]; then
      FOUND_APPIMAGES+=("$override_path")
    fi
    return 1
  fi

  local xdg_config="${XDG_CONFIG_HOME:-$HOME/.config}"
  local xdg_data="${XDG_DATA_HOME:-$HOME/.local/share}"

  local candidates=(
    "$xdg_config/gigatool"
    "$xdg_data/gigatool"
    "$xdg_config/MultiTool"
    "$xdg_data/MultiTool"
    "$xdg_data/multitool"
    "$xdg_data/multitool-app"
    "/opt/gigatool"
    "/opt/MultiTool"
    "/opt/multitool"
    "/usr/lib/gigatool"
    "/usr/lib/multitool"
    "/usr/share/gigatool"
    "/usr/share/multitool"
    "$SCRIPT_DIR/../app"
  )

  # Flatpak user and system locations (if present)
  local fp_dir
  for fp_dir in "$HOME/.var/app" "/var/lib/flatpak/app"; do
    if [ -d "$fp_dir" ]; then
      local match
      for match in "$fp_dir"/*gigatool* "$fp_dir"/*multitool* "$fp_dir"/*MultiTool*; do
        [ -d "$match" ] || continue
        candidates+=("$match" "$match/current/active/files")
      done
    fi
  done

  # Snap locations (if present)
  local snap_dir
  for snap_dir in "/snap/gigatool/current" "/snap/multitool/current" "/var/lib/snapd/snap/gigatool/current" "/var/lib/snapd/snap/multitool/current"; do
    if [ -d "$snap_dir" ]; then
      candidates+=("$snap_dir")
    fi
  done

  local path
  for path in "${candidates[@]}"; do
    record_candidate "$path"
    if [ -n "$FOUND_APP_DIR" ]; then
      return 0
    fi
  done

  detect_appimages
  return 1
}

report_not_found() {
  err "Could not find an extracted MultiTool application directory (containing resources/app.asar or resources/_app.asar)."
  err "Paths checked:"
  local p
  for p in "${CHECKED_PATHS[@]}"; do
    printf '  - %s\n' "$p" >&2
  done

  if [ "${#FOUND_DATA_DIRS[@]}" -gt 0 ]; then
    warn "Found MultiTool/GigaTool data directories (user data only, NOT the app binary directory):"
    for p in "${FOUND_DATA_DIRS[@]}"; do
      printf '  - %s\n' "$p" >&2
    done
  fi

  if [ "${#FOUND_APPIMAGES[@]}" -gt 0 ]; then
    warn "Found MultiTool AppImage package(s):"
    for p in "${FOUND_APPIMAGES[@]}"; do
      printf '  - %s\n' "$p" >&2
    done
    warn "An AppImage is a read-only SquashFS bundle and cannot hold a zero-touch resources/app/ stub directly."
    warn "To use MultiToolMod with an AppImage without modifying the original AppImage:"
    warn "  1. Extract the AppImage to a user-local directory (e.g., <AppImage> --appimage-extract)"
    warn "  2. Run: MULTITOOL_PATH=/path/to/squashfs-root ./install.sh"
    warn "  3. Launch /path/to/squashfs-root/AppRun"
  fi

  err "Stopping without guessing or modifying any files."
  err "Set MULTITOOL_PATH=/path/to/app to specify the MultiTool directory manually."
}

check_write_permissions() {
  local app_dir="$1"
  local resources_dir="$app_dir/resources"

  if [ ! -d "$resources_dir" ]; then
    err "Resources directory does not exist: $resources_dir"
    exit 1
  fi

  if [ ! -w "$resources_dir" ]; then
    err "No write permission to: $resources_dir"
    err "MultiToolMod prefers user-local installation and does not use sudo by default."
    err "Either copy MultiTool to a user-writable directory and pass MULTITOOL_PATH=..., or run with appropriate permissions."
    exit 1
  fi

  log "Write permission: $resources_dir (OK)"
}

backup_mod_config() {
  local xdg_config="${XDG_CONFIG_HOME:-$HOME/.config}"
  local cfg_path="${MULTITOOL_MOD_CONFIG:-$xdg_config/ai.gigatool.desktop/multitool-mod.json}"

  if [ ! -f "$cfg_path" ]; then
    return 0
  fi

  local ts backup_path
  ts="$(date +%Y%m%d-%H%M%S)"
  backup_path="${cfg_path}.bak.${ts}"

  if [ "$DRY_RUN" -eq 1 ]; then
    log "[dry-run] Would back up existing config: $cfg_path -> $backup_path"
  else
    cp -p "$cfg_path" "$backup_path"
    log "Backed up existing config: $backup_path"
  fi
}

main() {
  if [ ! -f "$CLI_SCRIPT" ]; then
    err "CLI script not found: $CLI_SCRIPT"
    exit 1
  fi

  check_node

  if ! detect_multitool; then
    report_not_found
    exit 1
  fi

  log "Detected MultiTool app directory: $FOUND_APP_DIR"

  case "$ACTION" in
    status)
      node "$CLI_SCRIPT" status --app "$FOUND_APP_DIR"
      ;;
    uninstall)
      if [ "$DRY_RUN" -eq 1 ]; then
        log "[dry-run] Would run: node \"$CLI_SCRIPT\" uninstall --app \"$FOUND_APP_DIR\""
        log "[dry-run] Would remove $FOUND_APP_DIR/resources/app/ and restore _app.asar -> app.asar"
        exit 0
      fi
      check_write_permissions "$FOUND_APP_DIR"
      backup_mod_config
      log "Uninstalling MultiToolMod..."
      node "$CLI_SCRIPT" uninstall --app "$FOUND_APP_DIR"
      log "Uninstall complete. Stock MultiTool restored."
      ;;
    install)
      if [ "$DRY_RUN" -eq 1 ]; then
        log "[dry-run] Checking write permissions (read-only check)..."
        if [ -w "$FOUND_APP_DIR/resources" ]; then
          log "[dry-run] Write permission: $FOUND_APP_DIR/resources (OK)"
        else
          warn "[dry-run] No write permission to: $FOUND_APP_DIR/resources"
        fi
        backup_mod_config
        ensure_dependencies
        log "[dry-run] Would run: node \"$CLI_SCRIPT\" install --app \"$FOUND_APP_DIR\""
        log "[dry-run] Would leave app.asar untouched (renamed to _app.asar) and write stub to $FOUND_APP_DIR/resources/app/"
        log "[dry-run] No files were modified."
        exit 0
      fi

      check_write_permissions "$FOUND_APP_DIR"
      ensure_dependencies
      backup_mod_config
      log "Installing MultiToolMod (zero-touch stub; app.asar is never modified)..."
      node "$CLI_SCRIPT" install --app "$FOUND_APP_DIR"
      log "Installation complete."
      log "Check status with: ./install.sh --status"
      log "Uninstall with:    ./install.sh --uninstall"
      ;;
  esac
}

main
