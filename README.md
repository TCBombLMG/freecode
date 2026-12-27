<p align="center"><img src="https://github.com/freecode-sh.png" width="128" alt="freecode"></p>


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

# freecode

freecode is a free coding agent for your terminal. It is designed to help beginner and intermediate programmers build, understand, and improve software.

> freecode is currently in alpha. You may encounter rough edges, and your feedback is especially useful right now.

## Install

With npm:

```sh
npm install -g freecode-sh && freecode
```

You can also visit [freecode.sh](https://freecode.sh) for the native installer and current product information.

## Community and support

- [Report a bug](https://github.com/freecode-sh/freecode/issues/new?template=bug_report.yml)
- [Suggest a feature](https://github.com/freecode-sh/freecode/issues/new?template=feature_request.yml)
- [Ask a question or share an idea](https://github.com/freecode-sh/freecode/discussions)
- [Report a security vulnerability privately](https://github.com/freecode-sh/freecode/security/advisories/new)

Please search existing issues and discussions before starting a new one.

## About this repository

This is freecode's public community repository. It hosts public issues, discussions, product information, and community documentation.

The product source is currently developed in a private repository and is not mirrored here. Pull requests to improve the public documentation and community templates are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

## Links

- [Website](https://freecode.sh)
- [npm package](https://www.npmjs.com/package/freecode-sh)
- [Privacy policy](https://freecode.sh/privacy)

## AppImage build (self-updating)

This fork adds a turnkey build system that packages freecode Desktop (Linux x64) into a single self-updating `freecode-<version>-x86_64.AppImage` while keeping every feature and the in-app **Update → Restart to update** flow working. Updates are rebuilt atomically inside the same `.AppImage` file, with no external overlay folder. See [APPIMAGE.md](APPIMAGE.md) for full details.

Build on Linux or WSL:

```bash
sudo apt install curl tar nodejs squashfs-tools
chmod +x ./build-appimage.sh
./build-appimage.sh
```

Or run the **Build freecode AppImage** workflow from the **Actions** tab on GitHub (no Linux machine needed) and download the artifact.

