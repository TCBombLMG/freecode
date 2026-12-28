#!/usr/bin/env node
'use strict'
// Patches freecode linux-updater for AppImage in-place self-update.
// Supports loose layout (resources/app/desktop/) and ASAR layout (resources/app.asar, 2042+ minified).
// Strategy: append a self-contained wrapper overriding exported detect/install/verify functions.
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const PATCH_MARKER = '// [FREECODE_APPIMAGE_SELF_UPDATE_PATCH]'
const UPDATER_ENTRY = 'desktop/linux-updater.cjs'
const PATCHER_ENTRY = 'desktop/patch-linux-updater.cjs'
const RUNTIME_PATCH = `
${PATCH_MARKER}
;(function () {
  var fsSync = require('node:fs')
  var fsp = fsSync.promises
  var pathMod = require('node:path')
  var childProcess = require('node:child_process')
  var util = require('node:util')
  var cryptoMod = require('node:crypto')
  var execFileAsync = util.promisify(childProcess.execFile)
  var constants = fsSync.constants
  var join = pathMod.join
  var dirname = pathMod.dirname
  var INSTALL_TIMEOUT = 600000
  var PATCHER_REL = 'desktop/patch-linux-updater.cjs'
  function resolveAppImagePath(env) {
    env = env || process.env
    var candidate = env.APPIMAGE || env.FREECODE_APPIMAGE_PATH
    return candidate && pathMod.isAbsolute(candidate) ? candidate : undefined
  }
  async function canAccess(p, mode) { try { await fsp.access(p, mode); return true } catch (e) { return false } }
  var APPIMAGE_SQUASHFS_MAGIC = Buffer.from([0x68, 0x73, 0x71, 0x73])
  function getAppImageRuntimeSizeSync(appImagePath) {
    var fd = fsSync.openSync(appImagePath, 'r')
    try {
      var header = Buffer.alloc(64)
      var read = fsSync.readSync(fd, header, 0, 64, 0)
      if (read < 64 || header[0] !== 0x7f || header[1] !== 0x45 || header[2] !== 0x4c || header[3] !== 0x46) throw new Error('Current AppImage does not have a valid ELF header.')
      var is64 = header[4] === 2
      var isLE = header[5] === 1
      if (is64 && isLE) {
        var size = Number(header.readBigUInt64LE(40)) + header.readUInt16LE(58) * header.readUInt16LE(60)
        if (Number.isSafeInteger(size) && size > 0) {
          var probe = Buffer.alloc(4)
          var probeRead = fsSync.readSync(fd, probe, 0, 4, size)
          if (probeRead === 4 && probe.equals(APPIMAGE_SQUASHFS_MAGIC)) return size
        }
      }
      var maxScan = 2 * 1024 * 1024
      var chunk = Buffer.alloc(maxScan)
      var bytes = fsSync.readSync(fd, chunk, 0, maxScan, 0)
      var offset = chunk.subarray(0, bytes).indexOf(APPIMAGE_SQUASHFS_MAGIC)
      if (offset > 0) return offset
      throw new Error('Could not determine AppImage runtime offset.')
    } finally { fsSync.closeSync(fd) }
  }
  function readFileBufferRawSync(filePath) {
    var prev = process.noAsar
    process.noAsar = true
    try { return fsSync.readFileSync(filePath) } finally { process.noAsar = prev }
  }
  function readAsarEntryBuffer(asarPath, entryPath) {
    var buf = readFileBufferRawSync(asarPath)
    var headerPickleSize = buf.readUInt32LE(4)
    var jsonLen = buf.readUInt32LE(12)
    var header = JSON.parse(buf.toString('utf8', 16, 16 + jsonLen))
    var dataStart = 8 + headerPickleSize
    var node = header
    var parts = entryPath.split('/')
    for (var i = 0; i < parts.length; i++) {
      if (!node || !node.files || !node.files[parts[i]]) return undefined
      node = node.files[parts[i]]
    }
    if (node.unpacked || node.offset === undefined) return undefined
    var start = dataStart + Number(node.offset)
    return buf.subarray(start, start + node.size)
  }
  function loadPatcher(appDir) {
    try { var mod = require('./patch-linux-updater.cjs'); if (mod && mod.patchExtractedAppDir) return { mod: mod, source: undefined } } catch (e) {}
    var texts = []
    try { texts.push(fsSync.readFileSync(join(__dirname, 'patch-linux-updater.cjs'), 'utf8')) } catch (e) {}
    if (appDir) { try { var entry = readAsarEntryBuffer(join(appDir, 'resources', 'app.asar'), PATCHER_REL); if (entry) texts.push(entry.toString('utf8')) } catch (e) {} }
    for (var i = 0; i < texts.length; i++) {
      try {
        var shimModule = { exports: {} }
        var shimSource = texts[i]
        if (shimSource.slice(0, 2) === '#!') {
          var nl = shimSource.indexOf(String.fromCharCode(10))
          shimSource = nl >= 0 ? shimSource.slice(nl + 1) : ''
        }
        var fn = new Function('module', 'exports', 'require', '__filename', '__dirname', shimSource)
        fn(shimModule, shimModule.exports, require, join(__dirname, 'patch-linux-updater.cjs'), __dirname)
        if (shimModule.exports && shimModule.exports.patchExtractedAppDir) return { mod: shimModule.exports, source: texts[i] }
      } catch (e) {}
    }
    throw new Error('AppImage self-update patcher could not be loaded.')
  }
  function readExtractedBuild(extracted) {
    try {
      var data = JSON.parse(fsSync.readFileSync(join(extracted, 'resources', 'app', 'package.json'), 'utf8'))
      if (data && data.version && Number.isSafeInteger(data.updateBuild)) return { version: String(data.version), buildNumber: data.updateBuild }
    } catch (e) {}
    var entry = readAsarEntryBuffer(join(extracted, 'resources', 'app.asar'), 'package.json')
    if (entry) { var parsed = JSON.parse(entry.toString('utf8')); if (parsed && parsed.version && Number.isSafeInteger(parsed.updateBuild)) return { version: String(parsed.version), buildNumber: parsed.updateBuild } }
    return undefined
  }
  async function copyWrapperFiles(srcAppDir, destAppDir) {
    var files = ['AppRun', 'freecode.desktop', 'freecode.png', '.DirIcon']
    for (var i = 0; i < files.length; i++) {
      var name = files[i]
      var src = join(srcAppDir, name)
      if (!await canAccess(src, constants.F_OK)) continue
      var dest = join(destAppDir, name)
      var stat = await fsp.lstat(src)
      if (stat.isSymbolicLink()) {
        var target = await fsp.readlink(src)
        await fsp.rm(dest, { force: true }).catch(function () {})
        await fsp.symlink(target, dest)
      } else {
        await fsp.copyFile(src, dest)
        if (name === 'AppRun') await fsp.chmod(dest, 0o755)
      }
    }
    var srcMksq = join(srcAppDir, 'usr', 'bin', 'mksquashfs')
    if (await canAccess(srcMksq, constants.X_OK)) {
      var destBin = join(destAppDir, 'usr', 'bin')
      await fsp.mkdir(destBin, { recursive: true, mode: 0o755 })
      var destMksq = join(destBin, 'mksquashfs')
      await fsp.copyFile(srcMksq, destMksq)
      await fsp.chmod(destMksq, 0o755)
    }
  }
  async function verifyAppImageBinary(execPath) {
    if (!execPath || !pathMod.isAbsolute(execPath)) throw new Error('Invalid AppImage restart target.')
    var stat = await fsp.lstat(execPath).catch(function () { return undefined })
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) throw new Error('The updated AppImage is no longer a valid file.')
    if (!await canAccess(execPath, constants.X_OK)) throw new Error('The updated AppImage is not executable.')
    var handle = await fsp.open(execPath, 'r')
    try {
      var magic = Buffer.alloc(4)
      var result = await handle.read(magic, 0, 4, 0)
      if (result.bytesRead < 4 || magic[0] !== 0x7f || magic[1] !== 0x45 || magic[2] !== 0x4c || magic[3] !== 0x46) throw new Error('The updated AppImage does not contain a valid ELF header.')
    } finally { await handle.close() }
  }
  async function installAppImageUpdate(args) {
    var install = args.install || {}
    var file = args.file
    var version = args.version
    var buildNumber = args.buildNumber
    var env = args.env || process.env
    var appImagePath = install.appImagePath || resolveAppImagePath(env)
    if (!appImagePath) throw new Error('AppImage path could not be determined.')
    var appDir = env.FREECODE_APPDIR || env.APPDIR || install.installDirectory
    if (!appDir) throw new Error('AppImage AppDir could not be determined.')
    var appImageDir = dirname(appImagePath)
    var stageDir = await fsp.mkdtemp(join(appImageDir, '.freecode-appimage-update-'))
    var nextSquashfs = join(stageDir, 'next.squashfs')
    var nextAppImage = join(appImageDir, '.freecode-update-' + cryptoMod.randomUUID().slice(0, 8) + '.AppImage')
    try {
      await execFileAsync('tar', ['-xzf', file, '--no-same-owner', '-C', stageDir], { timeout: INSTALL_TIMEOUT, maxBuffer: 4 * 1024 * 1024 })
      var extracted = join(stageDir, 'freecode')
      var extractedStat = await fsp.lstat(extracted).catch(function () { return undefined })
      if (!extractedStat || extractedStat.isSymbolicLink() || !extractedStat.isDirectory()) throw new Error('Extracted update directory is invalid.')
      var extractedBinary = join(extracted, 'freecode')
      var binaryStat = await fsp.lstat(extractedBinary).catch(function () { return undefined })
      if (!binaryStat || binaryStat.isSymbolicLink() || !binaryStat.isFile()) throw new Error('Extracted update executable must be a regular file.')
      if (!await canAccess(extractedBinary, constants.X_OK)) throw new Error('Extracted update is missing the Freecode executable.')
      var extractedBuild = readExtractedBuild(extracted)
      if (!extractedBuild || extractedBuild.version !== version || extractedBuild.buildNumber !== buildNumber) throw new Error('Extracted update metadata does not match the signed release.')
      var loaded = loadPatcher(appDir)
      loaded.mod.patchExtractedAppDir(extracted, loaded.source)
      await copyWrapperFiles(appDir, extracted)
      var candidates = ['mksquashfs']
      var bundled = join(appDir, 'usr', 'bin', 'mksquashfs')
      if (await canAccess(bundled, constants.X_OK)) candidates.push(bundled)
      var mksquashfsError
      for (var c = 0; c < candidates.length; c++) {
        try {
          await execFileAsync(candidates[c], [extracted, nextSquashfs, '-root-owned', '-noappend', '-comp', 'zstd', '-Xcompression-level', '12'], { timeout: INSTALL_TIMEOUT, maxBuffer: 4 * 1024 * 1024 })
          mksquashfsError = undefined
          break
        } catch (error) {
          mksquashfsError = error
          if (error && error.code !== 'ENOENT') {
            try {
              await execFileAsync(candidates[c], [extracted, nextSquashfs, '-root-owned', '-noappend', '-comp', 'gzip'], { timeout: INSTALL_TIMEOUT, maxBuffer: 4 * 1024 * 1024 })
              mksquashfsError = undefined
              break
            } catch (gzipError) { mksquashfsError = gzipError }
          }
        }
      }
      if (mksquashfsError) throw mksquashfsError
      var runtimeSize = getAppImageRuntimeSizeSync(appImagePath)
      var runtimeHeader = Buffer.alloc(runtimeSize)
      var inFd = fsSync.openSync(appImagePath, 'r')
      try {
        var read = fsSync.readSync(inFd, runtimeHeader, 0, runtimeSize, 0)
        if (read !== runtimeSize) throw new Error('Could not read the full AppImage runtime header.')
      } finally { fsSync.closeSync(inFd) }
      var outHandle = await fsp.open(nextAppImage, 'w', 0o755)
      try {
        await outHandle.write(runtimeHeader, 0, runtimeSize, 0)
        var sqHandle = await fsp.open(nextSquashfs, 'r')
        try {
          var buf = Buffer.alloc(1024 * 1024)
          var position = runtimeSize
          while (true) {
            var chunkRead = await sqHandle.read(buf, 0, buf.length, null)
            if (chunkRead.bytesRead === 0) break
            await outHandle.write(buf, 0, chunkRead.bytesRead, position)
            position += chunkRead.bytesRead
          }
        } finally { await sqHandle.close() }
        await outHandle.sync()
      } finally { await outHandle.close() }
      await verifyAppImageBinary(nextAppImage)
      await fsp.chmod(nextAppImage, 0o755)
      await fsp.rename(nextAppImage, appImagePath)
      return { execPath: appImagePath, env: { APPIMAGE: appImagePath, FREECODE_APPIMAGE_PATH: appImagePath } }
    } catch (error) {
      await fsp.rm(nextAppImage, { force: true }).catch(function () {})
      throw error
    } finally {
      await fsp.rm(stageDir, { recursive: true, force: true }).catch(function () {})
    }
  }
  try {
    var originalDetect = module.exports.detectLinuxInstall
    var originalInstall = module.exports.installLinuxUpdate
    var originalVerify = module.exports.verifyLinuxRestartTarget
    if (typeof originalDetect === 'function') {
      module.exports.detectLinuxInstall = async function (opts) {
        opts = opts || {}
        var env = opts.env || process.env
        var appImagePath = resolveAppImagePath(env)
        if (!appImagePath) return originalDetect(opts)
        var executable = opts.executable || process.execPath
        var fsPromisesLocal = opts.fsPromises || fsp
        var realExecutable = executable
        try { realExecutable = await fsPromisesLocal.realpath(executable) } catch (e) {}
        var installDirectory = dirname(realExecutable)
        if (env.FLATPAK_ID || await canAccess('/.flatpak-info', constants.F_OK) || (env.SNAP && realExecutable.startsWith('/snap/')) || realExecutable.startsWith('/nix/store/')) {
          return { kind: 'manual', canInstall: false, installDirectory: installDirectory, realExecutable: realExecutable }
        }
        var writable = await canAccess(appImagePath, constants.W_OK)
        var dirWritable = await canAccess(dirname(appImagePath), constants.W_OK)
        if (!writable || !dirWritable) return { kind: 'manual', canInstall: false, installDirectory: installDirectory, realExecutable: realExecutable }
        return { kind: 'appimage', canInstall: true, assetKind: 'tar.gz', runningFromOverlay: false, installDirectory: installDirectory, realExecutable: realExecutable, appImagePath: appImagePath }
      }
    }
    if (typeof originalInstall === 'function') {
      module.exports.installLinuxUpdate = async function (args) {
        if (args && args.install && args.install.kind === 'appimage') return installAppImageUpdate(args)
        return originalInstall(args)
      }
    }
    if (typeof originalVerify === 'function') {
      module.exports.verifyLinuxRestartTarget = async function (execPath, expectedVersion, expectedBuildNumber, opts) {
        opts = opts || {}
        if (!execPath || !pathMod.isAbsolute(execPath)) throw new Error('Invalid restart target.')
        var activeAppImage = resolveAppImagePath(process.env)
        if (!opts.runtimeDir && ((activeAppImage && execPath === activeAppImage) || execPath.endsWith('.AppImage'))) { await verifyAppImageBinary(execPath); return }
        return originalVerify(execPath, expectedVersion, expectedBuildNumber, opts)
      }
    }
  } catch (patchError) {
    console.error('FreeCode AppImage self-update patch failed to load:', patchError)
  }
})()
`
function patchLinuxUpdaterSource(source) {
  if (source.includes(PATCH_MARKER)) return { source: source, changed: false }
  var separator = source.endsWith('\n') ? '' : '\n'
  return { source: source + separator + RUNTIME_PATCH, changed: true }
}
function patchLinuxUpdaterFile(filePath) {
  var original = fs.readFileSync(filePath, 'utf8')
  var result = patchLinuxUpdaterSource(original)
  if (result.changed) fs.writeFileSync(filePath, result.source, 'utf8')
  return { changed: result.changed }
}
function sha256Hex(buf) { return crypto.createHash('sha256').update(buf).digest('hex') }
function computeIntegrity(buf) {
  var BLOCK = 4194304
  var blocks = []
  for (var off = 0; off < buf.length; off += BLOCK) blocks.push(sha256Hex(buf.subarray(off, Math.min(off + BLOCK, buf.length))))
  if (blocks.length === 0) blocks.push(sha256Hex(Buffer.alloc(0)))
  return { algorithm: 'SHA256', hash: sha256Hex(buf), blockSize: BLOCK, blocks: blocks }
}
function parseAsar(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) throw new Error('Invalid ASAR archive.')
  var headerPickleSize = buf.readUInt32LE(4)
  var jsonLen = buf.readUInt32LE(12)
  var header = JSON.parse(buf.toString('utf8', 16, 16 + jsonLen))
  return { header: header, dataStart: 8 + headerPickleSize }
}
function flattenAsar(header) {
  var entries = []
  function walk(node, parts) {
    var files = node.files || {}
    Object.keys(files).forEach(function (name) {
      var child = files[name]
      var childParts = parts.concat([name])
      if (child.files) walk(child, childParts)
      else entries.push({ parts: childParts, rel: childParts.join('/'), node: child })
    })
  }
  walk(header, [])
  return entries
}
function findAsarNode(header, rel) {
  var node = header
  var parts = rel.split('/')
  for (var i = 0; i < parts.length; i++) {
    if (!node || !node.files || !node.files[parts[i]]) return undefined
    node = node.files[parts[i]]
  }
  return node
}
function ensureAsarNode(header, rel) {
  var node = header
  var parts = rel.split('/')
  for (var i = 0; i < parts.length; i++) {
    if (!node.files) node.files = {}
    if (!node.files[parts[i]]) node.files[parts[i]] = i === parts.length - 1 ? {} : { files: {} }
    node = node.files[parts[i]]
  }
  return node
}
function serializeAsar(header, contentsByRel) {
  var entries = flattenAsar(header)
  var packed = entries.filter(function (e) { return !e.node.unpacked }).sort(function (a, b) {
    var ao = a.node.offset === undefined ? Number.MAX_SAFE_INTEGER : Number(a.node.offset)
    var bo = b.node.offset === undefined ? Number.MAX_SAFE_INTEGER : Number(b.node.offset)
    return ao - bo
  })
  var offset = 0
  var chunks = []
  packed.forEach(function (entry) {
    var content = contentsByRel.get(entry.rel)
    if (!content) throw new Error('Missing ASAR entry content for ' + entry.rel)
    entry.node.offset = String(offset)
    entry.node.size = content.length
    entry.node.integrity = computeIntegrity(content)
    delete entry.node.unpacked
    chunks.push(content)
    offset += content.length
  })
  var jsonBuf = Buffer.from(JSON.stringify(header), 'utf8')
  var padLen = (4 - (jsonBuf.length % 4)) % 4
  var stringPickleSize = 4 + jsonBuf.length + padLen
  var headerPickleSize = 4 + stringPickleSize
  var prefix = Buffer.alloc(16)
  prefix.writeUInt32LE(4, 0)
  prefix.writeUInt32LE(headerPickleSize, 4)
  prefix.writeUInt32LE(stringPickleSize, 8)
  prefix.writeUInt32LE(jsonBuf.length, 12)
  return Buffer.concat([prefix, jsonBuf, Buffer.alloc(padLen)].concat(chunks))
}
function patchAppAsarBuffer(buf, patcherSource) {
  var parsed = parseAsar(buf)
  var header = parsed.header
  var dataStart = parsed.dataStart
  var entries = flattenAsar(header)
  var contents = new Map()
  entries.forEach(function (entry) {
    if (entry.node.unpacked) return
    var start = dataStart + Number(entry.node.offset)
    contents.set(entry.rel, Buffer.from(buf.subarray(start, start + entry.node.size)))
  })
  var updaterNode = findAsarNode(header, UPDATER_ENTRY)
  if (!updaterNode || updaterNode.unpacked) throw new Error('ASAR entry ' + UPDATER_ENTRY + ' not found or unpacked.')
  var updaterSource = contents.get(UPDATER_ENTRY).toString('utf8')
  var patched = patchLinuxUpdaterSource(updaterSource)
  var patcherChanged = false
  var existingPatcher = contents.get(PATCHER_ENTRY)
  var patcherBuf = Buffer.from(patcherSource, 'utf8')
  if (!existingPatcher || !existingPatcher.equals(patcherBuf)) {
    ensureAsarNode(header, PATCHER_ENTRY)
    contents.set(PATCHER_ENTRY, patcherBuf)
    patcherChanged = true
  }
  if (patched.changed) contents.set(UPDATER_ENTRY, Buffer.from(patched.source, 'utf8'))
  if (!patched.changed && !patcherChanged) return { buffer: buf, changed: false }
  return { buffer: serializeAsar(header, contents), changed: true }
}
function readFileBufferRaw(filePath) {
  var prev = process.noAsar
  process.noAsar = true
  try { return fs.readFileSync(filePath) } finally { process.noAsar = prev }
}
function writeFileBufferRaw(filePath, buf) {
  var prev = process.noAsar
  process.noAsar = true
  try { fs.writeFileSync(filePath, buf) } finally { process.noAsar = prev }
}
function patchAppAsarFile(asarPath, patcherSource) {
  var source = patcherSource || fs.readFileSync(__filename, 'utf8')
  var original = readFileBufferRaw(asarPath)
  var result = patchAppAsarBuffer(original, source)
  if (result.changed) writeFileBufferRaw(asarPath, result.buffer)
  return { changed: result.changed }
}
function readAsarEntry(asarPath, entryPath) {
  var buf = readFileBufferRaw(asarPath)
  var parsed = parseAsar(buf)
  var node = findAsarNode(parsed.header, entryPath)
  if (!node || node.unpacked || node.offset === undefined) return undefined
  var start = parsed.dataStart + Number(node.offset)
  return buf.subarray(start, start + node.size)
}
function patchExtractedAppDir(dir, patcherSource) {
  var source = patcherSource || fs.readFileSync(__filename, 'utf8')
  var looseUpdater = path.join(dir, 'resources', 'app', 'desktop', 'linux-updater.cjs')
  var asarPath = path.join(dir, 'resources', 'app.asar')
  if (fs.existsSync(looseUpdater)) {
    var patcherDest = path.join(dir, 'resources', 'app', 'desktop', 'patch-linux-updater.cjs')
    fs.mkdirSync(path.dirname(patcherDest), { recursive: true })
    fs.writeFileSync(patcherDest, source, 'utf8')
    return patchLinuxUpdaterFile(looseUpdater)
  }
  if (fs.existsSync(asarPath)) return patchAppAsarFile(asarPath, source)
  throw new Error('Extracted update has neither loose desktop files nor app.asar.')
}
if (require.main === module) {
  var target = process.argv[2]
  if (!target) { console.error('Usage: node patch-linux-updater.cjs <path/to/linux-updater.cjs|path/to/app.asar>'); process.exit(1) }
  var resolved = path.resolve(target)
  var result = resolved.endsWith('.asar') ? patchAppAsarFile(resolved) : patchLinuxUpdaterFile(resolved)
  console.log(result.changed ? 'Patched AppImage self-updater in ' + resolved : 'Already patched: ' + resolved)
}
module.exports = {
  PATCH_MARKER: PATCH_MARKER,
  UPDATER_ENTRY: UPDATER_ENTRY,
  PATCHER_ENTRY: PATCHER_ENTRY,
  patchLinuxUpdaterSource: patchLinuxUpdaterSource,
  patchLinuxUpdaterFile: patchLinuxUpdaterFile,
  patchAppAsarBuffer: patchAppAsarBuffer,
  patchAppAsarFile: patchAppAsarFile,
  patchExtractedAppDir: patchExtractedAppDir,
  readAsarEntry: readAsarEntry,
  parseAsar: parseAsar,
}