/**
 * Standalone TinadecDenv BrowserWindow manager for TinadecOffice.
 *
 * Architecture & Open/Closed-Source Boundary:
 * - Reuses TinadecOffice's own Electron runtime (zero second Electron instance).
 * - ZERO closed-source TinadecDenv source is imported into TinadecOffice.
 * - Resolution priority:
 *     1. Dev env var `TINADEC_DENV_DEV_URL` (validated http:// or https://).
 *     2. Precompiled bundle directory:
 *          a. `process.env.TINADEC_DENV_BUNDLE_DIR`
 *          b. `path.join(process.resourcesPath, 'denv')`
 *          c. Local `apps/desktop/resources/denv`
 *        Verifies `denv-bundle.manifest.json` + SHA256 file hashes, serves `webDir`
 *        on a loopback-only (`127.0.0.1`, port `0`) HTTP server with SPA fallback,
 *        and optionally manages a verified `daemonBinary` child process.
 *     3. Pure open-source fallback: never throws or crashes; returns
 *        `{ ok: false, open: false, bundleAvailable: false, reason: 'bundle_not_installed' }`.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { attachExternalLinkGuards } = require('./externalLinks.cjs');
const {
  ARG_GATEWAY_PREFIX,
  ARG_VERSION_PREFIX,
  DEFAULT_GATEWAY_URL,
  DEFAULT_OFFICE_VERSION,
  normalizeGatewayUrl,
  normalizeVersion,
} = require('./denvPreload.cjs');

const MANIFEST_FILENAME = 'denv-bundle.manifest.json';
const DENV_PARTITION = 'persist:tinadec-denv';
const SHA256_RE = /^[a-f0-9]{64}$/i;

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

const STATIC_ASSET_EXTENSIONS = new Set(
  Object.keys(CONTENT_TYPES).filter((ext) => ext !== '.html' && ext !== '.htm'),
);

function contentTypeFor(filePath) {
  return CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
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
  const root = path.resolve(rootDir);
  const target = path.resolve(root, ...normalized.split('/'));
  if (target !== root && !target.startsWith(root + path.sep)) return null;
  return { normalized, target };
}

function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function sha256FileSync(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      hash.update(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/**
 * Deterministic canonical digest over a map/entries of `{ [relPosixPath]: sha256 }`.
 * Shared identically by `scripts/sync-denv-bundle.mjs` and runtime verification.
 */
function computeBundleDigest(fileHashes) {
  const entries = Object.entries(fileHashes)
    .map(([rel, hash]) => [rel.replace(/\\/g, '/'), String(hash).toLowerCase()])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const payload = entries.map(([rel, hash]) => `${rel}:${hash}\n`).join('');
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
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

function isWithinRealRoot(realRoot, realTarget) {
  const normalizedRoot = path.resolve(realRoot);
  const normalizedTarget = path.resolve(realTarget);
  const rootWithSep = normalizedRoot.endsWith(path.sep) ? normalizedRoot : `${normalizedRoot}${path.sep}`;
  if (process.platform === 'win32') {
    const lowerRoot = normalizedRoot.toLowerCase();
    const lowerPrefix = rootWithSep.toLowerCase();
    const lowerTarget = normalizedTarget.toLowerCase();
    return lowerTarget === lowerRoot || lowerTarget.startsWith(lowerPrefix);
  }
  return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(rootWithSep);
}

/**
 * Walk every path segment under `rootDir` with `lstatSync` to block directory/file
 * symlinks and NTFS junctions, then verify `fs.realpathSync(target)` stays strictly
 * inside `realRoot`.
 */
function verifyPathInsideRealRootSync(rootDir, realRoot, relPosixPath, { expectType = null } = {}) {
  const resolved = resolveInsideDir(rootDir, relPosixPath);
  if (!resolved) {
    return { ok: false, kind: 'escape', message: `Path escapes bundle root: ${relPosixPath}` };
  }
  const segments = resolved.normalized.split('/');
  let cursor = path.resolve(rootDir);
  let lastStat = null;
  for (let i = 0; i < segments.length; i += 1) {
    cursor = path.join(cursor, segments[i]);
    let stat;
    try {
      stat = fs.lstatSync(cursor);
    } catch {
      return { ok: false, kind: 'missing', message: `Path does not exist: ${resolved.normalized}` };
    }
    if (stat.isSymbolicLink()) {
      return { ok: false, kind: 'symlink', message: `Symbolic link or junction is not allowed: ${resolved.normalized}` };
    }
    const isLast = i === segments.length - 1;
    if (!isLast && !stat.isDirectory()) {
      return { ok: false, kind: 'invalid', message: `Non-directory path segment in ${resolved.normalized}` };
    }
    lastStat = stat;
  }

  let realTarget;
  try {
    realTarget = fs.realpathSync(cursor);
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
  return {
    ok: true,
    normalized: resolved.normalized,
    target: cursor,
    realTarget,
    stat: lastStat,
  };
}

/**
 * Async equivalent for incoming loopback static HTTP requests: rejects any symlink
 * or junction ancestor and verifies `realpath` remains strictly within `realWebRoot`.
 */
async function verifyPathInsideRealRootAsync(rootDir, realRoot, relPosixPath) {
  const resolved = resolveInsideDir(rootDir, relPosixPath);
  if (!resolved) return { ok: false, kind: 'escape' };
  const segments = resolved.normalized.split('/');
  let cursor = path.resolve(rootDir);
  let lastStat = null;
  for (let i = 0; i < segments.length; i += 1) {
    cursor = path.join(cursor, segments[i]);
    let stat;
    try {
      stat = await fsp.lstat(cursor);
    } catch {
      return { ok: false, kind: 'missing' };
    }
    if (stat.isSymbolicLink()) {
      return { ok: false, kind: 'symlink' };
    }
    const isLast = i === segments.length - 1;
    if (!isLast && !stat.isDirectory()) {
      return { ok: false, kind: 'missing' };
    }
    lastStat = stat;
  }

  let realTarget;
  try {
    realTarget = await fsp.realpath(cursor);
  } catch {
    return { ok: false, kind: 'missing' };
  }
  if (!isWithinRealRoot(realRoot, realTarget)) {
    return { ok: false, kind: 'escape' };
  }
  return {
    ok: true,
    normalized: resolved.normalized,
    target: cursor,
    realTarget,
    stat: lastStat,
  };
}

function collectFilesRecursive(rootDir, realRoot, subDirRel) {
  const start = verifyPathInsideRealRootSync(rootDir, realRoot, subDirRel, { expectType: 'dir' });
  if (!start.ok) return { ok: false, message: start.message, files: [] };
  const results = [];
  const walk = (absDir, relPrefix) => {
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const absChild = path.join(absDir, entry.name);
      const relChild = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const stat = fs.lstatSync(absChild);
      if (stat.isSymbolicLink()) {
        throw new Error(`Symbolic link or junction is not allowed in bundle: ${relChild}`);
      }
      const realChild = fs.realpathSync(absChild);
      if (!isWithinRealRoot(realRoot, realChild)) {
        throw new Error(`Bundle entry escapes bundle root: ${relChild}`);
      }
      if (stat.isDirectory()) {
        walk(absChild, relChild);
      } else if (stat.isFile()) {
        results.push({ rel: relChild, abs: realChild });
      }
    }
  };
  try {
    walk(start.realTarget, start.normalized);
    return { ok: true, files: results };
  } catch (error) {
    return { ok: false, message: error.message, files: [] };
  }
}

/**
 * Validate a candidate `TINADEC_DENV_DEV_URL`.
 * Accepts only `http:` or `https:` URLs without embedded credentials.
 */
function parseDevUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Verify a precompiled Denv bundle directory against its `denv-bundle.manifest.json`
 * and SHA256 file checksums. Never throws; returns a structured result.
 */
function verifyDenvBundle(bundleDir, { platform = process.platform, arch = process.arch } = {}) {
  if (typeof bundleDir !== 'string' || !bundleDir.trim()) {
    return { ok: false, reason: 'bundle_not_installed', message: 'No Denv bundle directory configured.' };
  }
  const resolvedRoot = path.resolve(bundleDir);
  const manifestPath = path.join(resolvedRoot, MANIFEST_FILENAME);
  if (!fs.existsSync(manifestPath)) {
    return { ok: false, reason: 'bundle_not_installed', message: `Manifest not found at ${manifestPath}.` };
  }

  let realRoot;
  try {
    realRoot = fs.realpathSync(resolvedRoot);
  } catch (error) {
    return { ok: false, reason: 'manifest_invalid', message: `Failed to resolve bundle root: ${error.message}` };
  }

  const manifestCheck = verifyPathInsideRealRootSync(resolvedRoot, realRoot, MANIFEST_FILENAME, { expectType: 'file' });
  if (!manifestCheck.ok) {
    return { ok: false, reason: 'manifest_invalid', message: manifestCheck.message };
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestCheck.realTarget, 'utf8'));
  } catch (error) {
    return { ok: false, reason: 'manifest_invalid', message: `Failed to parse ${MANIFEST_FILENAME}: ${error.message}` };
  }

  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, reason: 'manifest_invalid', message: 'Manifest must be a JSON object.' };
  }

  if (manifest.schemaVersion !== undefined && manifest.schemaVersion !== 1) {
    return { ok: false, reason: 'manifest_invalid', message: `Unsupported manifest schemaVersion: ${manifest.schemaVersion}` };
  }

  const version = typeof manifest.version === 'string' ? manifest.version.trim() : '';
  if (!version) {
    return { ok: false, reason: 'manifest_invalid', message: 'Manifest is missing a valid version.' };
  }

  const webDirCheck = verifyPathInsideRealRootSync(resolvedRoot, realRoot, manifest.webDir, { expectType: 'dir' });
  if (!webDirCheck.ok) {
    return { ok: false, reason: 'manifest_invalid', message: `Invalid bundle webDir (${manifest.webDir}): ${webDirCheck.message}` };
  }

  const indexHtmlRel = `${webDirCheck.normalized}/index.html`;
  const indexHtmlCheck = verifyPathInsideRealRootSync(resolvedRoot, realRoot, indexHtmlRel, { expectType: 'file' });
  if (!indexHtmlCheck.ok) {
    return { ok: false, reason: 'manifest_invalid', message: `Bundle webDir is missing valid index.html (${indexHtmlRel}): ${indexHtmlCheck.message}` };
  }

  let daemonCheck = null;
  if (manifest.daemonBinary !== undefined && manifest.daemonBinary !== null && manifest.daemonBinary !== '') {
    const manifestPlatform = typeof manifest.platform === 'string' ? manifest.platform.trim() : '';
    const manifestArch = typeof manifest.arch === 'string' ? manifest.arch.trim() : '';
    if (manifestPlatform && manifestPlatform !== 'any' && manifestPlatform !== 'all' && manifestPlatform !== platform) {
      return {
        ok: false,
        reason: 'manifest_invalid',
        message: `Bundle daemon platform mismatch: manifest=${manifestPlatform}, host=${platform}.`,
      };
    }
    if (manifestArch && manifestArch !== 'any' && manifestArch !== 'all' && manifestArch !== arch) {
      return {
        ok: false,
        reason: 'manifest_invalid',
        message: `Bundle daemon arch mismatch: manifest=${manifestArch}, host=${arch}.`,
      };
    }
    daemonCheck = verifyPathInsideRealRootSync(resolvedRoot, realRoot, manifest.daemonBinary, { expectType: 'file' });
    if (!daemonCheck.ok) {
      return { ok: false, reason: 'manifest_invalid', message: `Invalid declared daemonBinary (${manifest.daemonBinary}): ${daemonCheck.message}` };
    }
  }

  const hasFilesField = manifest.files !== undefined && manifest.files !== null;
  const hasTopLevelSha = manifest.sha256 !== undefined && manifest.sha256 !== null && manifest.sha256 !== '';
  if (!hasFilesField && !hasTopLevelSha) {
    return { ok: false, reason: 'manifest_invalid', message: 'Manifest must provide SHA256 file hashes or bundle sha256.' };
  }

  if (hasTopLevelSha && (typeof manifest.sha256 !== 'string' || !SHA256_RE.test(manifest.sha256.trim()))) {
    return { ok: false, reason: 'manifest_invalid', message: 'Manifest sha256 must be a 64-character hex digest.' };
  }

  let verifiedFileCount = 0;
  if (hasFilesField) {
    const fileMap = normalizeManifestFiles(manifest.files);
    if (!fileMap) {
      return { ok: false, reason: 'manifest_invalid', message: 'Manifest files field contains invalid paths or SHA256 hashes.' };
    }
    if (!Object.prototype.hasOwnProperty.call(fileMap, indexHtmlRel)) {
      return { ok: false, reason: 'manifest_invalid', message: `Manifest files must cover ${indexHtmlRel}.` };
    }
    if (daemonCheck && !Object.prototype.hasOwnProperty.call(fileMap, daemonCheck.normalized)) {
      return { ok: false, reason: 'manifest_invalid', message: `Manifest files must cover daemonBinary ${daemonCheck.normalized}.` };
    }

    for (const [rel, expectedHash] of Object.entries(fileMap)) {
      const fileCheck = verifyPathInsideRealRootSync(resolvedRoot, realRoot, rel, { expectType: 'file' });
      if (!fileCheck.ok) {
        const reason = fileCheck.kind === 'escape' ? 'manifest_invalid' : 'checksum_mismatch';
        return { ok: false, reason, message: fileCheck.message };
      }
      const actualHash = sha256FileSync(fileCheck.realTarget);
      if (actualHash !== expectedHash) {
        return {
          ok: false,
          reason: 'checksum_mismatch',
          message: `SHA256 mismatch for ${rel}: expected ${expectedHash}, got ${actualHash}.`,
        };
      }
      verifiedFileCount += 1;
    }

    if (hasTopLevelSha) {
      const expectedBundleHash = manifest.sha256.trim().toLowerCase();
      const computedBundleHash = computeBundleDigest(fileMap);
      if (computedBundleHash !== expectedBundleHash) {
        return {
          ok: false,
          reason: 'checksum_mismatch',
          message: `Bundle digest mismatch: expected ${expectedBundleHash}, got ${computedBundleHash}.`,
        };
      }
    }
  } else if (hasTopLevelSha) {
    // Fallback mode when only top-level canonical `sha256` is supplied.
    const collected = collectFilesRecursive(resolvedRoot, realRoot, webDirCheck.normalized);
    if (!collected.ok) {
      return { ok: false, reason: 'checksum_mismatch', message: collected.message };
    }
    const computedMap = {};
    for (const file of collected.files) {
      computedMap[file.rel] = sha256FileSync(file.abs);
      verifiedFileCount += 1;
    }
    if (daemonCheck && !computedMap[daemonCheck.normalized]) {
      computedMap[daemonCheck.normalized] = sha256FileSync(daemonCheck.realTarget);
      verifiedFileCount += 1;
    }
    const expectedBundleHash = manifest.sha256.trim().toLowerCase();
    const computedBundleHash = computeBundleDigest(computedMap);
    if (computedBundleHash !== expectedBundleHash) {
      return {
        ok: false,
        reason: 'checksum_mismatch',
        message: `Bundle digest mismatch: expected ${expectedBundleHash}, got ${computedBundleHash}.`,
      };
    }
  }

  return {
    ok: true,
    schemaVersion: manifest.schemaVersion ?? 1,
    kind: typeof manifest.kind === 'string' && manifest.kind.trim()
      ? manifest.kind.trim()
      : (daemonCheck ? 'desktop-daemon' : 'web-wasm'),
    builtAt: typeof manifest.builtAt === 'string' ? manifest.builtAt : (manifest.generatedAt || null),
    bundleDir: realRoot,
    manifestPath: manifestCheck.realTarget,
    manifest,
    version,
    platform: manifest.platform || platform,
    arch: manifest.arch || arch,
    webDir: webDirCheck.realTarget,
    daemonBinary: daemonCheck ? daemonCheck.realTarget : null,
    verifiedFileCount,
  };
}

/**
 * Resolve Denv launch target according to strict priority:
 * 1. `TINADEC_DENV_DEV_URL`
 * 2. Precompiled bundle dirs (`TINADEC_DENV_BUNDLE_DIR` -> `resourcesPath/denv` -> `apps/desktop/resources/denv`)
 * 3. Graceful pure open-source fallback (`bundle_not_installed`)
 */
function resolveDenvSource({
  env = process.env,
  resourcesPath = process.resourcesPath,
  localBundleDir = path.join(__dirname, '..', 'resources', 'denv'),
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const devUrlRaw = env?.TINADEC_DENV_DEV_URL;
  if (typeof devUrlRaw === 'string' && devUrlRaw.trim()) {
    const devUrl = parseDevUrl(devUrlRaw);
    if (devUrl) {
      return {
        available: true,
        source: 'dev',
        version: 'dev',
        url: devUrl,
        bundleDir: null,
        webDir: null,
        daemonBinary: null,
      };
    }
    return {
      available: false,
      source: null,
      version: null,
      url: null,
      reason: 'manifest_invalid',
      message: 'TINADEC_DENV_DEV_URL must be a valid http:// or https:// URL without credentials.',
    };
  }

  const candidates = [];
  if (typeof env?.TINADEC_DENV_BUNDLE_DIR === 'string' && env.TINADEC_DENV_BUNDLE_DIR.trim()) {
    candidates.push(path.resolve(env.TINADEC_DENV_BUNDLE_DIR.trim()));
  }
  if (typeof resourcesPath === 'string' && resourcesPath.trim()) {
    const packagedDir = path.resolve(path.join(resourcesPath, 'denv'));
    if (!candidates.includes(packagedDir)) candidates.push(packagedDir);
  }
  if (typeof localBundleDir === 'string' && localBundleDir.trim()) {
    const localDir = path.resolve(localBundleDir);
    if (!candidates.includes(localDir)) candidates.push(localDir);
  }

  for (const dir of candidates) {
    if (!fs.existsSync(dir)) continue;
    const manifestPath = path.join(dir, MANIFEST_FILENAME);
    if (!fs.existsSync(manifestPath)) continue;
    const verification = verifyDenvBundle(dir, { platform, arch });
    if (verification.ok) {
      return {
        available: true,
        source: 'bundle',
        version: verification.version,
        url: null,
        bundleDir: verification.bundleDir,
        webDir: verification.webDir,
        daemonBinary: verification.daemonBinary,
        verifiedFileCount: verification.verifiedFileCount,
      };
    }
    // Never silently fall back past an installed-but-tampered/corrupt bundle.
    return {
      available: false,
      source: null,
      version: null,
      url: null,
      reason: verification.reason,
      message: verification.message,
    };
  }

  return {
    available: false,
    source: null,
    version: null,
    url: null,
    reason: 'bundle_not_installed',
    message: 'TinadecDenv precompiled bundle is not installed.',
  };
}

function resolveStaticAssetPath(webDir, rawPathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(rawPathname || '/');
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const slashed = decoded.replace(/\\/g, '/');
  const relative = slashed.replace(/^\/+/, '');
  if (!relative) {
    return { kind: 'index', relPath: 'index.html', filePath: path.join(path.resolve(webDir), 'index.html'), ext: '.html' };
  }
  if (/^[a-zA-Z]:/.test(relative)) return null;
  const normalized = normalizeRelPosixPath(relative);
  if (!normalized) return null;
  const root = path.resolve(webDir);
  const candidate = path.resolve(root, ...normalized.split('/'));
  if (candidate !== root && !candidate.startsWith(root + path.sep)) return null;
  return { kind: 'asset', relPath: normalized, filePath: candidate, ext: path.extname(candidate).toLowerCase() };
}

/**
 * Start a loopback-only (`127.0.0.1`, ephemeral port `0`) static HTTP server for `webDir`
 * with SPA fallback to `index.html`. Rejects symlink/junction escapes at request time.
 */
async function startLoopbackStaticServer(webDir) {
  const rootDir = path.resolve(webDir);
  const realWebRoot = fs.realpathSync(rootDir);

  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
        res.end('Method Not Allowed');
        return;
      }

      const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const resolved = resolveStaticAssetPath(realWebRoot, parsedUrl.pathname);
      if (!resolved) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      let check = await verifyPathInsideRealRootAsync(realWebRoot, realWebRoot, resolved.relPath);
      if (!check.ok && (check.kind === 'symlink' || check.kind === 'escape')) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      if (check.ok && check.stat.isDirectory()) {
        const nestedIndexRel = `${check.normalized}/index.html`;
        check = await verifyPathInsideRealRootAsync(realWebRoot, realWebRoot, nestedIndexRel);
        if (!check.ok && (check.kind === 'symlink' || check.kind === 'escape')) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Forbidden');
          return;
        }
      }

      let targetRealPath = check.ok && check.stat.isFile() ? check.realTarget : null;
      if (!targetRealPath) {
        // SPA fallback for client-side routes (non-static-asset extensions).
        const isStaticAsset = resolved.kind === 'asset' && STATIC_ASSET_EXTENSIONS.has(resolved.ext);
        if (isStaticAsset) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        const indexCheck = await verifyPathInsideRealRootAsync(realWebRoot, realWebRoot, 'index.html');
        if (!indexCheck.ok) {
          const status = indexCheck.kind === 'symlink' || indexCheck.kind === 'escape' ? 403 : 404;
          res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(status === 403 ? 'Forbidden' : 'Not Found');
          return;
        }
        targetRealPath = indexCheck.realTarget;
      }

      const body = await fsp.readFile(targetRealPath);
      res.writeHead(200, {
        'Content-Type': contentTypeFor(targetRealPath),
        'Content-Length': String(body.byteLength),
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(body);
      }
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      res.end('Internal Server Error');
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const url = `http://127.0.0.1:${port}/`;

  let closed = false;
  const close = () => {
    if (closed) return Promise.resolve();
    closed = true;
    return new Promise((resolve) => {
      try {
        server.close(() => resolve());
        server.closeAllConnections?.();
      } catch {
        resolve();
      }
    });
  };

  return { server, host: '127.0.0.1', port, url, close };
}

function resolveDenvWindowIcon({ electronDir = __dirname, isDev = false, platform = process.platform } = {}) {
  if (platform === 'darwin') return undefined;
  return path.join(electronDir, '..', isDev ? 'public' : 'dist', 'tinadec.ico');
}

function buildDenvWindowOptions({
  platform = process.platform,
  electronDir = __dirname,
  preloadPath = path.join(electronDir, 'denvPreload.cjs'),
  isDev = false,
  gatewayUrl = DEFAULT_GATEWAY_URL,
  officeVersion = DEFAULT_OFFICE_VERSION,
} = {}) {
  const icon = resolveDenvWindowIcon({ electronDir, isDev, platform });
  const normalizedGateway = normalizeGatewayUrl(gatewayUrl);
  const normalizedVersion = normalizeVersion(officeVersion);
  return {
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#09090b',
    title: 'TinadecDenv',
    ...(icon ? { icon } : {}),
    autoHideMenuBar: true,
    show: false,
    resizable: true,
    minimizable: true,
    maximizable: true,
    fullscreenable: true,
    skipTaskbar: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      partition: DENV_PARTITION,
      additionalArguments: [
        `${ARG_GATEWAY_PREFIX}${normalizedGateway}`,
        `${ARG_VERSION_PREFIX}${normalizedVersion}`,
      ],
    },
  };
}

function sanitizePairingAuthPayload(payload) {
  if (payload === undefined || payload === null) {
    return { ok: true, value: {} };
  }
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, reason: 'invalid_payload', message: 'Pairing auth payload must be a plain object.' };
  }

  const readBoundedString = (key, maxLen = 256) => {
    const raw = payload[key];
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (trimmed.length > maxLen) return null;
    return trimmed;
  };

  const serverUrlRaw = readBoundedString('serverUrl', 512) ?? readBoundedString('server_url', 512);
  if (serverUrlRaw === null) {
    return { ok: false, reason: 'invalid_payload', message: 'Invalid serverUrl field.' };
  }
  let normalizedServerUrl;
  if (serverUrlRaw !== undefined) {
    const parsed = parseDevUrl(serverUrlRaw);
    if (!parsed) {
      return { ok: false, reason: 'invalid_payload', message: 'serverUrl must be an http:// or https:// URL without credentials.' };
    }
    normalizedServerUrl = parsed.replace(/\/+$/, '');
  }

  const code = readBoundedString('code', 128);
  const spaceId = readBoundedString('spaceId', 128) ?? readBoundedString('space_id', 128);
  const nodeName = readBoundedString('nodeName', 128) ?? readBoundedString('node_name', 128);
  const hostLabel = readBoundedString('hostLabel', 128) ?? readBoundedString('host_label', 128);
  if (code === null || spaceId === null || nodeName === null || hostLabel === null) {
    return { ok: false, reason: 'invalid_payload', message: 'Invalid string field in pairing auth payload.' };
  }

  return {
    ok: true,
    value: {
      ...(normalizedServerUrl ? { serverUrl: normalizedServerUrl } : {}),
      ...(code ? { code } : {}),
      ...(spaceId ? { spaceId } : {}),
      ...(nodeName ? { nodeName } : {}),
      ...(hostLabel ? { hostLabel } : {}),
    },
  };
}

function buildDaemonEnv(baseEnv, gatewayUrl) {
  const sanitized = { ...(baseEnv || {}) };
  // Never leak Office's private host control token or Node-mode override into closed-source child processes.
  delete sanitized.TINADEC_HOST_CONTROL_TOKEN;
  delete sanitized.ELECTRON_RUN_AS_NODE;
  sanitized.TINADEC_OFFICE_GATEWAY_URL = normalizeGatewayUrl(gatewayUrl);
  return sanitized;
}

/**
 * Factory for the standalone Denv window manager (fully dependency-injectable for unit tests).
 */
function createDenvWindowManager({
  BrowserWindow,
  env = process.env,
  resourcesPath = process.resourcesPath,
  localBundleDir = path.join(__dirname, '..', 'resources', 'denv'),
  electronDir = __dirname,
  preloadPath = path.join(__dirname, 'denvPreload.cjs'),
  platform = process.platform,
  arch = process.arch,
  isDev = Boolean(process.env.VITE_DEV_SERVER_URL),
  getGatewayUrl = () => env?.TINADEC_RESOLVED_GATEWAY_URL ?? env?.TINADEC_GATEWAY_URL ?? DEFAULT_GATEWAY_URL,
  getOfficeVersion = () => env?.TINADEC_OFFICE_VERSION ?? DEFAULT_OFFICE_VERSION,
  attachGuards = attachExternalLinkGuards,
  spawnProcess = spawn,
  startStaticServer = startLoopbackStaticServer,
  onStatusChange = () => {},
  onPairingAuthRequest = null,
  logger = console,
} = {}) {
  let win = null;
  let focused = false;
  let activeSource = null; // 'dev' | 'bundle' | null
  let activeVersion = null;
  let activeUrl = null;
  let staticServer = null;
  let daemonProcess = null;
  let pendingOpen = null;

  function resolveCurrentTarget() {
    return resolveDenvSource({ env, resourcesPath, localBundleDir, platform, arch });
  }

  function buildStatus(resolvedOverride = null) {
    const isOpen = Boolean(win && !win.isDestroyed());
    if (isOpen) {
      return {
        open: true,
        focused: Boolean(focused && (typeof win.isFocused === 'function' ? win.isFocused() : focused)),
        source: activeSource,
        version: activeVersion,
        url: activeUrl,
        bundleAvailable: true,
      };
    }
    const target = resolvedOverride || resolveCurrentTarget();
    return {
      open: false,
      focused: false,
      source: target.available ? target.source : null,
      version: target.available ? target.version : null,
      url: target.available ? (target.url || null) : null,
      bundleAvailable: Boolean(target.available),
      ...(target.available ? {} : { reason: target.reason, message: target.message }),
    };
  }

  function emitStatus(override = null) {
    const status = buildStatus(override);
    try {
      onStatusChange(status);
    } catch (error) {
      logger?.warn?.('[denvWindow] onStatusChange failed:', error?.message ?? error);
    }
    return status;
  }

  function stopDaemon() {
    const child = daemonProcess;
    daemonProcess = null;
    if (!child) return;
    try {
      if (!child.killed && child.exitCode === null) {
        child.kill();
      }
    } catch (error) {
      logger?.warn?.('[denvWindow] failed to kill daemonBinary:', error?.message ?? error);
    }
  }

  async function stopStaticServer() {
    const current = staticServer;
    staticServer = null;
    if (!current) return;
    try {
      await current.close();
    } catch (error) {
      logger?.warn?.('[denvWindow] failed to close static server:', error?.message ?? error);
    }
  }

  function stopRuntimeResourcesSync() {
    stopDaemon();
    const current = staticServer;
    staticServer = null;
    if (current) {
      void current.close().catch(() => {});
    }
  }

  async function stopRuntimeResources() {
    stopDaemon();
    await stopStaticServer();
  }

  function startDaemonIfDeclared(daemonBinary, bundleDir) {
    if (!daemonBinary || !bundleDir) return null;
    stopDaemon();
    try {
      const realBundleRoot = fs.realpathSync(bundleDir);
      const relDaemon = path.relative(realBundleRoot, daemonBinary).replace(/\\/g, '/');
      const daemonCheck = verifyPathInsideRealRootSync(realBundleRoot, realBundleRoot, relDaemon, { expectType: 'file' });
      if (!daemonCheck.ok) {
        logger?.warn?.('[denvWindow] refusing to spawn daemonBinary outside bundle root:', daemonCheck.message);
        return null;
      }
      const child = spawnProcess(daemonCheck.realTarget, [], {
        cwd: realBundleRoot,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: buildDaemonEnv(env, getGatewayUrl()),
      });
      daemonProcess = child;
      child.once?.('error', (error) => {
        logger?.warn?.('[denvWindow] daemonBinary process error:', error?.message ?? error);
        if (daemonProcess === child) daemonProcess = null;
      });
      child.once?.('exit', () => {
        if (daemonProcess === child) daemonProcess = null;
      });
      return child;
    } catch (error) {
      logger?.warn?.('[denvWindow] failed to spawn daemonBinary:', error?.message ?? error);
      return null;
    }
  }

  async function openInternal() {
    // Single-instance reuse: restore + show + focus existing window without spawning a duplicate.
    if (win && !win.isDestroyed()) {
      if (typeof win.isMinimized === 'function' && win.isMinimized()) {
        win.restore();
      }
      if (typeof win.show === 'function') win.show();
      if (typeof win.focus === 'function') win.focus();
      focused = true;
      const status = emitStatus();
      return { ok: true, ...status };
    }

    const target = resolveCurrentTarget();
    if (!target.available) {
      const status = buildStatus(target);
      return {
        ok: false,
        ...status,
        bundleAvailable: false,
        reason: target.reason || 'bundle_not_installed',
        message: target.message || 'TinadecDenv precompiled bundle is not installed.',
      };
    }

    let loadUrl = target.url;
    if (target.source === 'bundle') {
      try {
        staticServer = await startStaticServer(target.webDir);
        loadUrl = staticServer.url;
      } catch (error) {
        await stopRuntimeResources();
        return {
          ok: false,
          open: false,
          focused: false,
          source: null,
          version: null,
          url: null,
          bundleAvailable: false,
          reason: 'load_failed',
          message: `Failed to start loopback static server: ${error?.message ?? error}`,
        };
      }
      if (target.daemonBinary) {
        startDaemonIfDeclared(target.daemonBinary, target.bundleDir);
      }
    }

    const options = buildDenvWindowOptions({
      platform,
      electronDir,
      preloadPath,
      isDev,
      gatewayUrl: getGatewayUrl(),
      officeVersion: getOfficeVersion(),
    });

    const created = new BrowserWindow(options);
    created._isTinadecDenv = true;
    win = created;
    activeSource = target.source;
    activeVersion = target.version;
    activeUrl = loadUrl;
    focused = true;

    if (typeof attachGuards === 'function' && created.webContents) {
      attachGuards(created.webContents);
    }

    let shown = false;
    const showAndFocus = () => {
      if (shown || created.isDestroyed()) return;
      shown = true;
      if (typeof created.show === 'function') created.show();
      if (typeof created.focus === 'function') created.focus();
    };

    created.once('ready-to-show', showAndFocus);
    created.on('focus', () => {
      if (win !== created) return;
      focused = true;
      emitStatus();
    });
    created.on('blur', () => {
      if (win !== created) return;
      focused = false;
      emitStatus();
    });
    created.on('closed', () => {
      if (win === created) {
        win = null;
        focused = false;
        activeSource = null;
        activeVersion = null;
        activeUrl = null;
      }
      stopRuntimeResourcesSync();
      emitStatus();
    });

    try {
      await created.loadURL(loadUrl);
      showAndFocus();
    } catch (error) {
      if (!created.isDestroyed()) {
        created.destroy?.();
      }
      win = null;
      focused = false;
      activeSource = null;
      activeVersion = null;
      activeUrl = null;
      await stopRuntimeResources();
      emitStatus();
      return {
        ok: false,
        open: false,
        focused: false,
        source: target.source,
        version: target.version,
        url: loadUrl,
        bundleAvailable: true,
        reason: 'load_failed',
        message: `Failed to load TinadecDenv window: ${error?.message ?? error}`,
      };
    }

    const status = emitStatus();
    return { ok: true, ...status };
  }

  async function open() {
    if (pendingOpen) return pendingOpen;
    pendingOpen = openInternal().finally(() => {
      pendingOpen = null;
    });
    return pendingOpen;
  }

  function getStatus() {
    return buildStatus();
  }

  async function close() {
    const current = win;
    win = null;
    focused = false;
    activeSource = null;
    activeVersion = null;
    activeUrl = null;
    if (current && !current.isDestroyed()) {
      current.close();
    }
    await stopRuntimeResources();
    const status = emitStatus();
    return { ok: true, ...status };
  }

  function disposeSync() {
    const current = win;
    win = null;
    focused = false;
    activeSource = null;
    activeVersion = null;
    activeUrl = null;
    if (current && !current.isDestroyed()) {
      try {
        current.destroy ? current.destroy() : current.close();
      } catch {
        // Ignore teardown races during shutdown.
      }
    }
    stopRuntimeResourcesSync();
  }

  function isDenvWindowSender(sender, senderFrame = null) {
    if (!win || win.isDestroyed() || !sender) return false;
    if (win.webContents?.id !== sender.id) return false;
    if (senderFrame && sender.mainFrame) {
      if (senderFrame.parent) return false;
      if (senderFrame.routingId !== sender.mainFrame.routingId) return false;
    }
    return true;
  }

  async function handlePairingAuthRequest(event, payload) {
    if (!isDenvWindowSender(event?.sender, event?.senderFrame)) {
      return {
        ok: false,
        accepted: false,
        gatewayUrl: normalizeGatewayUrl(getGatewayUrl()),
        officeVersion: normalizeVersion(getOfficeVersion()),
        reason: 'unauthorized',
        message: 'Pairing auth requests are restricted to the TinadecDenv window main frame.',
      };
    }

    const parsed = sanitizePairingAuthPayload(payload);
    const gatewayUrl = normalizeGatewayUrl(getGatewayUrl());
    const officeVersion = normalizeVersion(getOfficeVersion());
    if (!parsed.ok) {
      return {
        ok: false,
        accepted: false,
        gatewayUrl,
        officeVersion,
        reason: parsed.reason,
        message: parsed.message,
      };
    }

    const requestId = crypto.randomUUID();
    const requestRecord = {
      requestId,
      gatewayUrl,
      officeVersion,
      ...parsed.value,
    };

    if (typeof onPairingAuthRequest === 'function') {
      try {
        const result = await onPairingAuthRequest(requestRecord);
        if (result && typeof result === 'object' && result.ok === false) {
          return {
            ok: false,
            accepted: false,
            requestId,
            gatewayUrl,
            officeVersion,
            reason: result.reason || 'rejected',
            message: result.message || 'Pairing auth request was rejected.',
          };
        }
      } catch (error) {
        return {
          ok: false,
          accepted: false,
          requestId,
          gatewayUrl,
          officeVersion,
          reason: 'pairing_failed',
          message: error?.message ?? 'Pairing auth request failed.',
        };
      }
    }

    return {
      ok: true,
      accepted: true,
      requestId,
      gatewayUrl,
      officeVersion,
    };
  }

  return {
    open,
    close,
    getStatus,
    disposeSync,
    isDenvWindowSender,
    handlePairingAuthRequest,
    getWindow: () => (win && !win.isDestroyed() ? win : null),
    getDaemonProcess: () => daemonProcess,
    getStaticServer: () => staticServer,
  };
}

module.exports = {
  DENV_PARTITION,
  MANIFEST_FILENAME,
  buildDenvWindowOptions,
  computeBundleDigest,
  contentTypeFor,
  createDenvWindowManager,
  parseDevUrl,
  resolveDenvSource,
  sanitizePairingAuthPayload,
  sha256Buffer,
  sha256FileSync,
  startLoopbackStaticServer,
  verifyDenvBundle,
};
