import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyOrphanRepoProcess,
  evaluateGuard,
  isOrphanRepoProcess,
  isOwnDevProcess,
  parsePosixProcessList,
  parseWindowsProcessJson,
  terminateProcessTree,
} from './dev-port-guard.mjs';

const WIN_REPO = 'C:\\git\\agent\\TinadecOffice';
const POSIX_REPO = '/home/dev/TinadecOffice';

test('isOrphanRepoProcess matches repo dotnet TinadecCore.Api.dll on any random port', () => {
  const proc = {
    pid: 41234,
    name: 'dotnet.exe',
    execPath: 'C:\\Program Files\\dotnet\\dotnet.exe',
    cmdline:
      '"C:\\Program Files\\dotnet\\dotnet.exe" C:\\git\\agent\\TinadecOffice\\TinadecCore\\Api\\bin\\Debug\\net11.0\\TinadecCore.Api.dll --urls http://127.0.0.1:55879 --TinadecPersistence:Sqlite:DatabasePath=C:\\git\\agent\\TinadecOffice\\tmp-client-port-iZ7RSw\\tinadec.db',
  };
  assert.equal(isOrphanRepoProcess(proc, WIN_REPO, { selfPid: 99999 }), true);
  assert.equal(classifyOrphanRepoProcess(proc, WIN_REPO, { selfPid: 99999 }), 'Core DLL (orphan E2E)');
});

test('isOrphanRepoProcess matches POSIX dotnet TinadecCore.Api.dll and respects POSIX case sensitivity', () => {
  const matchProc = {
    pid: 5100,
    name: 'dotnet',
    cmdline: 'dotnet /home/dev/TinadecOffice/TinadecCore/Api/bin/Debug/net11.0/TinadecCore.Api.dll --urls http://127.0.0.1:55879',
  };
  const wrongCaseProc = {
    pid: 5101,
    name: 'dotnet',
    cmdline: 'dotnet /home/dev/tinadecoffice/TinadecCore/Api/bin/Debug/net11.0/TinadecCore.Api.dll --urls http://127.0.0.1:55879',
  };
  assert.equal(isOrphanRepoProcess(matchProc, POSIX_REPO, { selfPid: 99999 }), true);
  assert.equal(isOrphanRepoProcess(wrongCaseProc, POSIX_REPO, { selfPid: 99999 }), false);
});

test('isOrphanRepoProcess matches repo scripts/model-fixture.mjs under bun and node', () => {
  const bunFixture = {
    pid: 42001,
    name: 'bun.exe',
    cmdline: '"C:\\Users\\dev\\.bun\\bin\\bun.exe" C:\\git\\agent\\TinadecOffice\\scripts\\model-fixture.mjs',
  };
  const nodeFixture = {
    pid: 42002,
    name: 'node.exe',
    cmdline: '"C:\\Program Files\\nodejs\\node.exe" "C:\\git\\agent\\TinadecOffice\\scripts\\model-fixture.mjs"',
  };
  assert.equal(isOrphanRepoProcess(bunFixture, WIN_REPO, { selfPid: 99999 }), true);
  assert.equal(isOrphanRepoProcess(nodeFixture, WIN_REPO, { selfPid: 99999 }), true);
});

test('isOrphanRepoProcess matches repo TinadecGateway/src/index.ts and tmp-client-port scoped gateway', () => {
  const absGateway = {
    pid: 43001,
    name: 'bun.exe',
    cmdline: '"C:\\Users\\dev\\.bun\\bin\\bun.exe" C:\\git\\agent\\TinadecOffice\\TinadecGateway\\src\\index.ts',
  };
  const scopedGateway = {
    pid: 43002,
    name: 'bun.exe',
    cmdline: 'bun src/index.ts --work-dir C:\\git\\agent\\TinadecOffice\\tmp-client-port-abc123',
  };
  assert.equal(isOrphanRepoProcess(absGateway, WIN_REPO, { selfPid: 99999 }), true);
  assert.equal(isOrphanRepoProcess(scopedGateway, WIN_REPO, { selfPid: 99999 }), true);
});

test('isOrphanRepoProcess handles quoted repo paths containing spaces', () => {
  const spaceRepo = 'C:\\Users\\My User\\TinadecOffice';
  const proc = {
    pid: 44001,
    name: 'dotnet.exe',
    cmdline: 'dotnet "C:\\Users\\My User\\TinadecOffice\\TinadecCore\\Api\\bin\\Debug\\net11.0\\TinadecCore.Api.dll" --urls http://127.0.0.1:50123',
  };
  assert.equal(isOrphanRepoProcess(proc, spaceRepo, { selfPid: 99999 }), true);
});

test('isOrphanRepoProcess rejects unrelated repos, prefix collisions, self PID, and unrelated bun/dotnet processes', () => {
  const cases = [
    // Unrelated repo dotnet TinadecCore.Api.dll
    {
      pid: 50001,
      name: 'dotnet.exe',
      cmdline: 'dotnet C:\\git\\other-project\\TinadecCore\\Api\\bin\\Debug\\net11.0\\TinadecCore.Api.dll --urls http://127.0.0.1:55879',
    },
    // Prefix collision repo (TinadecOffice-backup)
    {
      pid: 50002,
      name: 'dotnet.exe',
      cmdline: 'dotnet C:\\git\\agent\\TinadecOffice-backup\\TinadecCore\\Api\\bin\\Debug\\net11.0\\TinadecCore.Api.dll',
    },
    // Current PID (self) must NEVER match even if cmdline matched
    {
      pid: process.pid,
      name: 'bun.exe',
      cmdline: 'bun C:\\git\\agent\\TinadecOffice\\scripts\\model-fixture.mjs',
    },
    // Unrelated bun process
    {
      pid: 50003,
      name: 'bun.exe',
      cmdline: '"C:\\Users\\dev\\.bun\\bin\\bun.exe" e2e-suite/mocks/ldap.ts --port 13389',
    },
    // Relative bun src/index.ts with no repo root (could belong to another repo)
    {
      pid: 50004,
      name: 'bun.exe',
      cmdline: 'bun src/index.ts',
    },
    // Unrelated repo model-fixture.mjs
    {
      pid: 50005,
      name: 'node.exe',
      cmdline: 'node C:\\git\\other\\scripts\\model-fixture.mjs',
    },
    // Repo dev-port-guard itself
    {
      pid: 50006,
      name: 'node.exe',
      cmdline: 'node C:\\git\\agent\\TinadecOffice\\scripts\\dev-port-guard.mjs',
    },
    // Repo dotnet build (not TinadecCore.Api.dll)
    {
      pid: 50007,
      name: 'dotnet.exe',
      cmdline: 'dotnet build C:\\git\\agent\\TinadecOffice\\TinadecTools\\TinadecTools.csproj',
    },
  ];

  for (const proc of cases) {
    assert.equal(isOrphanRepoProcess(proc, WIN_REPO), false, `expected false for pid ${proc.pid}: ${proc.cmdline}`);
  }
});

test('isOwnDevProcess preserves port ownership rules while keeping port-0 foreign processes untouched', () => {
  const foreignCore = {
    port: 0,
    pid: 60001,
    name: 'TinadecCore.Api.exe',
    execPath: 'C:\\git\\other\\TinadecCore.Api.exe',
    cmdline: 'C:\\git\\other\\TinadecCore.Api.exe',
  };
  const ownWatchGateway = {
    port: 48730,
    pid: 60002,
    name: 'bun.exe',
    execPath: 'C:\\Users\\dev\\.bun\\bin\\bun.exe',
    cmdline: 'bun --watch src/index.ts',
  };
  assert.equal(isOwnDevProcess(foreignCore, WIN_REPO, { selfPid: 99999 }), false);
  assert.equal(isOwnDevProcess(ownWatchGateway, WIN_REPO, { selfPid: 99999 }), true);
});

test('evaluateGuard combines port listeners and orphan process scan, deduplicating PIDs and separating foreign/advisory', () => {
  const plan = evaluateGuard({
    repoRoot: WIN_REPO,
    selfPid: 99999,
    listeners: [
      { port: 48731, pid: 1001, name: 'TinadecCore.Api.exe', execPath: 'C:\\git\\agent\\TinadecOffice\\TinadecCore\\Api\\bin\\Debug\\net11.0\\TinadecCore.Api.exe', cmdline: '' },
      { port: 5173, pid: 2002, name: 'node.exe', execPath: 'C:\\Program Files\\nodejs\\node.exe', cmdline: 'node C:\\other-app\\vite.js' },
      { port: 9222, pid: 3003, name: 'chrome.exe', execPath: 'C:\\Program Files\\Google\\Chrome\\chrome.exe', cmdline: 'chrome --remote-debugging-port=9222' },
    ],
    processes: [
      // Duplicate of port listener 1001 -> must only appear once
      { pid: 1001, name: 'TinadecCore.Api.exe', execPath: 'C:\\git\\agent\\TinadecOffice\\TinadecCore\\Api\\bin\\Debug\\net11.0\\TinadecCore.Api.exe', cmdline: '' },
      // Random-port E2E orphan dotnet TinadecCore.Api.dll -> must be reclaimed!
      { pid: 4004, name: 'dotnet.exe', execPath: 'C:\\Program Files\\dotnet\\dotnet.exe', cmdline: 'dotnet C:\\git\\agent\\TinadecOffice\\TinadecCore\\Api\\bin\\Debug\\net11.0\\TinadecCore.Api.dll --urls http://127.0.0.1:55879' },
      // Random-port E2E orphan model-fixture -> must be reclaimed!
      { pid: 4005, name: 'bun.exe', execPath: 'C:\\Users\\dev\\.bun\\bin\\bun.exe', cmdline: 'bun C:\\git\\agent\\TinadecOffice\\scripts\\model-fixture.mjs' },
      // Unrelated user bun -> must NOT be touched!
      { pid: 5005, name: 'bun.exe', execPath: 'C:\\Users\\dev\\.bun\\bin\\bun.exe', cmdline: 'bun e2e-suite/mocks/ldap.ts --port 13389' },
    ],
  });

  assert.deepEqual(plan.toReclaim.map((p) => p.pid), [1001, 4004, 4005]);
  assert.deepEqual(plan.foreign.map((p) => p.pid), [2002]);
  assert.deepEqual(plan.advisory.map((p) => p.pid), [3003]);
});

test('parsePosixProcessList and parseWindowsProcessJson parse process listings accurately', () => {
  const posix = parsePosixProcessList([
    '  1234 dotnet   /usr/bin/dotnet /home/dev/TinadecOffice/TinadecCore/Api/bin/Debug/net11.0/TinadecCore.Api.dll --urls http://127.0.0.1:55879',
    '  5678 bun      bun /home/dev/TinadecOffice/scripts/model-fixture.mjs',
    '',
  ].join('\n'));
  assert.equal(posix.length, 2);
  assert.equal(posix[0].pid, 1234);
  assert.equal(posix[0].name, 'dotnet');
  assert.match(posix[0].cmdline, /TinadecCore\.Api\.dll/);

  assert.deepEqual(parseWindowsProcessJson(''), []);
  assert.deepEqual(parseWindowsProcessJson('null'), []);
  assert.equal(parseWindowsProcessJson('{"pid":42,"name":"dotnet.exe"}').length, 1);
  assert.equal(parseWindowsProcessJson('[{"pid":1},{"pid":2}]').length, 2);
});

test('terminateProcessTree runs taskkill /T /F on Windows and waits until process exits', () => {
  const calls = [];
  let aliveChecks = 0;
  const result = terminateProcessTree(7777, {
    platform: 'win32',
    execKill: (cmd, args) => { calls.push([cmd, args]); return ''; },
    isAlive: () => { aliveChecks += 1; return aliveChecks < 2; },
    sleep: () => {},
    waitTimeoutMs: 500,
    pollIntervalMs: 10,
  });

  assert.deepEqual(calls, [['taskkill', ['/PID', '7777', '/T', '/F']]]);
  assert.deepEqual(result, { pid: 7777, exited: true });
});
