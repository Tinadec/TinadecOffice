import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_LOCK_PATH,
  SKIP_MESSAGE,
  fetchDenvBundleFromLock,
  runCli,
} from './fetch-denv-bundle-from-lock.mjs';
import { MANIFEST_FILENAME, computeBundleDigest, sha256Buffer } from './sync-denv-bundle.mjs';

const require = createRequire(import.meta.url);
const { verifyDenvBundle } = require('../apps/desktop/electron/denvWindow.cjs');
const FETCH_SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), 'fetch-denv-bundle-from-lock.mjs');

function makeTempDir(t, prefix = 'tinadec-fetch-lock-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function buildSampleArchive(workDir, { version = '0.1.0-alpha.1', assetName = 'denv-bundle-web-0.1.0-alpha.1.tar.gz' } = {}) {
  const stageDir = join(workDir, 'stage');
  mkdirSync(join(stageDir, 'web', 'assets'), { recursive: true });
  const html = '<!doctype html><html><body>Locked Denv Bundle</body></html>';
  const js = 'console.log("locked");\n';
  writeFileSync(join(stageDir, 'web', 'index.html'), html, 'utf8');
  writeFileSync(join(stageDir, 'web', 'assets', 'index.js'), js, 'utf8');
  const files = {
    'web/index.html': sha256Buffer(Buffer.from(html, 'utf8')),
    'web/assets/index.js': sha256Buffer(Buffer.from(js, 'utf8')),
  };
  const manifest = {
    schemaVersion: 1,
    version,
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
  writeFileSync(join(stageDir, MANIFEST_FILENAME), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  const archivePath = join(workDir, assetName);
  const tarRes = spawnSync('tar', ['-czf', archivePath, '-C', stageDir, MANIFEST_FILENAME, 'web'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(tarRes.status, 0, tarRes.stderr);
  return { archivePath, sha256: sha256Buffer(readFileSync(archivePath)), assetName };
}

test('unconfigured lockfile and missing token cleanly skip with exit 0', (t) => {
  const work = makeTempDir(t);
  const outDir = join(work, 'out');

  // 1. Unconfigured lockfile (empty tag/asset/sha256) skips even when token is set.
  const emptyLock = join(work, 'empty.lock.json');
  writeFileSync(
    emptyLock,
    JSON.stringify({
      schemaVersion: 1,
      repo: 'Tinadec/TinadecDenv',
      tag: '',
      version: '',
      asset: '',
      sha256: '',
    }),
    'utf8',
  );
  const cliEmpty = spawnSync(
    process.execPath,
    [FETCH_SCRIPT, '--lock', emptyLock, '--out-dir', outDir],
    {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, DENV_BUNDLE_TOKEN: 'ghp_dummy_token_123' },
    },
  );
  assert.equal(cliEmpty.status, 0, cliEmpty.stderr);
  assert.match(cliEmpty.stdout, /Skipping Denv bundle fetch \(community\/unconfigured build\)/);
  assert.equal(existsSync(outDir), false);

  // 2. Committed apps/desktop/denv-bundle.lock.json skips cleanly when DENV_BUNDLE_TOKEN is unset (community build).
  const envWithoutToken = { ...process.env };
  delete envWithoutToken.DENV_BUNDLE_TOKEN;
  const cliCommunity = spawnSync(
    process.execPath,
    [FETCH_SCRIPT, '--lock', DEFAULT_LOCK_PATH, '--out-dir', outDir],
    {
      encoding: 'utf8',
      windowsHide: true,
      env: envWithoutToken,
    },
  );
  assert.equal(cliCommunity.status, 0, cliCommunity.stderr);
  assert.match(cliCommunity.stdout, /Skipping Denv bundle fetch \(community\/unconfigured build\)/);
  assert.equal(existsSync(outDir), false);

  // 3. Populated lockfile with unset DENV_BUNDLE_TOKEN skips without spawning gh.
  const populatedLock = join(work, 'populated.lock.json');
  writeFileSync(
    populatedLock,
    JSON.stringify({
      schemaVersion: 1,
      repo: 'Tinadec/TinadecDenv',
      tag: 'v0.1.0-alpha.1',
      version: '0.1.0-alpha.1',
      asset: 'denv-bundle-web-0.1.0-alpha.1.tar.gz',
      sha256: 'a'.repeat(64),
    }),
    'utf8',
  );
  let ranCommand = false;
  let stdout = '';
  const code = runCli(['--lock', populatedLock, '--out-dir', outDir], {
    stdout: { write: (chunk) => { stdout += chunk; } },
    stderr: { write: () => {} },
    env: {},
    runCommand: () => {
      ranCommand = true;
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(code, 0);
  assert.equal(ranCommand, false);
  assert.equal(stdout.trim(), SKIP_MESSAGE);
});

test('configured lockfile + DENV_BUNDLE_TOKEN downloads via gh with GH_TOKEN in child env only, syncs, verifies, and cleans tmpDir', (t) => {
  const work = makeTempDir(t);
  const { archivePath, sha256, assetName } = buildSampleArchive(work);
  const lockPath = join(work, 'denv-bundle.lock.json');
  const outDir = join(work, 'resources', 'denv');
  const secretToken = 'github_pat_SUPER_SECRET_TOKEN_DO_NOT_LOG';

  writeFileSync(
    lockPath,
    JSON.stringify({
      schemaVersion: 1,
      repo: 'Tinadec/TinadecDenv',
      tag: 'v0.1.0-alpha.1',
      version: '0.1.0-alpha.1',
      asset: assetName,
      sha256,
    }),
    'utf8',
  );

  const calls = [];
  let capturedTmpDir = null;
  let stdout = '';
  let stderr = '';

  const exitCode = runCli(['--lock', lockPath, '--out-dir', outDir], {
    stdout: { write: (chunk) => { stdout += chunk; } },
    stderr: { write: (chunk) => { stderr += chunk; } },
    env: { ...process.env, DENV_BUNDLE_TOKEN: secretToken },
    runCommand: (command, args, options) => {
      calls.push({ command, args: [...args], env: { ...options.env } });
      if (command === 'gh') {
        const dirIdx = args.indexOf('--dir');
        capturedTmpDir = args[dirIdx + 1];
        copyFileSync(archivePath, join(capturedTmpDir, assetName));
        return { status: 0, stdout: 'downloaded', stderr: '' };
      }
      // Execute the real sync-denv-bundle.mjs for --from-archive and --verify!
      return spawnSync(command, args, { encoding: 'utf8', windowsHide: true, env: options.env });
    },
  });

  assert.equal(exitCode, 0, stderr);
  assert.equal(calls.length, 3);

  // 1. gh call passes GH_TOKEN ONLY in child env (never in args or logs).
  assert.equal(calls[0].command, 'gh');
  assert.deepEqual(calls[0].args.slice(0, 7), [
    'release',
    'download',
    'v0.1.0-alpha.1',
    '--repo',
    'Tinadec/TinadecDenv',
    '--pattern',
    assetName,
  ]);
  assert.equal(calls[0].env.GH_TOKEN, secretToken);
  assert.equal(calls[0].env.DENV_BUNDLE_TOKEN, undefined);
  assert.equal(calls[0].args.join(' ').includes(secretToken), false);
  assert.equal(stdout.includes(secretToken), false);
  assert.equal(stderr.includes(secretToken), false);

  // 2. sync-denv-bundle.mjs --from-archive and --verify NEVER receive GH_TOKEN or DENV_BUNDLE_TOKEN.
  assert.ok(calls[1].args.includes('--from-archive'));
  assert.ok(calls[1].args.includes('--expected-sha256'));
  assert.equal(calls[1].env.GH_TOKEN, undefined);
  assert.equal(calls[1].env.DENV_BUNDLE_TOKEN, undefined);
  assert.ok(calls[2].args.includes('--verify'));
  assert.equal(calls[2].env.GH_TOKEN, undefined);
  assert.equal(calls[2].env.DENV_BUNDLE_TOKEN, undefined);

  // 3. Temp dir cleaned up in finally & output passes denvWindow.cjs verification.
  assert.ok(capturedTmpDir && !existsSync(capturedTmpDir));
  const verified = verifyDenvBundle(outDir);
  assert.equal(verified.ok, true);
  assert.equal(verified.version, '0.1.0-alpha.1');
});

test('fetchDenvBundleFromLock fails closed on sha256 mismatch and scrubs token from gh error messages', (t) => {
  const work = makeTempDir(t);
  const { archivePath, assetName } = buildSampleArchive(work);
  const lockPath = join(work, 'bad-sha.lock.json');
  const outDir = join(work, 'bad-out');
  const secretToken = 'github_pat_SECRET_SCRUB_TEST_999';

  writeFileSync(
    lockPath,
    JSON.stringify({
      schemaVersion: 1,
      repo: 'Tinadec/TinadecDenv',
      tag: 'v0.1.0-alpha.1',
      version: '0.1.0-alpha.1',
      asset: assetName,
      sha256: '0'.repeat(64),
    }),
    'utf8',
  );

  // SHA256 mismatch fails closed (exit 1) and cleans up tmpDir.
  let tmpSeen = null;
  let errOutput = '';
  const badShaCode = runCli(['--lock', lockPath, '--out-dir', outDir], {
    stdout: { write: () => {} },
    stderr: { write: (chunk) => { errOutput += chunk; } },
    env: { ...process.env, DENV_BUNDLE_TOKEN: secretToken },
    runCommand: (command, args, options) => {
      if (command === 'gh') {
        tmpSeen = args[args.indexOf('--dir') + 1];
        copyFileSync(archivePath, join(tmpSeen, assetName));
        return { status: 0, stdout: '', stderr: '' };
      }
      return spawnSync(command, args, { encoding: 'utf8', windowsHide: true, env: options.env });
    },
  });
  assert.equal(badShaCode, 1);
  assert.match(errOutput, /SHA256 mismatch/);
  assert.ok(tmpSeen && !existsSync(tmpSeen));
  assert.equal(existsSync(outDir), false);

  // gh error containing token has token scrubbed before printing.
  let ghErrOut = '';
  const ghFailCode = runCli(['--lock', lockPath, '--out-dir', outDir], {
    stdout: { write: () => {} },
    stderr: { write: (chunk) => { ghErrOut += chunk; } },
    env: { ...process.env, DENV_BUNDLE_TOKEN: secretToken },
    runCommand: () => ({ status: 1, stdout: '', stderr: `auth failed for ${secretToken}` }),
  });
  assert.equal(ghFailCode, 1);
  assert.equal(ghErrOut.includes(secretToken), false);
  assert.match(ghErrOut, /\[REDACTED\]/);

  // Invalid asset traversal pattern in lockfile is rejected immediately.
  const badAssetLock = join(work, 'bad-asset.lock.json');
  writeFileSync(
    badAssetLock,
    JSON.stringify({
      schemaVersion: 1,
      repo: 'Tinadec/TinadecDenv',
      tag: 'v0.1.0-alpha.1',
      version: '0.1.0-alpha.1',
      asset: '../evil.tar.gz',
      sha256: 'a'.repeat(64),
    }),
    'utf8',
  );
  assert.throws(
    () =>
      fetchDenvBundleFromLock({
        lockPath: badAssetLock,
        outDir,
        env: { DENV_BUNDLE_TOKEN: secretToken },
        runCommand: () => {
          throw new Error('must not run');
        },
      }),
    /Invalid lockfile asset/,
  );
});
