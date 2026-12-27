<p align="center"><img src="https://github.com/freecode-sh.png" width="128" alt="freecode"></p>

# freecode

freecode is a free coding agent for your terminal. It is designed to help beginner and intermediate programmers build, understand, and improve software.

> freecode is currently in alpha. You may encounter rough edges, and your feedback is especially useful right now.

## Install

## AppImage build (self-updating)

This fork adds a turnkey build system that packages freecode Desktop (Linux x64) into a single self-updating `freecode-<version>-x86_64.AppImage` while keeping every feature and the in-app **Update → Restart to update** flow working. Updates are rebuilt atomically inside the same `.AppImage` file, with no external overlay folder. See [APPIMAGE.md](APPIMAGE.md) for full details.

## With npm:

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


Build on Linux or WSL:

```bash
sudo apt install curl tar nodejs squashfs-tools
chmod +x ./build-appimage.sh
./build-appimage.sh
```

Or run the **Build freecode AppImage** workflow from the **Actions** tab on GitHub (no Linux machine needed) and download the artifact.

