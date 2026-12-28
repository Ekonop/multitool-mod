# MultiToolMod

<img width="1008" height="602" alt="MultiToolMod screenshot" src="https://github.com/user-attachments/assets/5f12afb3-b9ce-4c28-b0cb-70ee333f3804" />

Modular zero-touch mod loader for **MultiTool** (`@gigatool/desktop`), inspired by Vencord and Spicetify.

The original `resources/app.asar` archive remains **completely untouched** byte-for-byte — injection happens through a lightweight bootstrap stub in `resources/app/` (with `app.asar` renamed to `_app.asar`). On Windows (MultiTool `1.0.20261204+`), `cli/manage.mjs install` also backs up the signed `MultiTool.exe` to `MultiTool.exe.orig` and disables the `OnlyLoadAppFromAsar` and `EnableEmbeddedAsarIntegrityValidation` Electron fuses; `uninstall` restores the original binary.

## Linux Quick Start

Run the one-command installer from the repository root:

```bash
chmod +x ./install.sh
./install.sh
```

What `./install.sh` does:
1. Checks Node.js (`v18+`), MultiTool presence, and write permissions (no `sudo` by default).
2. Auto-detects MultiTool in common Linux locations (`~/.config/gigatool`, `~/.local/share/gigatool`, `~/.config/MultiTool`, `/opt/gigatool`, `/opt/MultiTool`, Flatpak, Snap, and sibling `../app`).
3. Backs up any existing mod config (`~/.config/ai.gigatool.desktop/multitool-mod.json`) before making changes.
4. Installs the zero-touch stub in `resources/app/` without modifying `app.asar`.

### Common Commands

```bash
# Preview changes without modifying anything
./install.sh --dry-run

# Override MultiTool location manually
MULTITOOL_PATH=/path/to/app ./install.sh

# Check mod status and version sync with app.asar
./install.sh --status

# Uninstall and restore stock MultiTool
./install.sh --uninstall

# Show help
./install.sh --help
```

### AppImage Note (Linux)

If your MultiTool is installed as an `.AppImage` (e.g., `~/.local/bin/multitool-desktop-linux-x86_64.AppImage`), it is a read-only SquashFS bundle, so `./install.sh` will refuse to guess or modify it directly. To install without altering the original AppImage:

```bash
# Extract to a user-local directory
mkdir -p ~/.local/share/multitool-app
/path/to/multitool-desktop-linux-x86_64.AppImage --appimage-extract
mv squashfs-root/* ~/.local/share/multitool-app/

# Install the mod into the extracted app directory
MULTITOOL_PATH="$HOME/.local/share/multitool-app" ./install.sh

# Launch the modded app
~/.local/share/multitool-app/AppRun
```

## Rollback / Uninstall

To remove the mod stub and restore stock `app.asar` (and `MultiTool.exe.orig` on Windows):

```bash
./install.sh --uninstall
```

Or specify the path explicitly:

```bash
MULTITOOL_PATH=/path/to/app ./install.sh --uninstall
```

Your user data and config backups (`.bak.<timestamp>`) are preserved.

## Repository Structure

```text
multitool-mod/
├── install.sh              # Linux-first one-command installer
├── cli/manage.mjs          # Cross-platform CLI: install / uninstall / status
├── stub/loader.mjs         # Bootstrap wrapper (runs before app.asar)
├── main/                   # Main-process mod runtime (config, protocol/preload/ipc hooks, plugins)
├── preload/index.cjs       # window.multitoolMod contextBridge
└── renderer/               # UI plugins, styles, and "Mod Settings" page
```

## Features

### Area Capture to Active Chat

Enabled by default. Toggle in **Settings → Mod Settings → Behavior → Screenshots**. Disabling immediately stops key tracking and cancels any active selection.

Hold both Left and Right **Shift**, then drag a rectangle with the mouse on a single display. When you release the mouse button, the PNG is inserted into the active chat draft. Sending stays manual, and the clipboard is untouched. Press **Esc** or right-click to cancel. Release both Shift keys before taking another capture.

On Windows x64, dual-Shift detection uses bundled Koffi so the shortcut works globally over other apps while MultiTool is running. When Koffi is unavailable (e.g., Linux), the shortcut works while the MultiTool window is focused.

### First Plugin: Telemetry Control (`telemetry-control`)

- **Disabled by default** at every layer:
  1. Before `app.asar` loads, sets `MULTITOOL_ANALYTICS_DISABLED=1`, `GIGATOOL_ANALYTICS_DISABLED=1`, `GIGATOOL_TELEMETRY_RECEIPTS=0`.
  2. Intercepts IPC channels `analytics-track` and `memento-request` (`init_analytics`, `start_analytics_session`, `track_*`, `is_analytics_enabled`, `analytics.json`).
  3. Filters `globalThis.fetch` for `stats.gigatool.app/events`, `*/telemetry/v1`, `stats.multitool.works/p/memento/events`, and the `x-gigatool-telemetry` header.
- In **Settings → Mod Settings → Privacy & Telemetry**, you get a master toggle, per-channel breakdown for all 5 channels, a blocked-event counter, and a button to clear the local `opencode.analytics-queue`.
- Config is stored at:
  - Linux: `~/.config/ai.gigatool.desktop/multitool-mod.json` (or `$XDG_CONFIG_HOME/ai.gigatool.desktop/multitool-mod.json`)
  - Windows: `%APPDATA%\ai.gigatool.desktop\multitool-mod.json`

### Second Plugin: Update Control (`update-control`)

- **Blocks stock auto-updates and forced exits by default** (`minSupportedVersion` / `runForcedUpdate` / `app.exit(1)`) by intercepting the `electron-updater` singleton and `check-update`, `run-updater`, `install-update` IPC channels.
- Performs a lightweight read-only check of `latest.yml` + `https://multitool.works/release-notes.json` (without downloading a ~280 MB installer in the background).
- Shows a non-intrusive bottom-right toast when a new version is available (with a clear red badge if forced by the server), changelog preview, and **Ignore vX** button.
- In **Settings → Mod Settings → Status → App Updates**, view full release notes, manage ignored versions, check manually, and trigger manual installation with a download progress bar.

## Troubleshooting

- **MultiTool not detected**: Check the list of checked paths printed by `./install.sh`, then pass `MULTITOOL_PATH=/path/to/app ./install.sh`.
- **AppImage detected instead of extracted directory**: Extract the AppImage first (see [AppImage Note](#appimage-note-linux)) so `resources/app.asar` is writable on disk.
- **Permission denied on `resources/`**: Copy MultiTool to a user-writable directory (e.g., `~/.local/share/multitool-app`) and run `./install.sh` with `MULTITOOL_PATH=...`. Avoid running as root.
- **Stub present but outdated after MultiTool update**: Re-run `./install.sh` to re-sync `mod-meta.json` and `_app.asar`.
- **Check version sync**: Run `./install.sh --status`.

## Windows Installation (Secondary)

From the repository folder in PowerShell:

```powershell
# Install (or reinstall after a MultiTool update)
node .\cli\manage.mjs install

# Check status and version sync with app.asar
node .\cli\manage.mjs status

# Uninstall (restore stock MultiTool)
node .\cli\manage.mjs uninstall
```

If MultiTool is installed in another folder, pass `--app <path>`.

To test the forced-update UI on Windows:

```powershell
$env:MULTITOOL_MOD_TEST_UPDATE_JSON='{"version":"1.0.20991231","minSupportedVersion":"1.0.20990101","releaseDate":"2099-12-31T10:00:00Z","size":283392304,"path":"multitool-desktop-win-x64.exe","releaseNotes":"Test changelog from latest.yml"}'
```

## Adding a New Plugin

1. **Main-process logic**: Create `main/plugins/<name>.mjs` exporting `setup({ config, protocol, ipc })` and register it in `main/index.mjs`.
   - `protocol.addChunkPatch({ id, match, transform })` — patch any frontend JS chunk in memory.
   - `ipc.interceptOn` / `ipc.interceptHandle` / `ipc.handleMod` — intercept or add IPC channels.
2. **Settings UI section**: Create `renderer/plugins/<name>.js` and register it in `renderer/bootstrap.js` via `registerSettingsSection(...)`.
3. **Styles**: Add CSS rules in `renderer/mod.css` (picked up on `F5` without restarting the app).
