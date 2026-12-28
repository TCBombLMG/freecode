#!/usr/bin/env bash
set -euo pipefail

# Builds a single self-updating freecode-x86_64.AppImage from the official
# Linux x64 release tarball. Every file stays inside the .AppImage, including
# when updating via the in-app Update / Restart to update button.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VERSION="${FREECODE_VERSION:-}"
OUT_DIR="${OUT_DIR:-$SCRIPT_DIR/dist}"
WORK_DIR=""

usage() {
  cat <<'EOF'
Usage: ./build-appimage.sh [--version <version>] [--out <dir>]

Options:
  --version <ver>   Specific release version (e.g. 0.1.0-rc.2038).
                    Defaults to the latest Linux x64 release from freecode.sh.
  --out <dir>       Output directory for the generated .AppImage (default: ./dist).
  -h, --help        Show this help message.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version)
      VERSION="$2"
      shift 2
      ;;
    --out)
      OUT_DIR="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

for cmd in curl tar node mksquashfs; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Missing required command: $cmd" >&2
    if [ "$cmd" = "mksquashfs" ]; then
      echo "Install squashfs-tools (e.g. sudo apt install squashfs-tools)." >&2
    fi
    exit 1
  fi
done

if [ -z "$VERSION" ]; then
  echo "Resolving latest freecode Linux x64 release..."
  LATEST_URL="$(curl -fsSL -o /dev/null -w '%{url_effective}' https://freecode.sh/download/linux-x64)"
  VERSION="$(echo "$LATEST_URL" | sed -nE 's|.*/releases/v([^/]+)/freecode-desktop-.*\.deb$|\1|p')"
  if [ -z "$VERSION" ]; then
    echo "Failed to resolve latest release version from: $LATEST_URL" >&2
    exit 1
  fi
fi

TAR_URL="https://releases.freecode.sh/native/desktop-linux/releases/v${VERSION}/freecode-desktop-${VERSION}-linux-x64.tar.gz"
RUNTIME_URL="https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-x86_64"

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

TARBALL="$WORK_DIR/freecode.tar.gz"
RUNTIME="$WORK_DIR/runtime-x86_64"
APPDIR="$WORK_DIR/freecode.AppDir"
SQUASHFS="$WORK_DIR/freecode.squashfs"

echo "Downloading freecode ${VERSION} (linux-x64)..."
curl -fL --progress-bar -o "$TARBALL" "$TAR_URL"

echo "Extracting release archive..."
tar -xzf "$TARBALL" --no-same-owner -C "$WORK_DIR"
mv "$WORK_DIR/freecode" "$APPDIR"

echo "Adding AppImage launcher, desktop entry, icon, and self-updater..."
cp "$SCRIPT_DIR/AppRun" "$APPDIR/AppRun"
chmod 755 "$APPDIR/AppRun"
cp "$SCRIPT_DIR/freecode.desktop" "$APPDIR/freecode.desktop"
cp "$APPDIR/resources/freecode.png" "$APPDIR/freecode.png"
ln -sf freecode.png "$APPDIR/.DirIcon"

# Patch linux-updater.cjs for AppImage self-updates. Upstream switched
# from a loose resources/app/desktop/ tree to a packed resources/app.asar
# (0.1.0-rc.2042+), so handle both layouts.
if [ -f "$APPDIR/resources/app.asar" ]; then
  echo "Detected ASAR layout: patching resources/app.asar..."
  node "$SCRIPT_DIR/patches/patch-linux-updater.cjs" "$APPDIR/resources/app.asar"
elif [ -f "$APPDIR/resources/app/desktop/linux-updater.cjs" ]; then
  echo "Detected loose layout: patching resources/app/desktop/linux-updater.cjs..."
  cp "$SCRIPT_DIR/patches/patch-linux-updater.cjs" "$APPDIR/resources/app/desktop/patch-linux-updater.cjs"
  node "$SCRIPT_DIR/patches/patch-linux-updater.cjs" "$APPDIR/resources/app/desktop/linux-updater.cjs"
else
  echo "Error: could not find linux-updater.cjs in either loose or ASAR layout." >&2
  exit 1
fi

# Bundle mksquashfs by default so in-app self-updates work even on systems
# without squashfs-tools installed globally. Set BUNDLE_MKSQUASHFS=0 to skip.
if [ "${BUNDLE_MKSQUASHFS:-1}" = "1" ]; then
  MKSQ_PATH="$(command -v mksquashfs)"
  mkdir -p "$APPDIR/usr/bin"
  cp "$MKSQ_PATH" "$APPDIR/usr/bin/mksquashfs"
  chmod 755 "$APPDIR/usr/bin/mksquashfs"
  echo "Bundled mksquashfs from $MKSQ_PATH"
fi

echo "Downloading AppImage type2-runtime (x86_64)..."
curl -fL --progress-bar -o "$RUNTIME" "$RUNTIME_URL"
chmod 755 "$RUNTIME"

echo "Building SquashFS image..."
if ! mksquashfs "$APPDIR" "$SQUASHFS" -root-owned -noappend -comp zstd -Xcompression-level 12; then
  echo "zstd compression unavailable, falling back to gzip..."
  mksquashfs "$APPDIR" "$SQUASHFS" -root-owned -noappend -comp gzip
fi

mkdir -p "$OUT_DIR"
OUTPUT="$OUT_DIR/freecode-${VERSION}-x86_64.AppImage"
cat "$RUNTIME" "$SQUASHFS" > "$OUTPUT"
chmod 755 "$OUTPUT"

echo ""
echo "Done! Built: $OUTPUT"
ls -lh "$OUTPUT"
echo ""
echo "Note: mksquashfs is bundled by default (BUNDLE_MKSQUASHFS=1), so in-app"
echo "self-updates work without squashfs-tools installed on the target system."
