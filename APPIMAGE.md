# freecode AppImage (with working in-place self-updates)

This project packages the official **freecode** Linux x64 desktop release into a single self-contained `.AppImage` file while keeping **every feature and the in-app Update / Restart to update flow working**.

## How it works

Upstream freecode normally:
1. Disables its built-in updater whenever `APPIMAGE` is set (`linux-updater.cjs`).
2. Otherwise extracts updates to an external overlay folder (`~/.local/share/freecode/desktop-runtime/`).

This build applies a small, surgical patch (`patches/patch-linux-updater.cjs`) to `resources/app/desktop/linux-updater.cjs` inside the AppImage so that:
- Every upstream RSA + ML-DSA-87 manifest signature check and SHA-256 archive verification stays intact.
- When you click **Update → Restart to update**, freecode downloads and verifies the official `.tar.gz`, rebuilds **the same `.AppImage` file atomically in place** (re-applying the self-update patch so future updates keep working), and relaunches the updated `.AppImage`.
- Nothing is unpacked to an external overlay folder — the entire program stays inside the `.AppImage` file.
- `AppRun` preserves `freecode://` deep links, CLI flags, the bundled engine, desktop icon, `StartupWMClass=freecode`, and automatically falls back to `--no-sandbox` only when the Linux kernel/AppArmor blocks unprivileged user namespaces.

## Build the `.AppImage`

> **Note:** Building a runnable Linux `.AppImage` requires Linux (`squashfs-tools` / `mksquashfs`). On Windows without WSL or Docker, use the included GitHub Actions workflow.

### Option 1: GitHub Actions (no Linux machine needed)
1. Push this folder to a GitHub repository.
2. Open the **Actions** tab → **Build freecode AppImage** → **Run workflow**.
3. Download the built `freecode-<version>-x86_64.AppImage` artifact.

### Option 2: Linux or WSL
```bash
sudo apt install curl tar nodejs squashfs-tools
chmod +x ./build-appimage.sh
./build-appimage.sh
```
The finished file is written to `dist/freecode-<version>-x86_64.AppImage`.

Options:
- `./build-appimage.sh --version 0.1.0-rc.2038` — pin a specific release.
- `BUNDLE_MKSQUASHFS=1 ./build-appimage.sh` — copy the host `mksquashfs` inside the AppImage so self-updates work even without `squashfs-tools` installed.

## Run it
```bash
chmod +x freecode-*-x86_64.AppImage
./freecode-*-x86_64.AppImage
```

For in-place self-updates to work:
- The `.AppImage` file and the folder containing it must be writable by your user (for example `~/Applications/freecode.AppImage`).
- `squashfs-tools` (`mksquashfs`) must be installed on the system (unless built with `BUNDLE_MKSQUASHFS=1`).

## Files in this project
- `build-appimage.sh` — downloads the official Linux x64 release, applies the patch, and builds the `.AppImage`.
- `AppRun` — launcher script with sandbox fallback and AppImage path forwarding.
- `freecode.desktop` — desktop entry preserving the `freecode://` URL handler.
- `freecode.png` — official app icon extracted from `v0.1.0-rc.2038`.
- `patches/patch-linux-updater.cjs` — idempotent patch enabling atomic in-place `.AppImage` self-updates.
- `.github/workflows/build-appimage.yml` — automated `ubuntu-24.04` build workflow.
