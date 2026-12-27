#!/usr/bin/env node
'use strict'

const fs = require('node:fs')
const path = require('node:path')

const PATCH_MARKER = '// [FREECODE_APPIMAGE_SELF_UPDATE_PATCH]'

const APPIMAGE_HELPER = `
${PATCH_MARKER}
const APPIMAGE_SQUASHFS_MAGIC = Buffer.from([0x68, 0x73, 0x71, 0x73]) // "hsqs"

function resolveAppImagePath(env = process.env) {
  const candidate = env.APPIMAGE || env.FREECODE_APPIMAGE_PATH
  return candidate && isAbsolute(candidate) ? candidate : undefined
}

function getAppImageRuntimeSizeSync(appImagePath, fsSync = fsSyncDefault) {
  const fd = fsSync.openSync(appImagePath, 'r')
  try {
    const header = Buffer.alloc(64)
    const read = fsSync.readSync(fd, header, 0, 64, 0)
    if (read < 64 || header[0] !== 0x7f || header[1] !== 0x45 || header[2] !== 0x4c || header[3] !== 0x46) {
      throw new Error('Current AppImage does not have a valid ELF header.')
    }
    const is64 = header[4] === 2
    const isLE = header[5] === 1
    if (is64 && isLE) {
      const eShoff = Number(header.readBigUInt64LE(40))
      const eShentsize = header.readUInt16LE(58)
      const eShnum = header.readUInt16LE(60)
      const size = eShoff + eShentsize * eShnum
      if (Number.isSafeInteger(size) && size > 0) {
        const probe = Buffer.alloc(4)
        const probeRead = fsSync.readSync(fd, probe, 0, 4, size)
        if (probeRead === 4 && probe.equals(APPIMAGE_SQUASHFS_MAGIC)) return size
      }
    }
    // Fallback: scan up to 2 MiB for the SquashFS "hsqs" superblock signature.
    const maxScan = 2 * 1024 * 1024
    const chunk = Buffer.alloc(maxScan)
    const bytes = fsSync.readSync(fd, chunk, 0, maxScan, 0)
    const offset = chunk.subarray(0, bytes).indexOf(APPIMAGE_SQUASHFS_MAGIC)
    if (offset > 0) return offset
    throw new Error('Could not determine AppImage runtime offset.')
  } finally {
    fsSync.closeSync(fd)
  }
}

async function resolveMksquashfsCandidates(appDir, fsPromises = fs) {
  const candidates = ['mksquashfs']
  const bundled = join(appDir, 'usr', 'bin', 'mksquashfs')
  if (await canAccess(bundled, constants.X_OK, fsPromises)) candidates.push(bundled)
  return candidates
}

async function copyAppImageWrapperFiles(srcAppDir, destAppDir, fsPromises = fs) {
  const files = ['AppRun', 'freecode.desktop', 'freecode.png', '.DirIcon']
  for (const name of files) {
    const src = join(srcAppDir, name)
    if (!await canAccess(src, constants.F_OK, fsPromises)) continue
    const dest = join(destAppDir, name)
    const stat = await fsPromises.lstat(src)
    if (stat.isSymbolicLink()) {
      const target = await fsPromises.readlink(src)
      await fsPromises.rm(dest, { force: true }).catch(() => {})
      await fsPromises.symlink(target, dest)
    } else {
      await fsPromises.copyFile(src, dest)
      if (name === 'AppRun') await fsPromises.chmod(dest, 0o755)
    }
  }

  // Keep bundled mksquashfs (if shipped inside the AppImage).
  const srcMksquashfs = join(srcAppDir, 'usr', 'bin', 'mksquashfs')
  if (await canAccess(srcMksquashfs, constants.X_OK, fsPromises)) {
    const destBinDir = join(destAppDir, 'usr', 'bin')
    await fsPromises.mkdir(destBinDir, { recursive: true, mode: 0o755 })
    const destMksquashfs = join(destBinDir, 'mksquashfs')
    await fsPromises.copyFile(srcMksquashfs, destMksquashfs)
    await fsPromises.chmod(destMksquashfs, 0o755)
  }

  // Keep the self-update patcher so subsequent releases stay self-updating.
  const srcPatcher = join(srcAppDir, 'resources', 'app', 'desktop', 'patch-linux-updater.cjs')
  if (await canAccess(srcPatcher, constants.F_OK, fsPromises)) {
    const destPatcher = join(destAppDir, 'resources', 'app', 'desktop', 'patch-linux-updater.cjs')
    await fsPromises.copyFile(srcPatcher, destPatcher)
    const targetUpdater = join(destAppDir, 'resources', 'app', 'desktop', 'linux-updater.cjs')
    require(srcPatcher).patchLinuxUpdaterFile(targetUpdater)
  }
}

async function verifyAppImageBinary(execPath, fsPromises = fs) {
  if (!execPath || !isAbsolute(execPath)) throw new Error('Invalid AppImage restart target.')
  const stat = await fsPromises.lstat(execPath).catch(() => undefined)
  if (!stat || stat.isSymbolicLink() || !stat.isFile())
    throw new Error('The updated AppImage is no longer a valid file.')
  if (!await canAccess(execPath, constants.X_OK, fsPromises))
    throw new Error('The updated AppImage is not executable.')
  const handle = await fsPromises.open(execPath, 'r')
  try {
    const magic = Buffer.alloc(4)
    const { bytesRead } = await handle.read(magic, 0, 4, 0)
    if (bytesRead < 4 || magic[0] !== 0x7f || magic[1] !== 0x45 || magic[2] !== 0x4c || magic[3] !== 0x46)
      throw new Error('The updated AppImage does not contain a valid ELF header.')
  } finally {
    await handle.close()
  }
}

async function installAppImageUpdate({
  install,
  file,
  version,
  buildNumber,
  env = process.env,
  execFile = execFileDefault,
  fsPromises = fs,
  fsSync = fsSyncDefault,
}) {
  const appImagePath = install.appImagePath || resolveAppImagePath(env)
  if (!appImagePath) throw new Error('AppImage path could not be determined.')

  const appDir = env.FREECODE_APPDIR || env.APPDIR || install.installDirectory
  const appImageDir = dirname(appImagePath)
  const stageDir = await fsPromises.mkdtemp(join(appImageDir, '.freecode-appimage-update-'))
  const nextSquashfs = join(stageDir, 'next.squashfs')
  const nextAppImage = join(appImageDir, \`.freecode-update-\${randomUUID().slice(0, 8)}.AppImage\`)

  try {
    const extracted = await extractAndVerifyTarball(file, stageDir, version, buildNumber, { execFile, fsPromises })
    await copyAppImageWrapperFiles(appDir, extracted, fsPromises)

    // Prefer system mksquashfs (best glibc compatibility), falling back to a
    // bundled copy inside the AppImage when squashfs-tools is not installed.
    let mksquashfsError
    for (const candidate of await resolveMksquashfsCandidates(appDir, fsPromises)) {
      try {
        await execFile(candidate, [extracted, nextSquashfs, '-root-owned', '-noappend', '-comp', 'zstd', '-Xcompression-level', '12'], {
          timeout: INSTALL_TIMEOUT,
          maxBuffer: 4 * 1024 * 1024,
        })
        mksquashfsError = undefined
        break
      } catch (error) {
        mksquashfsError = error
        if (error?.code !== 'ENOENT') {
          try {
            await execFile(candidate, [extracted, nextSquashfs, '-root-owned', '-noappend', '-comp', 'gzip'], {
              timeout: INSTALL_TIMEOUT,
              maxBuffer: 4 * 1024 * 1024,
            })
            mksquashfsError = undefined
            break
          } catch (gzipError) {
            mksquashfsError = gzipError
          }
        }
      }
    }
    if (mksquashfsError) throw mksquashfsError

    const runtimeSize = getAppImageRuntimeSizeSync(appImagePath, fsSync)
    const runtimeHeader = Buffer.alloc(runtimeSize)
    const inFd = fsSync.openSync(appImagePath, 'r')
    try {
      const read = fsSync.readSync(inFd, runtimeHeader, 0, runtimeSize, 0)
      if (read !== runtimeSize) throw new Error('Could not read the full AppImage runtime header.')
    } finally {
      fsSync.closeSync(inFd)
    }

    const outHandle = await fsPromises.open(nextAppImage, 'w', 0o755)
    try {
      await outHandle.write(runtimeHeader, 0, runtimeSize, 0)
      const sqHandle = await fsPromises.open(nextSquashfs, 'r')
      try {
        const buf = Buffer.alloc(1024 * 1024)
        let position = runtimeSize
        while (true) {
          const { bytesRead } = await sqHandle.read(buf, 0, buf.length, null)
          if (bytesRead === 0) break
          await outHandle.write(buf, 0, bytesRead, position)
          position += bytesRead
        }
      } finally {
        await sqHandle.close()
      }
      await outHandle.sync()
    } finally {
      await outHandle.close()
    }

    await verifyAppImageBinary(nextAppImage, fsPromises)
    await fsPromises.chmod(nextAppImage, 0o755)
    await fsPromises.rename(nextAppImage, appImagePath)

    return {
      execPath: appImagePath,
      env: {
        APPIMAGE: appImagePath,
        FREECODE_APPIMAGE_PATH: appImagePath,
      },
    }
  } catch (error) {
    await fsPromises.rm(nextAppImage, { force: true }).catch(() => {})
    throw error
  } finally {
    await fsPromises.rm(stageDir, { recursive: true, force: true }).catch(() => {})
  }
}
`

function replaceExact(source, search, replacement, label) {
  if (!source.includes(search)) {
    throw new Error(`Could not find expected anchor for ${label} in linux-updater.cjs`)
  }
  const occurrences = source.split(search).length - 1
  if (occurrences !== 1) {
    throw new Error(`Expected exactly 1 occurrence of ${label} in linux-updater.cjs, found ${occurrences}`)
  }
  return source.replace(search, replacement)
}

function patchLinuxUpdaterSource(source) {
  if (source.includes(PATCH_MARKER)) {
    return { source, changed: false }
  }

  let next = source

  // 1. Inject AppImage self-update helpers right after MAX_FAILED_BUILDS.
  next = replaceExact(
    next,
    'const MAX_FAILED_BUILDS = 32',
    `const MAX_FAILED_BUILDS = 32\n${APPIMAGE_HELPER}`,
    'MAX_FAILED_BUILDS anchor',
  )

  // 2. Enable in-place AppImage updates in detectLinuxInstall instead of returning manual.
  next = replaceExact(
    next,
    `  if (
    !runtimeRoot ||
    env.FLATPAK_ID ||
    await canAccess('/.flatpak-info', constants.F_OK, fsPromises) ||
    (env.SNAP && realExecutable.startsWith('/snap/')) ||
    env.APPIMAGE ||
    realExecutable.startsWith('/nix/store/')
  ) {
    return { kind: 'manual', canInstall: false, installDirectory, realExecutable }
  }`,
    `  const appImagePath = resolveAppImagePath(env)
  if (
    env.FLATPAK_ID ||
    await canAccess('/.flatpak-info', constants.F_OK, fsPromises) ||
    (env.SNAP && realExecutable.startsWith('/snap/')) ||
    realExecutable.startsWith('/nix/store/')
  ) {
    return { kind: 'manual', canInstall: false, installDirectory, realExecutable }
  }

  if (appImagePath) {
    const writable = await canAccess(appImagePath, constants.W_OK, fsPromises)
    const dirWritable = await canAccess(dirname(appImagePath), constants.W_OK, fsPromises)
    if (!writable || !dirWritable) {
      return { kind: 'manual', canInstall: false, installDirectory, realExecutable }
    }
    return {
      kind: 'appimage',
      canInstall: true,
      assetKind: 'tar.gz',
      runningFromOverlay: false,
      installDirectory,
      realExecutable,
      appImagePath,
    }
  }

  if (!runtimeRoot) {
    return { kind: 'manual', canInstall: false, installDirectory, realExecutable }
  }`,
    'detectLinuxInstall APPIMAGE branch',
  )

  // 3. Support verifying the AppImage binary itself as the restart target.
  next = replaceExact(
    next,
    `async function verifyLinuxRestartTarget(
  execPath,
  expectedVersion,
  expectedBuildNumber,
  { fsPromises = fs, runtimeDir, uid } = {},
) {
  if (!execPath || !isAbsolute(execPath)) throw new Error('Invalid restart target.')`,
    `async function verifyLinuxRestartTarget(
  execPath,
  expectedVersion,
  expectedBuildNumber,
  { fsPromises = fs, runtimeDir, uid } = {},
) {
  if (!execPath || !isAbsolute(execPath)) throw new Error('Invalid restart target.')

  const activeAppImage = resolveAppImagePath(process.env)
  if (!runtimeDir && ((activeAppImage && execPath === activeAppImage) || execPath.endsWith('.AppImage'))) {
    await verifyAppImageBinary(execPath, fsPromises)
    return
  }`,
    'verifyLinuxRestartTarget AppImage branch',
  )

  // 4. Route installLinuxUpdate to in-place AppImage rebuild when install.kind === 'appimage'.
  next = replaceExact(
    next,
    `  const expectedUid = currentUid(uid)
  const { dataHome, runtimeRoot, runtimeDir, systemExec } = install`,
    `  if (install?.kind === 'appimage') {
    return installAppImageUpdate({ install, file, version, buildNumber, env, execFile, fsPromises, fsSync })
  }

  const expectedUid = currentUid(uid)
  const { dataHome, runtimeRoot, runtimeDir, systemExec } = install`,
    'installLinuxUpdate AppImage dispatch',
  )

  return { source: next, changed: true }
}

function patchLinuxUpdaterFile(filePath) {
  const original = fs.readFileSync(filePath, 'utf8')
  const { source, changed } = patchLinuxUpdaterSource(original)
  if (changed) {
    fs.writeFileSync(filePath, source, 'utf8')
  }
  return { changed }
}

if (require.main === module) {
  const target = process.argv[2]
  if (!target) {
    console.error('Usage: node patch-linux-updater.cjs <path/to/linux-updater.cjs>')
    process.exit(1)
  }
  const resolved = path.resolve(target)
  const { changed } = patchLinuxUpdaterFile(resolved)
  console.log(changed ? `Patched AppImage self-updater in ${resolved}` : `Already patched: ${resolved}`)
}

module.exports = {
  PATCH_MARKER,
  patchLinuxUpdaterFile,
  patchLinuxUpdaterSource,
}
