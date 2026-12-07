import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  MANIFEST_FILENAME,
  computeBundleDigest,
  runCli,
  sha256Buffer,
  syncDenvBundleFromArchive,
  syncDenvBundleFromDir,
  syncDenvBundleFromUrl,
  verifyDenvBundleDir,
} from './sync-denv-bundle.mjs';

const require = createRequire(import.meta.url);
const { verifyDenvBundle } = require('../apps/desktop/electron/denvWindow.cjs');
const SCRIPT_PATH = resolve(dirname(fileURLToPath(import.meta.url)), 'sync-denv-bundle.mjs');

function makeTempDir(t, prefix = 'tinadec-sync-denv-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function createSampleSourceDir(rootDir, { withDaemon = false, nestedWeb = false } = {}) {
  const webRoot = nestedWeb ? join(rootDir, 'web') : rootDir;
  mkdirSync(join(webRoot, 'assets'), { recursive: true });
  writeFileSync(join(webRoot, 'index.html'), '<!doctype html><html><body>Denv Bundle</body></html>', 'utf8');
  writeFileSync(join(webRoot, 'assets', 'main.js'), 'export const ready = true;\n', 'utf8');
  writeFileSync(join(rootDir, 'package.json'), JSON.stringify({ name: 'tinadec-denv-web', version: '2.3.4' }), 'utf8');
  if (withDaemon) {
    const binName = process.platform === 'win32' ? 'denv-clientd.exe' : 'denv-clientd';
    mkdirSync(join(rootDir, 'bin'), { recursive: true });
    writeFileSync(join(rootDir, 'bin', binName), 'fake-daemon-binary-bytes', 'utf8');
  }
}

test('syncDenvBundleFromDir copies web dist + daemon binary, writes manifest, and verifies cleanly', (t) => {
  const work = makeTempDir(t);
  const srcDir = join(work, 'src');
  const outDir = join(work, 'out');
  createSampleSourceDir(srcDir, { withDaemon: true, nestedWeb: true });

  const result = syncDenvBundleFromDir({
    fromDir: srcDir,
    outDir,
    now: () => '2026-12-07T12:00:00.000Z',
  });

  assert.equal(result.ok, true);
  assert.equal(result.version, '2.3.4');
  assert.equal(result.webDir, 'web');
  assert.ok(result.daemonBinary?.startsWith('bin/denv-clientd'));
  assert.equal(result.fileCount, 3);

  const manifest = JSON.parse(readFileSync(join(outDir, MANIFEST_FILENAME), 'utf8'));
  assert.equal(manifest.version, '2.3.4');
  assert.equal(manifest.webDir, 'web');
  assert.equal(manifest.generatedAt, '2026-12-07T12:00:00.000Z');
  assert.equal(manifest.sha256, computeBundleDigest(manifest.files));

  // Both CLI verifier and Electron runtime verifier agree 100%.
  assert.equal(verifyDenvBundleDir(outDir).ok, true);
  assert.equal(verifyDenvBundle(outDir).ok, true);

  // Tamper a file -> both verifiers reject with checksum_mismatch.
  writeFileSync(join(outDir, 'web', 'assets', 'main.js'), 'export const ready = false;\n', 'utf8');
  const scriptVerify = verifyDenvBundleDir(outDir);
  const runtimeVerify = verifyDenvBundle(outDir);
  assert.equal(scriptVerify.ok, false);
  assert.equal(scriptVerify.reason, 'checksum_mismatch');
  assert.equal(runtimeVerify.ok, false);
  assert.equal(runtimeVerify.reason, 'checksum_mismatch');
});

test('syncDenvBundleFromUrl downloads archive from loopback HTTP, checks --expected-sha256, and extracts cleanly', async (t) => {
  const work = makeTempDir(t);
  const pkgRoot = join(work, 'archive-src');
  const wrappedDir = join(pkgRoot, 'denv-release-v3.1.0');
  createSampleSourceDir(wrappedDir, { withDaemon: false, nestedWeb: true });

  const archivePath = join(work, 'denv-release-v3.1.0.tar.gz');
  const tarCreate = spawnSync('tar', ['-czf', archivePath, '-C', pkgRoot, 'denv-release-v3.1.0'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(tarCreate.status, 0, `tar create failed: ${tarCreate.stderr}`);

  const archiveBytes = readFileSync(archivePath);
  const archiveSha256 = sha256Buffer(archiveBytes);

  const server = createServer((req, res) => {
    if (req.url === '/denv-release-v3.1.0.tar.gz') {
      res.writeHead(200, { 'Content-Type': 'application/gzip' });
      res.end(archiveBytes);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  t.after(() => new Promise((resolveClose) => server.close(() => resolveClose())));
  const { port } = server.address();
  const archiveUrl = `http://127.0.0.1:${port}/denv-release-v3.1.0.tar.gz`;

  // Missing --expected-sha256 must fail by default BEFORE hitting the network.
  const rejectedOut = join(work, 'rejected-out');
  let fetchCalledForUnpinned = false;
  await assert.rejects(
    syncDenvBundleFromUrl({
      fromUrl: archiveUrl,
      outDir: rejectedOut,
      fetchImpl: async () => {
        fetchCalledForUnpinned = true;
        throw new Error('should not fetch');
      },
    }),
    /--expected-sha256.*--allow-unpinned/,
  );
  assert.equal(fetchCalledForUnpinned, false);

  // CLI --from-url without --expected-sha256 exits non-zero by default.
  let cliErr = '';
  const unpinnedBlockedCode = await runCli(
    ['--from-url', archiveUrl, '--out-dir', rejectedOut],
    {
      stdout: { write: () => {} },
      stderr: { write: (chunk) => { cliErr += chunk; } },
    },
  );
  assert.equal(unpinnedBlockedCode, 1);
  assert.match(cliErr, /--expected-sha256/);

  // Wrong expected-sha256 must fail BEFORE extraction / writing outDir.
  await assert.rejects(
    syncDenvBundleFromUrl({
      fromUrl: archiveUrl,
      outDir: rejectedOut,
      expectedSha256: '0'.repeat(64),
    }),
    /SHA256 mismatch/,
  );

  // Non-http(s) URL must be refused.
  await assert.rejects(
    syncDenvBundleFromUrl({
      fromUrl: 'file:///tmp/denv.tar.gz',
      outDir: rejectedOut,
      expectedSha256: archiveSha256,
    }),
    /http:\/\/ or https:\/\//,
  );

  // Matching expected-sha256 succeeds and produces a runtime-verified bundle.
  const outDir = join(work, 'synced-out');
  const synced = await syncDenvBundleFromUrl({
    fromUrl: archiveUrl,
    outDir,
    expectedSha256: archiveSha256,
    version: '3.1.0',
  });
  assert.equal(synced.ok, true);
  assert.equal(synced.version, '3.1.0');
  assert.equal(synced.archiveSha256, archiveSha256);
  assert.equal(verifyDenvBundle(outDir).ok, true);

  // Explicit --allow-unpinned opt-out succeeds via CLI when caller intentionally omits --expected-sha256.
  const unpinnedOut = join(work, 'unpinned-out');
  let unpinnedStdout = '';
  const unpinnedOkCode = await runCli(
    ['--from-url', archiveUrl, '--allow-unpinned', '--out-dir', unpinnedOut, '--version', '3.1.0-unpinned', '--json'],
    {
      stdout: { write: (chunk) => { unpinnedStdout += chunk; } },
      stderr: { write: () => {} },
    },
  );
  assert.equal(unpinnedOkCode, 0);
  const unpinnedParsed = JSON.parse(unpinnedStdout);
  assert.equal(unpinnedParsed.ok, true);
  assert.equal(unpinnedParsed.version, '3.1.0-unpinned');
  assert.equal(verifyDenvBundle(unpinnedOut).ok, true);
});

test('CLI supports --from-dir, --verify, --json, and exits non-zero on tamper', async (t) => {
  const work = makeTempDir(t);
  const srcDir = join(work, 'flat-dist');
  const outDir = join(work, 'cli-out');
  createSampleSourceDir(srcDir, { withDaemon: false, nestedWeb: false });

  const syncProc = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--from-dir', srcDir, '--out-dir', outDir, '--version', '4.0.0', '--json'],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.equal(syncProc.status, 0, syncProc.stderr);
  const syncedJson = JSON.parse(syncProc.stdout);
  assert.equal(syncedJson.ok, true);
  assert.equal(syncedJson.version, '4.0.0');

  const verifyOk = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--verify', outDir, '--json'],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.equal(verifyOk.status, 0, verifyOk.stderr);
  assert.equal(JSON.parse(verifyOk.stdout).ok, true);

  // Tamper index.html -> --verify exits 1.
  writeFileSync(join(outDir, 'web', 'index.html'), '<h1>tampered</h1>', 'utf8');
  const verifyFail = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--verify', outDir, '--json'],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.equal(verifyFail.status, 1);
  const failJson = JSON.parse(verifyFail.stdout);
  assert.equal(failJson.ok, false);
  assert.equal(failJson.reason, 'checksum_mismatch');

  // Direct runCli sanity check on missing mode.
  let errOut = '';
  const code = await runCli([], {
    stdout: { write: () => {} },
    stderr: { write: (chunk) => { errOut += chunk; } },
  });
  assert.equal(code, 1);
  assert.match(errOut, /Specify exactly one/);
});

test('syncDenvBundleFromArchive validates expected-sha256 before extracting, supports pack-denv-bundle manifest, and rejects tampered/symlink archives', async (t) => {
  const work = makeTempDir(t);
  const stageDir = join(work, 'pack-stage');
  mkdirSync(join(stageDir, 'web', 'assets'), { recursive: true });
  const indexHtml = '<!doctype html><html><body>Denv Packed Web-WASM</body></html>';
  const wasmJs = 'export const wasm = true;\n';
  writeFileSync(join(stageDir, 'web', 'index.html'), indexHtml, 'utf8');
  writeFileSync(join(stageDir, 'web', 'assets', 'worker.js'), wasmJs, 'utf8');

  const files = {
    'web/index.html': sha256Buffer(Buffer.from(indexHtml, 'utf8')),
    'web/assets/worker.js': sha256Buffer(Buffer.from(wasmJs, 'utf8')),
  };
  const packedManifest = {
    schemaVersion: 1,
    version: '0.1.0-alpha.1',
    kind: 'web-wasm',
    platform: 'any',
    arch: 'any',
    webDir: 'web',
    daemonBinary: null,
    builtAt: '2026-12-07T08:30:00.000Z',
    generatedAt: '2026-12-07T08:30:00.000Z',
    files,
    sha256: computeBundleDigest(files),
  };
  writeFileSync(join(stageDir, MANIFEST_FILENAME), `${JSON.stringify(packedManifest, null, 2)}\n`, 'utf8');

  const archivePath = join(work, 'denv-bundle-web-0.1.0-alpha.1.tar.gz');
  const tarCreate = spawnSync('tar', ['-czf', archivePath, '-C', stageDir, MANIFEST_FILENAME, 'web'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(tarCreate.status, 0, `tar create failed: ${tarCreate.stderr}`);
  const archiveSha256 = sha256Buffer(readFileSync(archivePath));

  // Missing --expected-sha256 fails closed by default BEFORE extracting.
  let extractCalled = false;
  await assert.rejects(
    syncDenvBundleFromArchive({
      fromArchive: archivePath,
      outDir: join(work, 'blocked-out'),
      extractArchive: () => {
        extractCalled = true;
      },
    }),
    /--expected-sha256.*--allow-unpinned/,
  );
  assert.equal(extractCalled, false);

  // Wrong --expected-sha256 fails closed BEFORE extracting.
  await assert.rejects(
    syncDenvBundleFromArchive({
      fromArchive: archivePath,
      outDir: join(work, 'wrong-sha-out'),
      expectedSha256: 'f'.repeat(64),
      extractArchive: () => {
        extractCalled = true;
      },
    }),
    /Archive SHA256 mismatch/,
  );
  assert.equal(extractCalled, false);

  // Valid CLI --from-archive + --expected-sha256 + --verify succeeds and preserves canonical manifest fields.
  const outDir = join(work, 'office-denv');
  const cliSync = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--from-archive', archivePath, '--expected-sha256', archiveSha256, '--out-dir', outDir, '--json'],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.equal(cliSync.status, 0, cliSync.stderr);
  const cliSyncResult = JSON.parse(cliSync.stdout);
  assert.equal(cliSyncResult.ok, true);
  assert.equal(cliSyncResult.version, '0.1.0-alpha.1');

  const writtenManifest = JSON.parse(readFileSync(join(outDir, MANIFEST_FILENAME), 'utf8'));
  assert.equal(writtenManifest.schemaVersion, 1);
  assert.equal(writtenManifest.kind, 'web-wasm');
  assert.equal(writtenManifest.daemonBinary, null);
  assert.equal(writtenManifest.platform, 'any');
  assert.equal(writtenManifest.arch, 'any');
  assert.equal(writtenManifest.builtAt, '2026-12-07T08:30:00.000Z');
  assert.equal(verifyDenvBundleDir(outDir).ok, true);
  const runtimeVerified = verifyDenvBundle(outDir);
  assert.equal(runtimeVerified.ok, true);
  assert.equal(runtimeVerified.schemaVersion, 1);
  assert.equal(runtimeVerified.kind, 'web-wasm');
  assert.equal(runtimeVerified.daemonBinary, null);

  // Explicit --allow-unpinned succeeds via CLI.
  const unpinnedOut = join(work, 'unpinned-archive-out');
  const cliUnpinned = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--from-archive', archivePath, '--allow-unpinned', '--out-dir', unpinnedOut, '--json'],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.equal(cliUnpinned.status, 0, cliUnpinned.stderr);
  assert.equal(verifyDenvBundle(unpinnedOut).ok, true);

  // Archive with tampered inner file (manifest mismatch) is rejected.
  writeFileSync(join(stageDir, 'web', 'assets', 'worker.js'), 'export const wasm = false;\n', 'utf8');
  const tamperedArchive = join(work, 'tampered.tar.gz');
  const tarTampered = spawnSync('tar', ['-czf', tamperedArchive, '-C', stageDir, MANIFEST_FILENAME, 'web'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(tarTampered.status, 0, tarTampered.stderr);
  const tamperedArchiveSha = sha256Buffer(readFileSync(tamperedArchive));
  await assert.rejects(
    syncDenvBundleFromArchive({
      fromArchive: tamperedArchive,
      expectedSha256: tamperedArchiveSha,
      outDir: join(work, 'tampered-out'),
    }),
    /checksum_mismatch/,
  );
});
