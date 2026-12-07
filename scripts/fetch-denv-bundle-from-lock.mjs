#!/usr/bin/env node
/**
 * Fetch and verify a pinned precompiled TinadecDenv bundle from a private GitHub Release
 * using `apps/desktop/denv-bundle.lock.json` and `process.env.DENV_BUNDLE_TOKEN`.
 *
 * Security & open-source build contract:
 * - Community / unconfigured builds (empty lockfile fields OR unset `DENV_BUNDLE_TOKEN`):
 *   prints `Skipping Denv bundle fetch (community/unconfigured build)` and exits 0.
 * - Official builds: downloads strictly via `gh release download` with `GH_TOKEN` passed
 *   ONLY via child process env (never logged, never placed in URLs or args), verifies the
 *   pinned SHA256 via `scripts/sync-denv-bundle.mjs --from-archive --expected-sha256`,
 *   runs `--verify`, cleans up temp dirs in `finally`, and fails closed (exit 1) on any error.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_LOCK_PATH = resolve(SCRIPT_DIR, '..', 'apps', 'desktop', 'denv-bundle.lock.json');
export const DEFAULT_OUT_DIR = resolve(SCRIPT_DIR, '..', 'apps', 'desktop', 'resources', 'denv');
export const SYNC_SCRIPT_PATH = resolve(SCRIPT_DIR, 'sync-denv-bundle.mjs');
export const SKIP_MESSAGE = 'Skipping Denv bundle fetch (community/unconfigured build)';

const REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const TAG_RE = /^[A-Za-z0-9._/+:-]{1,128}$/;
const ASSET_RE = /^[A-Za-z0-9._-]{1,200}$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;

function scrubSecret(text, secret) {
  const raw = String(text ?? '');
  if (!secret) return raw;
  return raw.split(secret).join('[REDACTED]');
}

export function readLockfile(lockPath = DEFAULT_LOCK_PATH) {
  const resolvedPath = resolve(lockPath);
  if (!existsSync(resolvedPath)) {
    throw new Error(`Lockfile not found: ${resolvedPath}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(resolvedPath, 'utf8'));
  } catch (error) {
    throw new Error(`Invalid JSON in lockfile ${resolvedPath}: ${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Lockfile must be a JSON object: ${resolvedPath}`);
  }
  if (parsed.schemaVersion !== 1) {
    throw new Error(`Unsupported lockfile schemaVersion: ${String(parsed.schemaVersion)}`);
  }
  return {
    schemaVersion: 1,
    repo: typeof parsed.repo === 'string' ? parsed.repo.trim() : '',
    tag: typeof parsed.tag === 'string' ? parsed.tag.trim() : '',
    version: typeof parsed.version === 'string' ? parsed.version.trim() : '',
    asset: typeof parsed.asset === 'string' ? parsed.asset.trim() : '',
    sha256: typeof parsed.sha256 === 'string' ? parsed.sha256.trim().toLowerCase() : '',
  };
}

function buildSanitizedChildEnv(baseEnv, extra = {}) {
  const clean = { ...(baseEnv || {}) };
  delete clean.DENV_BUNDLE_TOKEN;
  delete clean.GH_TOKEN;
  delete clean.GITHUB_TOKEN;
  delete clean.TINADEC_HOST_CONTROL_TOKEN;
  delete clean.ELECTRON_RUN_AS_NODE;
  return { ...clean, ...extra };
}

function defaultRunCommand(command, args, options) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    windowsHide: true,
    ...options,
  });
}

export function fetchDenvBundleFromLock({
  lockPath = DEFAULT_LOCK_PATH,
  outDir = DEFAULT_OUT_DIR,
  syncScriptPath = SYNC_SCRIPT_PATH,
  env = process.env,
  runCommand = defaultRunCommand,
  nodeExecutable = process.execPath,
} = {}) {
  const lock = readLockfile(lockPath);
  const token = typeof env?.DENV_BUNDLE_TOKEN === 'string' ? env.DENV_BUNDLE_TOKEN.trim() : '';

  if (!lock.tag || !lock.asset || !lock.sha256 || !token) {
    return {
      ok: true,
      skipped: true,
      message: SKIP_MESSAGE,
      lockPath: resolve(lockPath),
      outDir: resolve(outDir),
    };
  }

  if (!REPO_RE.test(lock.repo)) {
    throw new Error(`Invalid lockfile repo: '${lock.repo}'`);
  }
  if (!TAG_RE.test(lock.tag)) {
    throw new Error(`Invalid lockfile tag: '${lock.tag}'`);
  }
  if (!ASSET_RE.test(lock.asset) || lock.asset === '.' || lock.asset === '..') {
    throw new Error(`Invalid lockfile asset filename: '${lock.asset}'`);
  }
  if (!SHA256_RE.test(lock.sha256)) {
    throw new Error('Invalid lockfile sha256: expected a 64-character hex digest.');
  }

  const resolvedOutDir = resolve(outDir);
  const tmpDir = mkdtempSync(join(tmpdir(), 'tinadec-denv-lock-'));
  try {
    // 1. Download pinned release asset via gh CLI, passing token ONLY via child env.
    const ghArgs = [
      'release',
      'download',
      lock.tag,
      '--repo',
      lock.repo,
      '--pattern',
      lock.asset,
      '--dir',
      tmpDir,
    ];
    const ghResult = runCommand('gh', ghArgs, {
      env: buildSanitizedChildEnv(env, { GH_TOKEN: token }),
    });
    if (ghResult.error) {
      throw new Error(`Failed to execute gh CLI: ${scrubSecret(ghResult.error.message, token)}`);
    }
    if (ghResult.status !== 0) {
      const detail = scrubSecret((ghResult.stderr || ghResult.stdout || '').trim(), token);
      throw new Error(`gh release download failed (exit ${ghResult.status})${detail ? `: ${detail}` : ''}`);
    }

    const downloadedArchive = join(tmpDir, lock.asset);
    if (!existsSync(downloadedArchive) || !statSync(downloadedArchive).isFile()) {
      throw new Error(`Downloaded archive missing after gh release download: ${lock.asset}`);
    }

    // 2. Extract and verify SHA256 via sync-denv-bundle.mjs --from-archive (without passing token!).
    const syncArgs = [
      resolve(syncScriptPath),
      '--from-archive',
      downloadedArchive,
      '--expected-sha256',
      lock.sha256,
      '--out-dir',
      resolvedOutDir,
      ...(lock.version ? ['--version', lock.version] : []),
    ];
    const syncResult = runCommand(nodeExecutable, syncArgs, {
      env: buildSanitizedChildEnv(env),
    });
    if (syncResult.error) {
      throw new Error(`Failed to execute sync-denv-bundle.mjs: ${scrubSecret(syncResult.error.message, token)}`);
    }
    if (syncResult.status !== 0) {
      const detail = scrubSecret((syncResult.stderr || syncResult.stdout || '').trim(), token);
      throw new Error(`sync-denv-bundle.mjs --from-archive failed (exit ${syncResult.status})${detail ? `: ${detail}` : ''}`);
    }

    // 3. Re-verify installed bundle via sync-denv-bundle.mjs --verify.
    const verifyArgs = [resolve(syncScriptPath), '--verify', resolvedOutDir];
    const verifyResult = runCommand(nodeExecutable, verifyArgs, {
      env: buildSanitizedChildEnv(env),
    });
    if (verifyResult.error) {
      throw new Error(`Failed to execute sync-denv-bundle.mjs --verify: ${scrubSecret(verifyResult.error.message, token)}`);
    }
    if (verifyResult.status !== 0) {
      const detail = scrubSecret((verifyResult.stderr || verifyResult.stdout || '').trim(), token);
      throw new Error(`sync-denv-bundle.mjs --verify failed (exit ${verifyResult.status})${detail ? `: ${detail}` : ''}`);
    }

    return {
      ok: true,
      skipped: false,
      repo: lock.repo,
      tag: lock.tag,
      version: lock.version || null,
      asset: lock.asset,
      sha256: lock.sha256,
      outDir: resolvedOutDir,
    };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function parseCliArgs(argv) {
  const args = {
    lockPath: DEFAULT_LOCK_PATH,
    outDir: DEFAULT_OUT_DIR,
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
      case '--lock':
        args.lockPath = nextValue();
        break;
      case '--out-dir':
        args.outDir = nextValue();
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
    '  node scripts/fetch-denv-bundle-from-lock.mjs [--lock <path>] [--out-dir <dir>] [--json]',
    '',
    'Options:',
    `  --lock <path>     Lockfile path (default: ${DEFAULT_LOCK_PATH})`,
    `  --out-dir <dir>   Output bundle directory (default: ${DEFAULT_OUT_DIR})`,
    '  --json            Print machine-readable JSON result',
  ].join('\n');
}

export function runCli(
  argv,
  { stdout = process.stdout, stderr = process.stderr, env = process.env, runCommand = defaultRunCommand } = {},
) {
  let args;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    stderr.write(`[fetch-denv-bundle] ${error.message}\n${usageText()}\n`);
    return 1;
  }

  if (args.help) {
    stdout.write(`${usageText()}\n`);
    return 0;
  }

  try {
    const result = fetchDenvBundleFromLock({
      lockPath: args.lockPath,
      outDir: args.outDir,
      env,
      runCommand,
    });
    if (args.json) {
      stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else if (result.skipped) {
      stdout.write(`${SKIP_MESSAGE}\n`);
    } else {
      stdout.write(
        `[fetch-denv-bundle] Installed & verified ${result.asset} (${result.repo}@${result.tag}) into ${result.outDir}\n`,
      );
    }
    return 0;
  } catch (error) {
    const safeMsg = scrubSecret(error?.message ?? String(error), env?.DENV_BUNDLE_TOKEN);
    if (args.json) {
      stderr.write(`${JSON.stringify({ ok: false, message: safeMsg })}\n`);
    } else {
      stderr.write(`[fetch-denv-bundle] ERROR: ${safeMsg}\n`);
    }
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const exitCode = runCli(process.argv.slice(2));
  process.exit(exitCode);
}
