#!/usr/bin/env node
/**
 * Precompiled closed-source TinadecDenv bundle synchronizer & integrity verifier.
 *
 * Keeps TinadecOffice strictly decoupled from TinadecDenv source code:
 * - `--from-dir <dir>` copies a precompiled Denv web dist (+ optional daemon binary)
 *   into `--out-dir` (default `apps/desktop/resources/denv`) and writes
 *   `denv-bundle.manifest.json` with per-file SHA256 checksums + canonical bundle digest.
 * - `--from-url <url>` downloads an archive (`.tar.gz`, `.tgz`, `.zip`), verifies
 *   optional `--expected-sha256` before extraction, validates contents, and writes the
 *   verified bundle + manifest.
 * - `--verify <dir>` verifies an existing bundle directory against its manifest SHA256s.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MANIFEST_FILENAME = 'denv-bundle.manifest.json';
const SHA256_RE = /^[a-f0-9]{64}$/i;
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_OUT_DIR = resolve(SCRIPT_DIR, '..', 'apps', 'desktop', 'resources', 'denv');

export function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function sha256File(filePath) {
  return sha256Buffer(readFileSync(filePath));
}

export function computeBundleDigest(fileHashes) {
  const entries = Object.entries(fileHashes)
    .map(([rel, hash]) => [rel.replace(/\\/g, '/'), String(hash).toLowerCase()])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const payload = entries.map(([rel, hash]) => `${rel}:${hash}\n`).join('');
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

function normalizeRelPosixPath(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('\0')) return null;
  const slashed = trimmed.replace(/\\/g, '/');
  if (slashed.startsWith('/') || /^[a-zA-Z]:/.test(slashed)) return null;
  const parts = slashed.split('/').filter((segment) => segment.length > 0 && segment !== '.');
  if (parts.length === 0) return null;
  for (const segment of parts) {
    if (segment === '..') return null;
  }
  return parts.join('/');
}

function resolveInsideDir(rootDir, relPath) {
  const normalized = normalizeRelPosixPath(relPath);
  if (!normalized) return null;
  const root = resolve(rootDir);
  const target = resolve(root, ...normalized.split('/'));
  if (target !== root && !target.startsWith(root + (process.platform === 'win32' ? '\\' : '/'))) {
    // Also check with path.sep in case of platform normalization.
    const sep = root.includes('\\') ? '\\' : '/';
    if (!target.startsWith(root + sep)) return null;
  }
  return { normalized, target };
}

function normalizeManifestFiles(filesField) {
  if (!filesField) return null;
  const normalized = {};
  if (Array.isArray(filesField)) {
    for (const entry of filesField) {
      if (!entry || typeof entry !== 'object') return null;
      const rel = normalizeRelPosixPath(entry.path);
      const digest = typeof entry.sha256 === 'string' ? entry.sha256.trim().toLowerCase() : '';
      if (!rel || !SHA256_RE.test(digest)) return null;
      normalized[rel] = digest;
    }
    return Object.keys(normalized).length > 0 ? normalized : null;
  }
  if (typeof filesField === 'object') {
    for (const [rawRel, rawHash] of Object.entries(filesField)) {
      const rel = normalizeRelPosixPath(rawRel);
      const digest = typeof rawHash === 'string' ? rawHash.trim().toLowerCase() : '';
      if (!rel || !SHA256_RE.test(digest)) return null;
      normalized[rel] = digest;
    }
    return Object.keys(normalized).length > 0 ? normalized : null;
  }
  return null;
}

function copyDirectoryRecursive(srcDir, destDir, { excludeNames = new Set() } = {}) {
  mkdirSync(destDir, { recursive: true });
  const entries = readdirSync(srcDir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    if (excludeNames.has(entry.name)) continue;
    const srcPath = join(srcDir, entry.name);
    const destPath = join(destDir, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Refusing to bundle symbolic link: ${srcPath}`);
    }
    if (entry.isDirectory()) {
      copyDirectoryRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      copyFileSync(srcPath, destPath);
    }
  }
}

function collectBundleFiles(rootDir, { excludeNames = new Set([MANIFEST_FILENAME]) } = {}) {
  const results = {};
  const walk = (absDir, relPrefix) => {
    const entries = readdirSync(absDir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (!relPrefix && excludeNames.has(entry.name)) continue;
      const absChild = join(absDir, entry.name);
      const relChild = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        throw new Error(`Unexpected symbolic link in bundle output: ${relChild}`);
      }
      if (entry.isDirectory()) {
        walk(absChild, relChild);
      } else if (entry.isFile()) {
        results[relChild] = sha256File(absChild);
      }
    }
  };
  walk(resolve(rootDir), '');
  return results;
}

function detectSourceLayout(fromDir, explicitDaemonPath = null) {
  const root = resolve(fromDir);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`Source directory does not exist: ${root}`);
  }

  let existingManifest = null;
  const manifestCandidate = join(root, MANIFEST_FILENAME);
  if (existsSync(manifestCandidate) && statSync(manifestCandidate).isFile()) {
    try {
      existingManifest = JSON.parse(readFileSync(manifestCandidate, 'utf8'));
    } catch {
      existingManifest = null;
    }
  }

  let sourceWebDir = null;
  let rootIsWebDir = false;
  if (existingManifest?.webDir) {
    const resolved = resolveInsideDir(root, existingManifest.webDir);
    if (resolved && existsSync(join(resolved.target, 'index.html'))) {
      sourceWebDir = resolved.target;
    }
  }
  if (!sourceWebDir && existsSync(join(root, 'web', 'index.html'))) {
    sourceWebDir = join(root, 'web');
  } else if (!sourceWebDir && existsSync(join(root, 'dist', 'index.html'))) {
    sourceWebDir = join(root, 'dist');
  } else if (!sourceWebDir && existsSync(join(root, 'index.html'))) {
    sourceWebDir = root;
    rootIsWebDir = true;
  }

  if (!sourceWebDir) {
    throw new Error(
      `Could not find index.html in ${root} (checked web/index.html, dist/index.html, and index.html).`,
    );
  }

  let daemonSourcePath = null;
  let daemonRelOut = null;
  if (explicitDaemonPath) {
    const absDaemon = resolve(explicitDaemonPath);
    if (!existsSync(absDaemon) || !statSync(absDaemon).isFile()) {
      throw new Error(`Specified daemon binary does not exist: ${absDaemon}`);
    }
    daemonSourcePath = absDaemon;
    daemonRelOut = `bin/${basename(absDaemon)}`;
  } else if (existingManifest?.daemonBinary) {
    const resolved = resolveInsideDir(root, existingManifest.daemonBinary);
    if (resolved && existsSync(resolved.target) && statSync(resolved.target).isFile()) {
      daemonSourcePath = resolved.target;
      daemonRelOut = resolved.normalized;
    }
  } else {
    const daemonCandidates = [
      join(root, 'bin', 'denv-clientd.exe'),
      join(root, 'bin', 'denv-clientd'),
      join(root, 'denv-clientd.exe'),
      join(root, 'denv-clientd'),
    ];
    for (const candidate of daemonCandidates) {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        daemonSourcePath = candidate;
        daemonRelOut = `bin/${basename(candidate)}`;
        break;
      }
    }
  }

  let detectedVersion = existingManifest?.version;
  if (!detectedVersion && existsSync(join(root, 'package.json'))) {
    try {
      const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
      if (typeof pkg.version === 'string' && pkg.version.trim()) {
        detectedVersion = pkg.version.trim();
      }
    } catch {
      // Ignore invalid optional package.json.
    }
  }

  return {
    sourceWebDir,
    rootIsWebDir,
    daemonSourcePath,
    daemonRelOut,
    existingManifest,
    detectedVersion: detectedVersion || '0.0.0-local',
  };
}

function isWithinRealRoot(realRoot, realTarget) {
  const normalizedRoot = resolve(realRoot);
  const normalizedTarget = resolve(realTarget);
  const sep = process.platform === 'win32' ? '\\' : '/';
  const rootWithSep = normalizedRoot.endsWith(sep) ? normalizedRoot : `${normalizedRoot}${sep}`;
  if (process.platform === 'win32') {
    const lowerRoot = normalizedRoot.toLowerCase();
    const lowerPrefix = rootWithSep.toLowerCase();
    const lowerTarget = normalizedTarget.toLowerCase();
    return lowerTarget === lowerRoot || lowerTarget.startsWith(lowerPrefix);
  }
  return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(rootWithSep);
}

function verifyPathInsideRealRoot(rootDir, realRoot, relPosixPath, { expectType = null } = {}) {
  const resolved = resolveInsideDir(rootDir, relPosixPath);
  if (!resolved) {
    return { ok: false, kind: 'escape', message: `Path escapes bundle root: ${relPosixPath}` };
  }
  const segments = resolved.normalized.split('/');
  let cursor = resolve(rootDir);
  let lastStat = null;
  for (let i = 0; i < segments.length; i += 1) {
    cursor = join(cursor, segments[i]);
    let stat;
    try {
      stat = lstatSync(cursor);
    } catch {
      return { ok: false, kind: 'missing', message: `Bundled entry missing: ${resolved.normalized}` };
    }
    if (stat.isSymbolicLink()) {
      return { ok: false, kind: 'symlink', message: `Symbolic link or junction is not allowed: ${resolved.normalized}` };
    }
    const isLast = i === segments.length - 1;
    if (!isLast && !stat.isDirectory()) {
      return { ok: false, kind: 'invalid', message: `Non-directory segment in ${resolved.normalized}` };
    }
    lastStat = stat;
  }
  let realTarget;
  try {
    realTarget = realpathSync(cursor);
  } catch {
    return { ok: false, kind: 'missing', message: `Failed to resolve real path: ${resolved.normalized}` };
  }
  if (!isWithinRealRoot(realRoot, realTarget)) {
    return { ok: false, kind: 'escape', message: `Real path escapes bundle root: ${resolved.normalized}` };
  }
  if (expectType === 'dir' && !lastStat.isDirectory()) {
    return { ok: false, kind: 'type', message: `Expected directory: ${resolved.normalized}` };
  }
  if (expectType === 'file' && !lastStat.isFile()) {
    return { ok: false, kind: 'type', message: `Expected regular file: ${resolved.normalized}` };
  }
  return { ok: true, normalized: resolved.normalized, target: cursor, realTarget, stat: lastStat };
}

/**
 * Verify an existing precompiled Denv bundle directory against its `denv-bundle.manifest.json`.
 */
export function verifyDenvBundleDir(bundleDir) {
  const root = resolve(bundleDir);
  const manifestPath = join(root, MANIFEST_FILENAME);
  if (!existsSync(manifestPath)) {
    return { ok: false, reason: 'bundle_not_installed', message: `Manifest not found: ${manifestPath}` };
  }

  let realRoot;
  try {
    realRoot = realpathSync(root);
  } catch (error) {
    return { ok: false, reason: 'manifest_invalid', message: `Failed to resolve bundle root: ${error.message}` };
  }

  const manifestCheck = verifyPathInsideRealRoot(root, realRoot, MANIFEST_FILENAME, { expectType: 'file' });
  if (!manifestCheck.ok) {
    return { ok: false, reason: 'manifest_invalid', message: manifestCheck.message };
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestCheck.realTarget, 'utf8'));
  } catch (error) {
    return { ok: false, reason: 'manifest_invalid', message: `Invalid JSON in ${MANIFEST_FILENAME}: ${error.message}` };
  }

  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, reason: 'manifest_invalid', message: 'Manifest must be a JSON object.' };
  }
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) {
    return { ok: false, reason: 'manifest_invalid', message: 'Manifest missing version.' };
  }

  const webDirCheck = verifyPathInsideRealRoot(root, realRoot, manifest.webDir, { expectType: 'dir' });
  if (!webDirCheck.ok) {
    return { ok: false, reason: 'manifest_invalid', message: `Manifest webDir invalid or missing: ${webDirCheck.message}` };
  }
  const indexRel = `${webDirCheck.normalized}/index.html`;
  const indexCheck = verifyPathInsideRealRoot(root, realRoot, indexRel, { expectType: 'file' });
  if (!indexCheck.ok) {
    return { ok: false, reason: 'manifest_invalid', message: `Missing or invalid ${indexRel}: ${indexCheck.message}` };
  }

  let daemonCheck = null;
  if (manifest.daemonBinary !== undefined && manifest.daemonBinary !== null && manifest.daemonBinary !== '') {
    daemonCheck = verifyPathInsideRealRoot(root, realRoot, manifest.daemonBinary, { expectType: 'file' });
    if (!daemonCheck.ok) {
      return { ok: false, reason: 'manifest_invalid', message: `Declared daemonBinary invalid or missing: ${daemonCheck.message}` };
    }
  }

  const fileMap = normalizeManifestFiles(manifest.files);
  if (!fileMap) {
    return { ok: false, reason: 'manifest_invalid', message: 'Manifest files map is missing or invalid.' };
  }
  if (!Object.prototype.hasOwnProperty.call(fileMap, indexRel)) {
    return { ok: false, reason: 'manifest_invalid', message: `Manifest files must include ${indexRel}.` };
  }
  if (daemonCheck && !Object.prototype.hasOwnProperty.call(fileMap, daemonCheck.normalized)) {
    return { ok: false, reason: 'manifest_invalid', message: `Manifest files must include ${daemonCheck.normalized}.` };
  }

  for (const [rel, expectedHash] of Object.entries(fileMap)) {
    const fileCheck = verifyPathInsideRealRoot(root, realRoot, rel, { expectType: 'file' });
    if (!fileCheck.ok) {
      const reason = fileCheck.kind === 'escape' ? 'manifest_invalid' : 'checksum_mismatch';
      return { ok: false, reason, message: fileCheck.message };
    }
    const actualHash = sha256File(fileCheck.realTarget);
    if (actualHash !== expectedHash) {
      return {
        ok: false,
        reason: 'checksum_mismatch',
        message: `SHA256 mismatch for ${rel}: expected ${expectedHash}, got ${actualHash}`,
      };
    }
  }

  if (manifest.sha256 !== undefined && manifest.sha256 !== null && manifest.sha256 !== '') {
    if (typeof manifest.sha256 !== 'string' || !SHA256_RE.test(manifest.sha256.trim())) {
      return { ok: false, reason: 'manifest_invalid', message: 'Manifest sha256 is not a valid 64-char hex digest.' };
    }
    const expectedBundleHash = manifest.sha256.trim().toLowerCase();
    const actualBundleHash = computeBundleDigest(fileMap);
    if (actualBundleHash !== expectedBundleHash) {
      return {
        ok: false,
        reason: 'checksum_mismatch',
        message: `Bundle digest mismatch: expected ${expectedBundleHash}, got ${actualBundleHash}`,
      };
    }
  }

  return {
    ok: true,
    bundleDir: realRoot,
    manifestPath: manifestCheck.realTarget,
    version: manifest.version,
    platform: manifest.platform,
    arch: manifest.arch,
    webDir: webDirCheck.normalized,
    daemonBinary: daemonCheck ? daemonCheck.normalized : null,
    fileCount: Object.keys(fileMap).length,
    sha256: manifest.sha256 ?? computeBundleDigest(fileMap),
  };
}

/**
 * Copy a precompiled Denv web dist (+ optional daemon binary) into `outDir`
 * and generate a verified `denv-bundle.manifest.json`.
 */
export function syncDenvBundleFromDir({
  fromDir,
  outDir = DEFAULT_OUT_DIR,
  webDir = 'web',
  daemonPath = null,
  version = null,
  platform = null,
  arch = null,
  now = () => new Date().toISOString(),
} = {}) {
  const normalizedWebDir = normalizeRelPosixPath(webDir);
  if (!normalizedWebDir) {
    throw new Error(`Invalid webDir: ${webDir}`);
  }
  const layout = detectSourceLayout(fromDir, daemonPath);
  if (layout.existingManifest) {
    const sourceVerify = verifyDenvBundleDir(fromDir);
    if (!sourceVerify.ok) {
      throw new Error(`Source bundle manifest verification failed (${sourceVerify.reason}): ${sourceVerify.message}`);
    }
  }
  const resolvedOut = resolve(outDir);

  // Stage into a fresh temporary directory first so partial failures never corrupt outDir.
  const stagingRoot = mkdtempSync(join(tmpdir(), 'tinadec-denv-stage-'));
  try {
    const stagedWebDir = resolve(stagingRoot, ...normalizedWebDir.split('/'));
    const excludeFromRoot = layout.rootIsWebDir
      ? new Set([MANIFEST_FILENAME, 'bin', 'denv-clientd', 'denv-clientd.exe'])
      : new Set();
    copyDirectoryRecursive(layout.sourceWebDir, stagedWebDir, { excludeNames: excludeFromRoot });

    let daemonBinaryRel = null;
    if (layout.daemonSourcePath && layout.daemonRelOut) {
      const targetDaemon = resolveInsideDir(stagingRoot, layout.daemonRelOut);
      if (!targetDaemon) {
        throw new Error(`Invalid daemonBinary output path: ${layout.daemonRelOut}`);
      }
      mkdirSync(dirname(targetDaemon.target), { recursive: true });
      copyFileSync(layout.daemonSourcePath, targetDaemon.target);
      if (process.platform !== 'win32') {
        try {
          chmodSync(targetDaemon.target, 0o755);
        } catch {
          // Best-effort executable bit on POSIX.
        }
      }
      daemonBinaryRel = targetDaemon.normalized;
    }

    const files = collectBundleFiles(stagingRoot);
    const bundleSha256 = computeBundleDigest(files);
    const timestamp = now();
    const resolvedPlatform =
      (typeof platform === 'string' && platform.trim())
        ? platform.trim()
        : (typeof layout.existingManifest?.platform === 'string' && layout.existingManifest.platform.trim())
          ? layout.existingManifest.platform.trim()
          : process.platform;
    const resolvedArch =
      (typeof arch === 'string' && arch.trim())
        ? arch.trim()
        : (typeof layout.existingManifest?.arch === 'string' && layout.existingManifest.arch.trim())
          ? layout.existingManifest.arch.trim()
          : process.arch;
    const resolvedBuiltAt =
      (typeof layout.existingManifest?.builtAt === 'string' && layout.existingManifest.builtAt.trim())
        ? layout.existingManifest.builtAt.trim()
        : timestamp;
    const resolvedKind = daemonBinaryRel
      ? 'desktop-daemon'
      : (layout.existingManifest?.kind === 'desktop-daemon' ? 'web-wasm' : (layout.existingManifest?.kind || 'web-wasm'));
    const manifest = {
      schemaVersion: 1,
      version: (typeof version === 'string' && version.trim()) ? version.trim() : layout.detectedVersion,
      kind: resolvedKind,
      webDir: normalizedWebDir,
      daemonBinary: daemonBinaryRel,
      platform: resolvedPlatform,
      arch: resolvedArch,
      builtAt: resolvedBuiltAt,
      generatedAt: timestamp,
      files,
      sha256: bundleSha256,
    };
    writeFileSync(join(stagingRoot, MANIFEST_FILENAME), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    const preVerify = verifyDenvBundleDir(stagingRoot);
    if (!preVerify.ok) {
      throw new Error(`Staged bundle failed verification: ${preVerify.message}`);
    }

    rmSync(resolvedOut, { recursive: true, force: true });
    mkdirSync(dirname(resolvedOut), { recursive: true });
    copyDirectoryRecursive(stagingRoot, resolvedOut);

    const finalVerify = verifyDenvBundleDir(resolvedOut);
    if (!finalVerify.ok) {
      throw new Error(`Synced bundle failed verification: ${finalVerify.message}`);
    }
    return {
      ...finalVerify,
      manifest,
    };
  } finally {
    rmSync(stagingRoot, { recursive: true, force: true });
  }
}

function assertSafeTarArchive(archivePath) {
  const listRes = spawnSync('tar', ['-tf', archivePath], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (listRes.status !== 0) {
    throw new Error(`tar listing failed: ${listRes.stderr || listRes.error?.message || `exit ${listRes.status}`}`);
  }
  const names = (listRes.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const rawEntry of names) {
    if (rawEntry === '.' || rawEntry === './') continue;
    const cleaned = rawEntry.replace(/\\/g, '/').replace(/\/+$/, '');
    if (!cleaned || cleaned === '.') continue;
    if (cleaned.startsWith('/') || /^[a-zA-Z]:/.test(cleaned) || cleaned.includes('\0')) {
      throw new Error(`Refusing unsafe archive entry path: ${rawEntry}`);
    }
    const parts = cleaned.split('/').filter((s) => s.length > 0 && s !== '.');
    if (parts.some((segment) => segment === '..')) {
      throw new Error(`Refusing archive path traversal entry: ${rawEntry}`);
    }
  }

  const verboseRes = spawnSync('tar', ['-tvf', archivePath], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (verboseRes.status !== 0) {
    throw new Error(`tar verbose listing failed: ${verboseRes.stderr || verboseRes.error?.message || `exit ${verboseRes.status}`}`);
  }
  for (const line of (verboseRes.stdout || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const typeChar = trimmed[0];
    if (typeChar === 'l' || typeChar === 'h') {
      throw new Error(`Refusing symbolic/hard link entry in archive: ${trimmed}`);
    }
  }
}

function assertExtractedTreeSafe(extractDir) {
  const realExtractRoot = realpathSync(resolve(extractDir));
  const walk = (absDir) => {
    const entries = readdirSync(absDir, { withFileTypes: true });
    for (const entry of entries) {
      const child = join(absDir, entry.name);
      const stat = lstatSync(child);
      if (stat.isSymbolicLink()) {
        throw new Error(`Refusing symbolic link or junction extracted from archive: ${child}`);
      }
      const realChild = realpathSync(child);
      if (!isWithinRealRoot(realExtractRoot, realChild)) {
        throw new Error(`Extracted archive entry escapes staging root: ${child}`);
      }
      if (stat.isDirectory()) {
        walk(child);
      }
    }
  };
  walk(realExtractRoot);
}

function defaultExtractArchive(archivePath, extractDir) {
  mkdirSync(extractDir, { recursive: true });
  const lower = archivePath.toLowerCase();
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz') || lower.endsWith('.tar')) {
    assertSafeTarArchive(archivePath);
    const res = spawnSync('tar', ['-xf', archivePath, '-C', extractDir], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (res.status !== 0) {
      throw new Error(`tar extraction failed: ${res.stderr || res.error?.message || `exit ${res.status}`}`);
    }
    assertExtractedTreeSafe(extractDir);
    return;
  }
  if (lower.endsWith('.zip')) {
    // Modern Windows 10/11 and macOS ship bsdtar which lists & handles .zip natively.
    const tarList = spawnSync('tar', ['-tf', archivePath], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (tarList.status === 0) {
      assertSafeTarArchive(archivePath);
    }
    const tarAttempt = spawnSync('tar', ['-xf', archivePath, '-C', extractDir], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (tarAttempt.status === 0) {
      assertExtractedTreeSafe(extractDir);
      return;
    }

    if (process.platform === 'win32') {
      const psAttempt = spawnSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          'Expand-Archive -LiteralPath $args[0] -DestinationPath $args[1] -Force',
          archivePath,
          extractDir,
        ],
        { encoding: 'utf8', windowsHide: true },
      );
      if (psAttempt.status === 0) {
        assertExtractedTreeSafe(extractDir);
        return;
      }
      throw new Error(`zip extraction failed: ${psAttempt.stderr || tarAttempt.stderr || 'unknown error'}`);
    }
    const unzipAttempt = spawnSync('unzip', ['-q', archivePath, '-d', extractDir], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (unzipAttempt.status === 0) {
      assertExtractedTreeSafe(extractDir);
      return;
    }
    throw new Error(`zip extraction failed: ${unzipAttempt.stderr || tarAttempt.stderr || 'unknown error'}`);
  }
  throw new Error(`Unsupported archive format for ${basename(archivePath)} (expected .tar.gz, .tgz, .tar, or .zip).`);
}

function unwrapSingleTopDirectory(extractDir) {
  if (
    existsSync(join(extractDir, MANIFEST_FILENAME))
    || existsSync(join(extractDir, 'index.html'))
    || existsSync(join(extractDir, 'web', 'index.html'))
    || existsSync(join(extractDir, 'dist', 'index.html'))
  ) {
    return extractDir;
  }
  const entries = readdirSync(extractDir, { withFileTypes: true }).filter((e) => e.name !== '__MACOSX');
  if (entries.length === 1 && entries[0].isDirectory()) {
    return join(extractDir, entries[0].name);
  }
  return extractDir;
}

/**
 * Unpack and verify a local precompiled Denv archive (`.tar.gz`, `.tgz`, `.tar`, `.zip`)
 * into `outDir`. Requires `--expected-sha256` BEFORE extracting unless `allowUnpinned: true`.
 */
export async function syncDenvBundleFromArchive({
  fromArchive,
  outDir = DEFAULT_OUT_DIR,
  expectedSha256 = null,
  allowUnpinned = false,
  webDir = 'web',
  daemonPath = null,
  version = null,
  platform = null,
  arch = null,
  extractArchive = defaultExtractArchive,
  now = () => new Date().toISOString(),
} = {}) {
  if (typeof fromArchive !== 'string' || !fromArchive.trim()) {
    throw new Error('Missing --from-archive path.');
  }
  const resolvedArchive = resolve(fromArchive.trim());
  if (!existsSync(resolvedArchive) || !statSync(resolvedArchive).isFile()) {
    throw new Error(`Archive file does not exist: ${resolvedArchive}`);
  }

  let normalizedExpected = null;
  if (expectedSha256 !== null && expectedSha256 !== undefined && expectedSha256 !== '') {
    if (typeof expectedSha256 !== 'string' || !SHA256_RE.test(expectedSha256.trim())) {
      throw new Error('--expected-sha256 must be a 64-character hexadecimal SHA256 digest.');
    }
    normalizedExpected = expectedSha256.trim().toLowerCase();
  } else if (!allowUnpinned) {
    throw new Error(
      '--from-archive requires --expected-sha256 <64-hex> to pin archive integrity (pass --allow-unpinned to explicitly opt out).',
    );
  }

  const archiveSha256 = sha256File(resolvedArchive);
  if (normalizedExpected && archiveSha256 !== normalizedExpected) {
    throw new Error(
      `Archive SHA256 mismatch: expected ${normalizedExpected}, got ${archiveSha256}.`,
    );
  }

  const workDir = mkdtempSync(join(tmpdir(), 'tinadec-denv-arc-'));
  try {
    const extractDir = join(workDir, 'extracted');
    await extractArchive(resolvedArchive, extractDir);
    assertExtractedTreeSafe(extractDir);

    const sourceDir = unwrapSingleTopDirectory(extractDir);
    const synced = syncDenvBundleFromDir({
      fromDir: sourceDir,
      outDir,
      webDir,
      daemonPath,
      version,
      platform,
      arch,
      now,
    });
    return {
      ...synced,
      archiveSha256,
      sourceArchive: resolvedArchive,
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

/**
 * Download a precompiled Denv archive from an HTTP(S) URL, require `--expected-sha256`
 * by default (unless `allowUnpinned: true` / `--allow-unpinned` is explicitly passed),
 * verify archive SHA256 BEFORE extracting, extract, and sync into `outDir`.
 */
export async function syncDenvBundleFromUrl({
  fromUrl,
  outDir = DEFAULT_OUT_DIR,
  expectedSha256 = null,
  allowUnpinned = false,
  webDir = 'web',
  daemonPath = null,
  version = null,
  platform = null,
  arch = null,
  fetchImpl = globalThis.fetch,
  extractArchive = defaultExtractArchive,
  now = () => new Date().toISOString(),
} = {}) {
  let parsedUrl;
  try {
    parsedUrl = new URL(fromUrl);
  } catch {
    throw new Error(`Invalid --from-url: ${fromUrl}`);
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error(`--from-url must use http:// or https:// (got ${parsedUrl.protocol})`);
  }
  if (parsedUrl.username || parsedUrl.password) {
    throw new Error('--from-url must not include embedded credentials.');
  }

  let normalizedExpected = null;
  if (expectedSha256 !== null && expectedSha256 !== undefined && expectedSha256 !== '') {
    if (typeof expectedSha256 !== 'string' || !SHA256_RE.test(expectedSha256.trim())) {
      throw new Error('--expected-sha256 must be a 64-character hexadecimal SHA256 digest.');
    }
    normalizedExpected = expectedSha256.trim().toLowerCase();
  } else if (!allowUnpinned) {
    throw new Error(
      '--from-url requires --expected-sha256 <64-hex> to pin remote archive integrity (pass --allow-unpinned to explicitly opt out).',
    );
  }

  const response = await fetchImpl(parsedUrl.href);
  if (!response || !response.ok) {
    throw new Error(`Failed to download ${parsedUrl.href}: HTTP ${response?.status ?? 'unknown'}`);
  }
  const archiveBuffer = Buffer.from(await response.arrayBuffer());
  const archiveSha256 = sha256Buffer(archiveBuffer);

  if (normalizedExpected && archiveSha256 !== normalizedExpected) {
    throw new Error(
      `Downloaded archive SHA256 mismatch: expected ${normalizedExpected}, got ${archiveSha256}.`,
    );
  }

  const workDir = mkdtempSync(join(tmpdir(), 'tinadec-denv-dl-'));
  try {
    const rawName = basename(parsedUrl.pathname) || 'denv-bundle.tar.gz';
    const archiveName = extname(rawName) ? rawName : `${rawName}.tar.gz`;
    const archivePath = join(workDir, archiveName);
    const extractDir = join(workDir, 'extracted');
    writeFileSync(archivePath, archiveBuffer);
    await extractArchive(archivePath, extractDir);

    const sourceDir = unwrapSingleTopDirectory(extractDir);
    const synced = syncDenvBundleFromDir({
      fromDir: sourceDir,
      outDir,
      webDir,
      daemonPath,
      version,
      platform,
      arch,
      now,
    });
    return {
      ...synced,
      archiveSha256,
      sourceUrl: parsedUrl.href,
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export function parseCliArgs(argv) {
  const args = {
    fromDir: null,
    fromArchive: null,
    fromUrl: null,
    verifyDir: null,
    outDir: DEFAULT_OUT_DIR,
    expectedSha256: null,
    allowUnpinned: false,
    daemonPath: null,
    webDir: 'web',
    version: null,
    platform: null,
    arch: null,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const nextValue = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${token}`);
      i += 1;
      return argv[i];
    };
    switch (token) {
      case '--from-dir':
        args.fromDir = nextValue();
        break;
      case '--from-archive':
        args.fromArchive = nextValue();
        break;
      case '--from-url':
        args.fromUrl = nextValue();
        break;
      case '--verify':
        args.verifyDir = nextValue();
        break;
      case '--out-dir':
        args.outDir = nextValue();
        break;
      case '--expected-sha256':
        args.expectedSha256 = nextValue();
        break;
      case '--allow-unpinned':
        args.allowUnpinned = true;
        break;
      case '--daemon':
        args.daemonPath = nextValue();
        break;
      case '--web-dir':
        args.webDir = nextValue();
        break;
      case '--version':
        args.version = nextValue();
        break;
      case '--platform':
        args.platform = nextValue();
        break;
      case '--arch':
        args.arch = nextValue();
        break;
      case '--json':
        args.json = true;
        break;
      case '-h':
      case '--help':
        args.help = true;
        break;
      default:
        throw new Error(`Unknown argument: ${token}`);
    }
  }
  return args;
}

function usageText() {
  return [
    'Usage:',
    '  node scripts/sync-denv-bundle.mjs --from-dir <dir> [--out-dir <dir>] [--daemon <file>] [--version <ver>]',
    '  node scripts/sync-denv-bundle.mjs --from-archive <file> --expected-sha256 <hex> [--out-dir <dir>] [--version <ver>]',
    '  node scripts/sync-denv-bundle.mjs --from-url <url> --expected-sha256 <hex> [--out-dir <dir>] [--version <ver>]',
    '  node scripts/sync-denv-bundle.mjs --verify <dir>',
    '',
    'Options:',
    `  --out-dir <dir>          Output directory (default: ${DEFAULT_OUT_DIR})`,
    '  --web-dir <rel>          Relative web directory inside bundle (default: web)',
    '  --daemon <path>          Optional precompiled denv-clientd binary to bundle',
    '  --expected-sha256 <hex>  Required SHA256 checksum for --from-archive / --from-url',
    '  --allow-unpinned         Explicitly opt out of --expected-sha256 on --from-archive / --from-url',
    '  --version <ver>          Manifest version string override',
    '  --platform <name>        Manifest platform override (default: source manifest or host platform)',
    '  --arch <name>            Manifest arch override (default: source manifest or host arch)',
    '  --json                   Print machine-readable JSON result',
  ].join('\n');
}

export async function runCli(argv, { stdout = process.stdout, stderr = process.stderr, fetchImpl, extractArchive } = {}) {
  let args;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    stderr.write(`[sync-denv-bundle] ${error.message}\n${usageText()}\n`);
    return 1;
  }

  if (args.help) {
    stdout.write(`${usageText()}\n`);
    return 0;
  }

  const modeCount = [args.fromDir, args.fromArchive, args.fromUrl, args.verifyDir].filter(Boolean).length;
  if (modeCount !== 1) {
    stderr.write(`[sync-denv-bundle] Specify exactly one of --from-dir, --from-archive, --from-url, or --verify.\n${usageText()}\n`);
    return 1;
  }

  try {
    if (args.verifyDir) {
      const result = verifyDenvBundleDir(args.verifyDir);
      if (args.json) {
        stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else if (result.ok) {
        stdout.write(
          `[sync-denv-bundle] VERIFIED ${result.bundleDir} (v${result.version}, ${result.fileCount} files, sha256=${result.sha256})\n`,
        );
      } else {
        stderr.write(`[sync-denv-bundle] VERIFY FAILED (${result.reason}): ${result.message}\n`);
      }
      return result.ok ? 0 : 1;
    }

    const result = args.fromDir
      ? syncDenvBundleFromDir({
          fromDir: args.fromDir,
          outDir: args.outDir,
          webDir: args.webDir,
          daemonPath: args.daemonPath,
          version: args.version,
          platform: args.platform,
          arch: args.arch,
        })
      : args.fromArchive
        ? await syncDenvBundleFromArchive({
            fromArchive: args.fromArchive,
            outDir: args.outDir,
            expectedSha256: args.expectedSha256,
            allowUnpinned: args.allowUnpinned,
            webDir: args.webDir,
            daemonPath: args.daemonPath,
            version: args.version,
            platform: args.platform,
            arch: args.arch,
            ...(extractArchive ? { extractArchive } : {}),
          })
        : await syncDenvBundleFromUrl({
            fromUrl: args.fromUrl,
            outDir: args.outDir,
            expectedSha256: args.expectedSha256,
            allowUnpinned: args.allowUnpinned,
            webDir: args.webDir,
            daemonPath: args.daemonPath,
            version: args.version,
            platform: args.platform,
            arch: args.arch,
            ...(fetchImpl ? { fetchImpl } : {}),
            ...(extractArchive ? { extractArchive } : {}),
          });

    if (args.json) {
      stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      stdout.write(
        `[sync-denv-bundle] SYNCED ${result.bundleDir} (v${result.version}, ${result.fileCount} files, sha256=${result.sha256})\n`,
      );
    }
    return 0;
  } catch (error) {
    if (args.json) {
      stderr.write(`${JSON.stringify({ ok: false, message: error.message })}\n`);
    } else {
      stderr.write(`[sync-denv-bundle] ERROR: ${error.message}\n`);
    }
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const exitCode = await runCli(process.argv.slice(2));
  process.exit(exitCode);
}
