#!/usr/bin/env node
/**
 * `npm run dev` / `bun run dev` 的前置守卫：
 * 1. 回收上一次 dev 运行残留在本项目 dev 端口（48730 / 48731 / 5173）上的进程。
 * 2. 扫描并回收本仓库遗留的孤儿进程（如 `e2e:client` 异常退出后残留在随机端口上的
 *    `dotnet TinadecCore.Api.dll`、`scripts/model-fixture.mjs`、`TinadecGateway/src/index.ts`、
 *    以及 `TinadecCore.Api.exe`），避免 DLL 文件锁导致 `MSB3026`/`MSB3027`。
 *
 * 严格作用域：
 * - 仅回收命令行或可执行路径明确归属本仓库绝对根路径的孤儿进程，或占用了本仓库 dev 端口的自有进程；
 * - 仓库之外的 `dotnet` / `bun` / `node` 进程绝不误杀；
 * - 回收在 Windows 使用 `taskkill /PID <pid> /T /F`（POSIX 使用进程树 SIGTERM -> SIGKILL），并校验进程已退出。
 * - 环境变量 `TINADEC_DEV_PORT_GUARD=report` 只报告不回收；`=off` 完全跳过。
 */
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PORTS = [48730, 48731, 5173, 9222];
// 9222 是 Electron 的远程调试口，不是服务监听端口：它被占着不会让 dev 启动失败，
// 只影响 DevTools 能不能连上。所以它不参与“要不要阻塞启动”的判断。
export const BLOCKING_PORTS = [48730, 48731, 5173];
export const PORT_LABELS = {
  48730: 'Gateway',
  48731: 'Core',
  5173: 'Vite dev server',
  9222: 'Electron DevTools',
};

const CANDIDATE_WIN_IMAGES = ['TinadecCore.Api.exe', 'dotnet.exe', 'bun.exe', 'node.exe'];

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isWindowsStylePath(value) {
  return /^[a-z]:[\\/]/i.test(value) || value.startsWith('\\\\');
}

function normalizeSlashes(value) {
  return String(value ?? '').replace(/\\/g, '/');
}

export function normalizePathForMatch(value, caseInsensitive = process.platform === 'win32') {
  let normalized = normalizeSlashes(value).trim();
  while (normalized.length > 1 && normalized.endsWith('/')) {
    // Keep drive roots like "c:/" intact
    if (/^[a-z]:\/$/i.test(normalized)) break;
    normalized = normalized.slice(0, -1);
  }
  return caseInsensitive ? normalized.toLowerCase() : normalized;
}

function extractProcessBaseName(proc) {
  const candidates = [proc?.name, proc?.execPath];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const cleaned = normalizeSlashes(String(candidate)).replace(/^["']|["']$/g, '');
    const base = cleaned.split('/').pop();
    if (base) return base.toLowerCase();
  }
  const cmdline = String(proc?.cmdline ?? '').trim();
  if (!cmdline) return '';
  const firstTokenMatch = /^(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(cmdline);
  const firstToken = firstTokenMatch?.[1] ?? firstTokenMatch?.[2] ?? firstTokenMatch?.[3] ?? '';
  return normalizeSlashes(firstToken).split('/').pop().toLowerCase();
}

export function containsRepoRootPrefix(text, repoRoot, options = {}) {
  if (!text || !repoRoot) return false;
  const caseInsensitive = options.caseInsensitive ?? isWindowsStylePath(repoRoot);
  const normRoot = normalizePathForMatch(repoRoot, caseInsensitive);
  if (!normRoot) return false;
  const hay = caseInsensitive ? normalizeSlashes(text).toLowerCase() : normalizeSlashes(text);
  const escaped = escapeRegex(normRoot);
  const pattern = new RegExp(`(?:^|[\\s"'=])${escaped}(?:/|$|[\\s"'])`);
  return pattern.test(hay);
}

function matchesRepoFilePattern(text, normRoot, suffixPattern, caseInsensitive) {
  if (!text || !normRoot) return false;
  const hay = caseInsensitive ? normalizeSlashes(text).toLowerCase() : normalizeSlashes(text);
  const escapedRoot = escapeRegex(normRoot);
  const suffixSource = suffixPattern.source;
  // Support quoted paths (which may contain spaces) and unquoted paths.
  // Keep normRoot matching case-sensitive on POSIX by matching prefix literally
  // when caseInsensitive is false and allowing suffix case-insensitivity safely.
  const quotedDouble = new RegExp(`"${escapedRoot}/[^"]*${suffixSource}"`, caseInsensitive ? 'i' : '');
  const quotedSingle = new RegExp(`'${escapedRoot}/[^']*${suffixSource}'`, caseInsensitive ? 'i' : '');
  const unquoted = new RegExp(`(?:^|[\\s=])${escapedRoot}/[^\\s"']*${suffixSource}(?=$|[\\s"'])`, caseInsensitive ? 'i' : '');
  return quotedDouble.test(hay) || quotedSingle.test(hay) || unquoted.test(hay);
}

/**
 * Pure classifier for orphan processes that belong strictly to `repoRoot` and
 * can hold DLL/DB/port locks (e.g. leftover `e2e:client` processes on random ports).
 *
 * Returns a concise human-readable reason label when the process is a repo orphan,
 * or `null` when it must NOT be touched.
 */
export function classifyOrphanRepoProcess(proc, repoRoot, options = {}) {
  if (!proc || !repoRoot) return null;
  const pid = Number(proc.pid);
  if (!Number.isInteger(pid) || pid <= 0) return null;

  const selfPid = options.selfPid ?? process.pid;
  const excludePids = options.excludePids ? new Set(options.excludePids) : null;
  if (pid === selfPid || excludePids?.has(pid)) return null;

  const caseInsensitive = options.caseInsensitive ?? isWindowsStylePath(repoRoot);
  const normRoot = normalizePathForMatch(repoRoot, caseInsensitive);
  if (!normRoot) return null;

  const name = extractProcessBaseName(proc);
  const cmdline = normalizeSlashes(proc.cmdline ?? '');
  const execPath = normalizeSlashes(proc.execPath ?? '');

  const hasRepoRootInCmd = containsRepoRootPrefix(cmdline, repoRoot, { caseInsensitive });
  const hasRepoRootInExec = containsRepoRootPrefix(execPath, repoRoot, { caseInsensitive });

  // 1. Native Core apphost (`TinadecCore.Api.exe` / `TinadecCore.Api`) strictly inside this repo
  if ((name === 'tinadeccore.api.exe' || name === 'tinadeccore.api') && (hasRepoRootInExec || hasRepoRootInCmd)) {
    return 'Core (TinadecCore.Api)';
  }

  // 2. `dotnet` / `dotnet.exe` running THIS repo's `TinadecCore.Api.dll` (any random port / tmp-client-port-*)
  if (name === 'dotnet.exe' || name === 'dotnet') {
    const dllInRepoPath = matchesRepoFilePattern(cmdline, normRoot, /TinadecCore\.Api\.dll/, caseInsensitive)
      || (caseInsensitive && matchesRepoFilePattern(cmdline, normRoot, /tinadeccore\.api\.dll/, true));
    const dllWithRepoArg = hasRepoRootInCmd && /(?:^|[\s"'/])TinadecCore\.Api\.dll(?=$|[\s"'])/i.test(cmdline);
    if (dllInRepoPath || dllWithRepoArg) {
      return 'Core DLL (orphan E2E)';
    }
    return null;
  }

  // 3. `bun` / `node` running THIS repo's `scripts/model-fixture.mjs` or `TinadecGateway/src/index.ts`
  if (name === 'bun.exe' || name === 'bun' || name === 'node.exe' || name === 'node') {
    const fixtureInRepoPath = matchesRepoFilePattern(
      cmdline,
      normRoot,
      /(?:scripts|tests\/e2e\/client-port)\/model-fixture\.mjs/,
      caseInsensitive,
    );
    const fixtureWithRepoArg = hasRepoRootInCmd && /(?:^|[\s"'/])model-fixture\.mjs(?=$|[\s"'])/i.test(cmdline);
    if (fixtureInRepoPath || fixtureWithRepoArg) {
      return 'Model fixture (orphan E2E)';
    }

    const gatewayInRepoPath = matchesRepoFilePattern(
      cmdline,
      normRoot,
      /TinadecGateway\/src\/index\.ts/,
      caseInsensitive,
    );
    if (gatewayInRepoPath) {
      return 'Gateway (orphan E2E)';
    }

    const hasRepoClientPortScope = matchesRepoFilePattern(
      cmdline,
      normRoot,
      /tmp-client-port-[^\s"']+/,
      caseInsensitive,
    );
    if (hasRepoClientPortScope && /(?:^|[\s"'/])(?:TinadecGateway\/)?src\/index\.ts(?=$|[\s"'])/i.test(cmdline)) {
      return 'Gateway (orphan E2E)';
    }

    return null;
  }

  return null;
}

/**
 * Pure predicate used by dev-port-guard and unit tests to decide whether a running
 * process is an orphan process belonging strictly to `repoRoot`.
 */
export function isOrphanRepoProcess(proc, repoRoot, options = {}) {
  return Boolean(classifyOrphanRepoProcess(proc, repoRoot, options));
}

/**
 * Decides whether a port listener (or stalled TinadecCore.Api.exe) belongs to this repo.
 */
export function isOwnDevProcess(listener, repoRoot, options = {}) {
  if (!listener || !repoRoot) return false;
  const pid = Number(listener.pid);
  const selfPid = options.selfPid ?? process.pid;
  const excludePids = options.excludePids ? new Set(options.excludePids) : null;
  if (Number.isInteger(pid) && (pid === selfPid || excludePids?.has(pid))) return false;

  if (isOrphanRepoProcess(listener, repoRoot, options)) return true;

  const caseInsensitive = options.caseInsensitive ?? isWindowsStylePath(repoRoot);
  const name = extractProcessBaseName(listener);
  const cmdline = normalizeSlashes(listener.cmdline ?? '');
  const execPath = normalizeSlashes(listener.execPath ?? '');

  if (
    containsRepoRootPrefix(execPath, repoRoot, { caseInsensitive }) ||
    containsRepoRootPrefix(cmdline, repoRoot, { caseInsensitive })
  ) {
    return true;
  }

  // 未监听端口的外部仓库进程（如其他分支/实例）绝不误杀
  if (!listener.port || listener.port === 0) return false;
  if ((name === 'tinadeccore.api.exe' || name === 'tinadeccore.api') && !execPath && !cmdline) return true;
  if ((name === 'bun.exe' || name === 'bun') && /--watch\s+src\/index\.ts(?=$|[\s"'])/i.test(cmdline)) return true;
  return false;
}

/**
 * Parse `ps -eo pid=,comm=,args=` output on POSIX into normalized process descriptors.
 */
export function parsePosixProcessList(raw) {
  if (!raw) return [];
  const results = [];
  for (const line of String(raw).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^(\d+)\s+(\S+)(?:\s+(.*))?$/.exec(trimmed);
    if (!match) continue;
    const pid = Number(match[1]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const name = match[2];
    const cmdline = (match[3] ?? '').trim();
    results.push({ pid, name, execPath: '', cmdline });
  }
  return results;
}

/**
 * Parse PowerShell `ConvertTo-Json` output safely (array, single object, or empty).
 */
export function parseWindowsProcessJson(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed || trimmed === 'null') return [];
  const parsed = JSON.parse(trimmed);
  return Array.isArray(parsed) ? parsed : [parsed];
}

/**
 * Pure guard planner: merges port listeners and process scan results into
 * `{ toReclaim, foreign, advisory }` without executing side effects.
 */
export function evaluateGuard({
  listeners = [],
  processes = [],
  repoRoot,
  selfPid = process.pid,
  excludePids = [],
  caseInsensitive,
}) {
  const opts = { selfPid, excludePids, caseInsensitive };
  const toReclaim = [];
  const foreign = [];
  const advisory = [];
  const reclaimedPids = new Set();

  for (const listener of listeners) {
    const pid = Number(listener.pid);
    const port = Number(listener.port) || 0;
    const orphanReason = classifyOrphanRepoProcess(listener, repoRoot, opts);
    const label = port === 0
      ? (orphanReason ?? 'Core (未完成启动残留)')
      : (PORT_LABELS[port] ?? 'dev service');
    const who = `${listener.name ?? 'unknown'} (pid ${pid})`;

    if (!isOwnDevProcess(listener, repoRoot, opts)) {
      if (port === 0) continue;
      if (port === 9222) {
        advisory.push({ ...listener, pid, port, label, who });
        continue;
      }
      foreign.push({ ...listener, pid, port, label, who });
      continue;
    }

    if (!Number.isInteger(pid) || pid <= 0 || reclaimedPids.has(pid)) continue;
    reclaimedPids.add(pid);
    toReclaim.push({ ...listener, pid, port, label, who });
  }

  for (const proc of processes) {
    const pid = Number(proc.pid);
    if (!Number.isInteger(pid) || pid <= 0 || reclaimedPids.has(pid)) continue;
    const reason = classifyOrphanRepoProcess(proc, repoRoot, opts);
    if (!reason) continue;
    reclaimedPids.add(pid);
    const who = `${proc.name ?? 'unknown'} (pid ${pid})`;
    toReclaim.push({ ...proc, pid, port: 0, label: reason, who });
  }

  return { toReclaim, foreign, advisory };
}

function runCommand(command, args) {
  try {
    return execFileSync(command, args, {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function sleepSync(ms) {
  if (ms <= 0) return;
  const arr = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(arr, 0, 0, ms);
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function listPosixDescendants(rootPid) {
  const raw = runCommand('ps', ['-eo', 'pid=,ppid=']);
  if (!raw) return [];
  const childrenByParent = new Map();
  for (const line of raw.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    if (!childrenByParent.has(ppid)) childrenByParent.set(ppid, []);
    childrenByParent.get(ppid).push(pid);
  }
  const descendants = [];
  const stack = [...(childrenByParent.get(rootPid) ?? [])];
  const visited = new Set([rootPid]);
  while (stack.length > 0) {
    const current = stack.pop();
    if (visited.has(current)) continue;
    visited.add(current);
    descendants.push(current);
    for (const child of childrenByParent.get(current) ?? []) stack.push(child);
  }
  return descendants;
}

export function terminateProcessTree(pid, options = {}) {
  const platform = options.platform ?? process.platform;
  const waitTimeoutMs = options.waitTimeoutMs ?? 3000;
  const pollIntervalMs = options.pollIntervalMs ?? 100;
  const checkAlive = options.isAlive ?? isProcessAlive;
  const execKill = options.execKill ?? ((cmd, args) => runCommand(cmd, args));
  const wait = options.sleep ?? sleepSync;

  if (!Number.isInteger(pid) || pid <= 0) return { pid, exited: true };

  if (platform === 'win32') {
    execKill('taskkill', ['/PID', String(pid), '/T', '/F']);
  } else {
    const targets = [...listPosixDescendants(pid).reverse(), pid];
    for (const target of targets) {
      try { process.kill(target, 'SIGTERM'); } catch {}
    }
    const graceDeadline = Date.now() + Math.min(1000, waitTimeoutMs);
    while (checkAlive(pid) && Date.now() < graceDeadline) {
      wait(pollIntervalMs);
    }
    if (checkAlive(pid)) {
      const remaining = [...listPosixDescendants(pid).reverse(), pid];
      for (const target of remaining) {
        try { process.kill(target, 'SIGKILL'); } catch {}
      }
    }
  }

  const deadline = Date.now() + waitTimeoutMs;
  while (checkAlive(pid) && Date.now() < deadline) {
    wait(pollIntervalMs);
  }
  return { pid, exited: !checkAlive(pid) };
}

function listeningDevPortsWindows() {
  const raw = runCommand('netstat', ['-ano', '-p', 'TCP']);
  if (!raw) return null; // 查不到就按「不知道」处理，走完整检查
  const listening = new Set();
  for (const line of raw.split(/\r?\n/)) {
    const match = /^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+\d+\s*$/i.exec(line);
    if (match) listening.add(Number(match[1]));
  }
  return listening;
}

function hasWindowsCandidateProcesses(excludePids) {
  // Check via fast tasklist whether any TinadecCore.Api.exe, dotnet.exe, or non-self bun/node exist
  for (const image of CANDIDATE_WIN_IMAGES) {
    const raw = runCommand('tasklist', ['/FI', `IMAGENAME eq ${image}`, '/FO', 'CSV', '/NH']);
    if (!raw) continue;
    for (const line of raw.split(/\r?\n/)) {
      const match = /^"([^"]+)","(\d+)"/.exec(line.trim());
      if (!match) continue;
      const pid = Number(match[2]);
      if (!excludePids.has(pid)) return true;
    }
  }
  return false;
}

function queryWindowsState(includePortQuery) {
  const filterClause = CANDIDATE_WIN_IMAGES.map((img) => `Name=''${img}''`).join(' OR ');
  const parts = ['$listeners = @();', '$processes = @();'];

  if (includePortQuery) {
    parts.push(
      `$ports = ${PORTS.join(',')};`,
      'Get-NetTCPConnection -State Listen -LocalPort $ports -ErrorAction SilentlyContinue |',
      "ForEach-Object { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $_.OwningProcess) -ErrorAction SilentlyContinue;",
      '$listeners += [pscustomobject]@{ port = [int]$_.LocalPort; pid = [int]$_.OwningProcess; name = $p.Name; execPath = $p.ExecutablePath; cmdline = $p.CommandLine } };',
    );
  }

  parts.push(
    `Get-CimInstance Win32_Process -Filter '${filterClause}' -ErrorAction SilentlyContinue |`,
    'ForEach-Object { $processes += [pscustomobject]@{ pid = [int]$_.ProcessId; name = $_.Name; execPath = $_.ExecutablePath; cmdline = $_.CommandLine } };',
    '[pscustomobject]@{ listeners = @($listeners); processes = @($processes) } | ConvertTo-Json -Depth 4 -Compress',
  );

  const raw = runCommand('powershell', ['-NoProfile', '-NonInteractive', '-Command', parts.join(' ')]);
  if (!raw || raw === 'null') return null;
  try {
    const parsed = JSON.parse(raw);
    const toArray = (value) => (Array.isArray(value) ? value : value ? [value] : []);
    return {
      listeners: toArray(parsed?.listeners),
      processes: toArray(parsed?.processes),
    };
  } catch {
    return null;
  }
}

function queryPosixListeners() {
  const raw = runCommand('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcn']);
  if (!raw) return [];
  const listeners = [];
  let currentPid = 0;
  let currentName = '';
  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    const tag = line[0];
    const value = line.slice(1);
    if (tag === 'p') {
      currentPid = Number(value) || 0;
      currentName = '';
    } else if (tag === 'c') {
      currentName = value;
    } else if (tag === 'n' && currentPid > 0) {
      const portMatch = /:(\d+)$/.exec(value);
      if (!portMatch) continue;
      const port = Number(portMatch[1]);
      if (PORTS.includes(port)) {
        listeners.push({ port, pid: currentPid, name: currentName, execPath: '', cmdline: '' });
      }
    }
  }
  return listeners;
}

function queryPosixState() {
  const psRaw = runCommand('ps', ['-eo', 'pid=,comm=,args=']);
  const processes = parsePosixProcessList(psRaw);
  const byPid = new Map(processes.map((proc) => [proc.pid, proc]));
  const listeners = queryPosixListeners().map((listener) => {
    const full = byPid.get(listener.pid);
    return full
      ? { ...listener, name: full.name || listener.name, cmdline: full.cmdline }
      : listener;
  });
  return { listeners, processes };
}

export function isMainModule(metaUrl, argv1 = process.argv[1], platform = process.platform) {
  if (!argv1) return false;
  const a = resolve(argv1);
  const b = fileURLToPath(metaUrl);
  return platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function main(options = {}) {
  const repoRoot = options.repoRoot ?? resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const mode = (env.TINADEC_DEV_PORT_GUARD ?? '').trim().toLowerCase();

  if (['off', '0', 'false', 'no'].includes(mode)) {
    console.log('[dev-port-guard] skipped (TINADEC_DEV_PORT_GUARD=off)');
    return 0;
  }

  const reportOnly = mode === 'report';
  const excludePids = new Set([process.pid, process.ppid].filter((id) => Number.isInteger(id) && id > 0));

  let state = null;
  if (platform === 'win32') {
    const listeningPorts = listeningDevPortsWindows();
    const hasBlockingPort = listeningPorts === null || BLOCKING_PORTS.some((port) => listeningPorts.has(port));
    const hasCandidates = hasWindowsCandidateProcesses(excludePids);

    if (!hasBlockingPort && !hasCandidates) {
      if (listeningPorts?.has(9222)) {
        console.log('[dev-port-guard] 端口 9222（Electron DevTools）已被占用，不影响 dev 启动，跳过检查。');
      }
      return 0;
    }

    state = queryWindowsState(hasBlockingPort || Boolean(listeningPorts?.has(9222)));
    if (!state) {
      console.log('[dev-port-guard] 无法解析进程/端口查询结果，跳过检查。');
      return 0;
    }
  } else {
    state = queryPosixState();
  }

  const { toReclaim, foreign, advisory } = evaluateGuard({
    listeners: state.listeners,
    processes: state.processes,
    repoRoot,
    selfPid: process.pid,
    excludePids: [...excludePids],
  });

  if (toReclaim.length === 0 && foreign.length === 0 && advisory.length === 0) {
    return 0;
  }

  const failedKills = [];
  for (const item of toReclaim) {
    if (!reportOnly) {
      const outcome = terminateProcessTree(item.pid, { platform });
      if (!outcome.exited) failedKills.push(item);
    }
    const verb = reportOnly ? '发现残留' : '已回收';
    const target = item.port === 0 ? item.label : `端口 ${item.port}（${item.label}）`;
    console.log(`[dev-port-guard] ${verb}${target}：${item.who}`);
  }

  if (toReclaim.length > 0 && reportOnly) {
    console.log('[dev-port-guard] report 模式不回收，以上端口/孤儿进程仍存在，停止启动。');
    console.log('[dev-port-guard] 需要自动回收时去掉 TINADEC_DEV_PORT_GUARD=report 再运行 `bun run dev`。');
    return 1;
  }
  if (failedKills.length > 0) {
    console.log('[dev-port-guard] 以下残留进程未在超时内退出，已停止启动：');
    for (const item of failedKills) {
      console.log(`[dev-port-guard]   ${item.label} <- ${item.who}`);
    }
    return 1;
  }
  if (toReclaim.length > 0) {
    console.log('[dev-port-guard] 上一次运行的残留进程已干净退出，继续启动。');
  }
  for (const item of advisory) {
    console.log(`[dev-port-guard] 端口 ${item.port}（${item.label}）被 ${item.who} 占用：不影响 dev 启动，只影响 DevTools。`);
  }
  if (foreign.length > 0) {
    console.log('[dev-port-guard] 以下端口被本仓库之外的进程占用，已停止启动：');
    for (const item of foreign) {
      console.log(`[dev-port-guard]   端口 ${item.port}（${item.label}）<- ${item.who}`);
    }
    console.log('[dev-port-guard] 请自行确认后释放，例如：taskkill /PID <pid> /T /F');
    return 1;
  }

  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exit(main());
}
