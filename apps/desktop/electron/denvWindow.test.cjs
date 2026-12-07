const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const {
  DENV_PARTITION,
  MANIFEST_FILENAME,
  buildDenvWindowOptions,
  computeBundleDigest,
  createDenvWindowManager,
  parseDevUrl,
  resolveDenvSource,
  sha256Buffer,
  startLoopbackStaticServer,
  verifyDenvBundle,
} = require('./denvWindow.cjs');
const { PAIRING_AUTH_CHANNEL } = require('./denvPreload.cjs');

let nextWebContentsId = 500;

class FakeWebContents extends EventEmitter {
  constructor() {
    super();
    this.id = nextWebContentsId++;
    this.mainFrame = { parent: null, routingId: 1 };
    this.windowOpenHandler = null;
    this.loadedUrl = null;
  }

  setWindowOpenHandler(handler) {
    this.windowOpenHandler = handler;
  }

  getURL() {
    return this.loadedUrl || '';
  }

  isDestroyed() {
    return false;
  }
}

class FakeBrowserWindow extends EventEmitter {
  static created = [];

  constructor(options) {
    super();
    this.options = options;
    this.webContents = new FakeWebContents();
    this.destroyed = false;
    this.minimized = false;
    this.shown = false;
    this.focused = false;
    this.restoreCount = 0;
    this.showCount = 0;
    this.focusCount = 0;
    this.loadedUrl = null;
    FakeBrowserWindow.created.push(this);
  }

  isDestroyed() {
    return this.destroyed;
  }

  isMinimized() {
    return this.minimized;
  }

  isFocused() {
    return this.focused;
  }

  restore() {
    this.minimized = false;
    this.restoreCount += 1;
  }

  show() {
    this.shown = true;
    this.showCount += 1;
  }

  focus() {
    this.focused = true;
    this.focusCount += 1;
  }

  async loadURL(url) {
    this.loadedUrl = url;
    this.webContents.loadedUrl = url;
    this.emit('ready-to-show');
  }

  close() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.focused = false;
    this.emit('closed');
  }

  destroy() {
    this.close();
  }
}

class FakeChildProcess extends EventEmitter {
  constructor(command, args, options) {
    super();
    this.command = command;
    this.args = args;
    this.options = options;
    this.killed = false;
    this.exitCode = null;
    this.killCount = 0;
  }

  kill() {
    this.killCount += 1;
    this.killed = true;
    this.exitCode = 0;
    this.emit('exit', 0, null);
    return true;
  }
}

function makeTempDir(t, prefix = 'tinadec-denv-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeTestBundle(rootDir, {
  version = '1.2.3',
  platform = process.platform,
  arch = process.arch,
  filesAsArray = false,
  withDaemon = false,
  extraFiles = {},
} = {}) {
  const webDir = path.join(rootDir, 'web');
  fs.mkdirSync(path.join(webDir, 'assets'), { recursive: true });
  const indexContent = '<!doctype html><html><body><div id="denv-app">hello</div></body></html>';
  const appJsContent = 'console.log("denv-ready");';
  fs.writeFileSync(path.join(webDir, 'index.html'), indexContent, 'utf8');
  fs.writeFileSync(path.join(webDir, 'assets', 'app.js'), appJsContent, 'utf8');

  const fileMap = {
    'web/index.html': sha256Buffer(Buffer.from(indexContent, 'utf8')),
    'web/assets/app.js': sha256Buffer(Buffer.from(appJsContent, 'utf8')),
  };

  for (const [rel, content] of Object.entries(extraFiles)) {
    const abs = path.join(rootDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    fileMap[rel] = sha256Buffer(Buffer.from(content, 'utf8'));
  }

  let daemonBinary;
  if (withDaemon) {
    const binName = process.platform === 'win32' ? 'denv-clientd.exe' : 'denv-clientd';
    daemonBinary = `bin/${binName}`;
    const daemonAbs = path.join(rootDir, 'bin', binName);
    fs.mkdirSync(path.dirname(daemonAbs), { recursive: true });
    const daemonBytes = Buffer.from('#!/bin/sh\necho fake-daemon\n', 'utf8');
    fs.writeFileSync(daemonAbs, daemonBytes);
    fileMap[daemonBinary] = sha256Buffer(daemonBytes);
  }

  const manifest = {
    version,
    platform,
    arch,
    webDir: 'web',
    ...(daemonBinary ? { daemonBinary } : {}),
    files: filesAsArray
      ? Object.entries(fileMap).map(([rel, sha256]) => ({ path: rel, sha256 }))
      : fileMap,
    sha256: computeBundleDigest(fileMap),
    generatedAt: '2026-12-07T00:00:00.000Z',
  };
  fs.writeFileSync(path.join(rootDir, MANIFEST_FILENAME), JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}

test('pure open-source fallback when no dev URL and no bundle installed never crashes', async (t) => {
  FakeBrowserWindow.created = [];
  const emptyDir = makeTempDir(t);
  const manager = createDenvWindowManager({
    BrowserWindow: FakeBrowserWindow,
    env: {},
    resourcesPath: path.join(emptyDir, 'missing-resources'),
    localBundleDir: path.join(emptyDir, 'missing-local'),
    attachGuards: () => {},
  });

  const status = manager.getStatus();
  assert.equal(status.open, false);
  assert.equal(status.focused, false);
  assert.equal(status.bundleAvailable, false);
  assert.equal(status.source, null);
  assert.equal(status.reason, 'bundle_not_installed');

  const opened = await manager.open();
  assert.equal(opened.ok, false);
  assert.equal(opened.open, false);
  assert.equal(opened.bundleAvailable, false);
  assert.equal(opened.reason, 'bundle_not_installed');
  assert.equal(FakeBrowserWindow.created.length, 0);
});

test('TINADEC_DENV_DEV_URL takes priority over bundle, validates URL, and enforces single-instance focus', async (t) => {
  FakeBrowserWindow.created = [];
  const bundleDir = makeTempDir(t);
  writeTestBundle(bundleDir, { version: '2.0.0' });

  // Invalid scheme is rejected cleanly.
  assert.equal(parseDevUrl('file:///etc/passwd'), null);
  assert.equal(parseDevUrl('javascript:alert(1)'), null);
  assert.equal(parseDevUrl('http://user:pass@127.0.0.1:5174'), null);
  assert.equal(parseDevUrl('http://127.0.0.1:5174'), 'http://127.0.0.1:5174/');

  const statusEvents = [];
  const manager = createDenvWindowManager({
    BrowserWindow: FakeBrowserWindow,
    env: {
      TINADEC_DENV_DEV_URL: 'http://127.0.0.1:5174',
      TINADEC_DENV_BUNDLE_DIR: bundleDir,
    },
    resourcesPath: path.join(bundleDir, 'none'),
    localBundleDir: path.join(bundleDir, 'none2'),
    getGatewayUrl: () => 'http://127.0.0.1:48730',
    getOfficeVersion: () => '0.5.0',
    attachGuards: () => {},
    onStatusChange: (status) => statusEvents.push(status),
  });

  const first = await manager.open();
  assert.equal(first.ok, true);
  assert.equal(first.open, true);
  assert.equal(first.focused, true);
  assert.equal(first.source, 'dev');
  assert.equal(first.version, 'dev');
  assert.equal(first.url, 'http://127.0.0.1:5174/');
  assert.equal(FakeBrowserWindow.created.length, 1);

  const win = FakeBrowserWindow.created[0];
  assert.equal(win.options.parent, undefined);
  assert.equal(win.options.minimizable, true);
  assert.equal(win.options.maximizable, true);
  assert.equal(win.options.resizable, true);
  assert.equal(win.options.skipTaskbar, false);
  assert.equal(win.options.webPreferences.contextIsolation, true);
  assert.equal(win.options.webPreferences.nodeIntegration, false);
  assert.equal(win.options.webPreferences.sandbox, true);
  assert.equal(win.options.webPreferences.webSecurity, true);
  assert.equal(win.options.webPreferences.partition, DENV_PARTITION);
  assert.ok(win.options.webPreferences.preload.endsWith('denvPreload.cjs'));
  assert.deepEqual(win.options.webPreferences.additionalArguments, [
    '--tinadec-office-gateway-url=http://127.0.0.1:48730',
    '--tinadec-office-version=0.5.0',
  ]);

  // Simulate blur + minimize, then call open() again: must reuse existing window, NOT spawn a duplicate.
  win.focused = false;
  win.emit('blur');
  assert.equal(statusEvents.at(-1).focused, false);

  win.minimized = true;
  const second = await manager.open();
  assert.equal(FakeBrowserWindow.created.length, 1);
  assert.equal(win.restoreCount, 1);
  assert.equal(second.ok, true);
  assert.equal(second.open, true);
  assert.equal(second.focused, true);
  assert.equal(statusEvents.at(-1).focused, true);

  // Close window cleanly.
  const closed = await manager.close();
  assert.equal(closed.ok, true);
  assert.equal(closed.open, false);
  assert.equal(closed.focused, false);
  assert.equal(manager.getWindow(), null);
});

test('precompiled bundle verification accepts object & array manifests and rejects tampered files', (t) => {
  const dirObj = makeTempDir(t);
  writeTestBundle(dirObj, { version: '1.4.0', filesAsArray: false });
  const okObj = verifyDenvBundle(dirObj);
  assert.equal(okObj.ok, true);
  assert.equal(okObj.version, '1.4.0');
  assert.equal(okObj.verifiedFileCount, 2);

  const dirArr = makeTempDir(t);
  writeTestBundle(dirArr, { version: '1.4.1', filesAsArray: true });
  const okArr = verifyDenvBundle(dirArr);
  assert.equal(okArr.ok, true);
  assert.equal(okArr.version, '1.4.1');

  // Tamper a bundled JS file -> must reject with checksum_mismatch.
  fs.writeFileSync(path.join(dirObj, 'web', 'assets', 'app.js'), 'console.log("TAMPERED");', 'utf8');
  const tampered = verifyDenvBundle(dirObj);
  assert.equal(tampered.ok, false);
  assert.equal(tampered.reason, 'checksum_mismatch');

  // Path traversal inside manifest -> must reject with manifest_invalid.
  const dirEscape = makeTempDir(t);
  writeTestBundle(dirEscape);
  const badManifest = JSON.parse(fs.readFileSync(path.join(dirEscape, MANIFEST_FILENAME), 'utf8'));
  badManifest.webDir = '../outside';
  fs.writeFileSync(path.join(dirEscape, MANIFEST_FILENAME), JSON.stringify(badManifest), 'utf8');
  const escaped = verifyDenvBundle(dirEscape);
  assert.equal(escaped.ok, false);
  assert.equal(escaped.reason, 'manifest_invalid');

  // Accepts full pack-denv-bundle.mjs schema (schemaVersion: 1, kind: 'web-wasm', daemonBinary: null, builtAt, platform/arch: 'any').
  const dirPacked = makeTempDir(t);
  fs.mkdirSync(path.join(dirPacked, 'web'), { recursive: true });
  const packedHtml = '<!doctype html><html><body>packed</body></html>';
  fs.writeFileSync(path.join(dirPacked, 'web', 'index.html'), packedHtml, 'utf8');
  const packedFiles = { 'web/index.html': sha256Buffer(Buffer.from(packedHtml, 'utf8')) };
  fs.writeFileSync(
    path.join(dirPacked, MANIFEST_FILENAME),
    JSON.stringify({
      schemaVersion: 1,
      version: '0.1.0-alpha.1',
      kind: 'web-wasm',
      platform: 'any',
      arch: 'any',
      webDir: 'web',
      daemonBinary: null,
      builtAt: '2026-12-07T08:30:00.000Z',
      generatedAt: '2026-12-07T08:30:00.000Z',
      files: packedFiles,
      sha256: computeBundleDigest(packedFiles),
    }),
    'utf8',
  );
  const okPacked = verifyDenvBundle(dirPacked);
  assert.equal(okPacked.ok, true);
  assert.equal(okPacked.schemaVersion, 1);
  assert.equal(okPacked.kind, 'web-wasm');
  assert.equal(okPacked.daemonBinary, null);
  assert.equal(okPacked.builtAt, '2026-12-07T08:30:00.000Z');

  // Rejects unknown future schemaVersion.
  const futureManifest = JSON.parse(fs.readFileSync(path.join(dirPacked, MANIFEST_FILENAME), 'utf8'));
  futureManifest.schemaVersion = 99;
  fs.writeFileSync(path.join(dirPacked, MANIFEST_FILENAME), JSON.stringify(futureManifest), 'utf8');
  const badSchema = verifyDenvBundle(dirPacked);
  assert.equal(badSchema.ok, false);
  assert.equal(badSchema.reason, 'manifest_invalid');

  // Resolution priority: TINADEC_DENV_BUNDLE_DIR > resourcesPath/denv > localBundleDir.
  const envDir = makeTempDir(t);
  const resRoot = makeTempDir(t);
  const resDenvDir = path.join(resRoot, 'denv');
  const localDir = makeTempDir(t);
  writeTestBundle(envDir, { version: '3.0.0-env' });
  fs.mkdirSync(resDenvDir, { recursive: true });
  writeTestBundle(resDenvDir, { version: '2.0.0-res' });
  writeTestBundle(localDir, { version: '1.0.0-local' });

  const fromEnv = resolveDenvSource({ env: { TINADEC_DENV_BUNDLE_DIR: envDir }, resourcesPath: resRoot, localBundleDir: localDir });
  assert.equal(fromEnv.available, true);
  assert.equal(fromEnv.version, '3.0.0-env');

  const fromRes = resolveDenvSource({ env: {}, resourcesPath: resRoot, localBundleDir: localDir });
  assert.equal(fromRes.available, true);
  assert.equal(fromRes.version, '2.0.0-res');

  const fromLocal = resolveDenvSource({ env: {}, resourcesPath: path.join(resRoot, 'absent'), localBundleDir: localDir });
  assert.equal(fromLocal.available, true);
  assert.equal(fromLocal.version, '1.0.0-local');

  // Tampered higher-priority bundle must NOT silently fall back to lower-priority dir.
  fs.writeFileSync(path.join(envDir, 'web', 'index.html'), '<h1>tampered</h1>', 'utf8');
  const tamperedEnv = resolveDenvSource({ env: { TINADEC_DENV_BUNDLE_DIR: envDir }, resourcesPath: resRoot, localBundleDir: localDir });
  assert.equal(tamperedEnv.available, false);
  assert.equal(tamperedEnv.reason, 'checksum_mismatch');
});

test('loopback static server serves assets, SPA fallback, 404 missing assets, and closes cleanly', async (t) => {
  const dir = makeTempDir(t);
  writeTestBundle(dir);
  const serverHandle = await startLoopbackStaticServer(path.join(dir, 'web'));
  t.after(() => serverHandle.close());

  assert.equal(serverHandle.host, '127.0.0.1');
  assert.ok(serverHandle.port > 0);
  assert.match(serverHandle.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);

  const rootRes = await fetch(serverHandle.url);
  assert.equal(rootRes.status, 200);
  assert.match(rootRes.headers.get('content-type') || '', /text\/html/);
  assert.equal(rootRes.headers.get('x-content-type-options'), 'nosniff');
  assert.match(await rootRes.text(), /denv-app/);

  const jsRes = await fetch(`${serverHandle.url}assets/app.js`);
  assert.equal(jsRes.status, 200);
  assert.match(jsRes.headers.get('content-type') || '', /javascript/);
  assert.match(await jsRes.text(), /denv-ready/);

  // SPA client-side route falls back to index.html.
  const spaRes = await fetch(`${serverHandle.url}spaces/general/messages/42`);
  assert.equal(spaRes.status, 200);
  assert.match(await spaRes.text(), /denv-app/);

  // Missing static asset returns 404.
  const missingJs = await fetch(`${serverHandle.url}assets/does-not-exist.js`);
  assert.equal(missingJs.status, 404);

  // POST is refused.
  const postRes = await fetch(serverHandle.url, { method: 'POST' });
  assert.equal(postRes.status, 405);
});

test('bundle open launches loopback server + optional daemonBinary and cleans up on close and disposeSync', async (t) => {
  FakeBrowserWindow.created = [];
  const bundleDir = makeTempDir(t);
  writeTestBundle(bundleDir, { version: '1.5.0', withDaemon: true });

  const spawned = [];
  const manager = createDenvWindowManager({
    BrowserWindow: FakeBrowserWindow,
    env: {
      TINADEC_DENV_BUNDLE_DIR: bundleDir,
      TINADEC_HOST_CONTROL_TOKEN: 'super-secret-office-token-must-never-leak',
      ELECTRON_RUN_AS_NODE: '1',
    },
    getGatewayUrl: () => 'http://127.0.0.1:48730',
    attachGuards: () => {},
    spawnProcess: (cmd, args, opts) => {
      const child = new FakeChildProcess(cmd, args, opts);
      spawned.push(child);
      return child;
    },
  });
  t.after(() => manager.disposeSync());

  const opened = await manager.open();
  assert.equal(opened.ok, true);
  assert.equal(opened.source, 'bundle');
  assert.equal(opened.version, '1.5.0');
  assert.match(opened.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);

  // Loopback static server actually responds while open.
  const res = await fetch(opened.url);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /denv-app/);

  // Optional daemonBinary spawned with sanitized env (zero leaked Office host token!).
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].options.env.TINADEC_HOST_CONTROL_TOKEN, undefined);
  assert.equal(spawned[0].options.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(spawned[0].options.env.TINADEC_OFFICE_GATEWAY_URL, 'http://127.0.0.1:48730');

  // Closing the Denv window stops both daemonBinary and loopback server.
  const firstWin = FakeBrowserWindow.created[0];
  firstWin.close();
  assert.equal(spawned[0].killed, true);
  assert.equal(manager.getDaemonProcess(), null);
  assert.equal(manager.getStaticServer(), null);

  // Reopen, then test disposeSync() (simulating app before-quit).
  const reopened = await manager.open();
  assert.equal(reopened.ok, true);
  assert.equal(spawned.length, 2);
  manager.disposeSync();
  assert.equal(spawned[1].killed, true);
  assert.equal(manager.getWindow(), null);
  assert.equal(manager.getDaemonProcess(), null);
  assert.equal(manager.getStaticServer(), null);
});

test('denvPreload.cjs exposes ONLY frozen window.__TINADEC_OFFICE_HOST__ and restricts pairing IPC', async (t) => {
  const exposed = new Map();
  const invoked = [];
  const fakeElectron = {
    contextBridge: {
      exposeInMainWorld: (key, value) => exposed.set(key, value),
    },
    ipcRenderer: {
      invoke: (channel, payload) => {
        invoked.push([channel, payload]);
        return Promise.resolve({ ok: true, accepted: true });
      },
    },
  };

  const originalLoad = Module._load;
  const originalArgv = process.argv;
  const preloadFile = path.join(__dirname, 'denvPreload.cjs');
  delete require.cache[require.resolve(preloadFile)];

  try {
    process.argv = [
      'electron',
      '--tinadec-office-gateway-url=http://127.0.0.1:48730/',
      '--tinadec-office-version=0.5.0',
    ];
    Module._load = function patchedLoad(request, parent, isMain) {
      if (request === 'electron') return fakeElectron;
      return originalLoad.call(this, request, parent, isMain);
    };
    require(preloadFile);
  } finally {
    Module._load = originalLoad;
    process.argv = originalArgv;
    delete require.cache[require.resolve(preloadFile)];
  }

  // ONLY __TINADEC_OFFICE_HOST__ may be exposed — never window.tinadec or Electron APIs.
  assert.deepEqual(Array.from(exposed.keys()), ['__TINADEC_OFFICE_HOST__']);
  const bridge = exposed.get('__TINADEC_OFFICE_HOST__');
  assert.equal(Object.isFrozen(bridge), true);
  assert.deepEqual(Object.keys(bridge).sort(), [
    'gatewayUrl',
    'isOfficeHost',
    'officeVersion',
    'requestPairingAuth',
  ]);
  assert.equal(bridge.isOfficeHost, true);
  assert.equal(bridge.gatewayUrl, 'http://127.0.0.1:48730');
  assert.equal(bridge.officeVersion, '0.5.0');
  assert.equal(typeof bridge.requestPairingAuth, 'function');

  await bridge.requestPairingAuth({ serverUrl: 'https://denv.example.com', code: 'PAIR-1234' });
  assert.deepEqual(invoked, [
    [PAIRING_AUTH_CHANNEL, { serverUrl: 'https://denv.example.com', code: 'PAIR-1234' }],
  ]);

  // Verify main-process pairing IPC sender & payload guards.
  FakeBrowserWindow.created = [];
  const receivedRequests = [];
  const manager = createDenvWindowManager({
    BrowserWindow: FakeBrowserWindow,
    env: { TINADEC_DENV_DEV_URL: 'http://127.0.0.1:5174' },
    getGatewayUrl: () => 'http://127.0.0.1:48730',
    getOfficeVersion: () => '0.5.0',
    attachGuards: () => {},
    onPairingAuthRequest: (req) => {
      receivedRequests.push(req);
      return { ok: true };
    },
  });
  t.after(() => manager.disposeSync());
  await manager.open();

  const denvWin = FakeBrowserWindow.created[0];
  const unauthorized = await manager.handlePairingAuthRequest(
    { sender: { id: 999999 }, senderFrame: { parent: null, routingId: 1 } },
    { serverUrl: 'https://denv.example.com' },
  );
  assert.equal(unauthorized.ok, false);
  assert.equal(unauthorized.reason, 'unauthorized');

  const subframeRejected = await manager.handlePairingAuthRequest(
    { sender: denvWin.webContents, senderFrame: { parent: {}, routingId: 2 } },
    { serverUrl: 'https://denv.example.com' },
  );
  assert.equal(subframeRejected.ok, false);
  assert.equal(subframeRejected.reason, 'unauthorized');

  const badUrlRejected = await manager.handlePairingAuthRequest(
    { sender: denvWin.webContents, senderFrame: denvWin.webContents.mainFrame },
    { serverUrl: 'javascript:alert(1)' },
  );
  assert.equal(badUrlRejected.ok, false);
  assert.equal(badUrlRejected.reason, 'invalid_payload');

  const validPairing = await manager.handlePairingAuthRequest(
    { sender: denvWin.webContents, senderFrame: denvWin.webContents.mainFrame },
    { serverUrl: 'https://denv.example.com/', code: 'PAIR-9999', spaceId: 'sp-1' },
  );
  assert.equal(validPairing.ok, true);
  assert.equal(validPairing.accepted, true);
  assert.equal(validPairing.gatewayUrl, 'http://127.0.0.1:48730');
  assert.equal(validPairing.officeVersion, '0.5.0');
  assert.equal(typeof validPairing.requestId, 'string');
  assert.equal(receivedRequests.length, 1);
  assert.equal(receivedRequests[0].serverUrl, 'https://denv.example.com');
  assert.equal(receivedRequests[0].code, 'PAIR-9999');
  assert.equal(receivedRequests[0].spaceId, 'sp-1');
});

test('buildDenvWindowOptions omits icon on darwin and preserves sandboxed webPreferences', () => {
  const darwinOpts = buildDenvWindowOptions({ platform: 'darwin', gatewayUrl: 'http://127.0.0.1:48730', officeVersion: '0.5.0' });
  assert.equal(darwinOpts.icon, undefined);
  assert.equal(darwinOpts.webPreferences.contextIsolation, true);
  assert.equal(darwinOpts.webPreferences.nodeIntegration, false);
  assert.equal(darwinOpts.webPreferences.sandbox, true);
  assert.equal(darwinOpts.webPreferences.webSecurity, true);

  const winOpts = buildDenvWindowOptions({ platform: 'win32', isDev: false });
  assert.ok(typeof winOpts.icon === 'string' && winOpts.icon.endsWith('tinadec.ico'));
  assert.equal(winOpts.webPreferences.webSecurity, true);
});

test('rejects directory symlink/junction escapes for webDir, manifest files, daemonBinary, and static HTTP requests', async (t) => {
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';

  // 1. webDir itself is a symlink/junction pointing outside bundleRoot.
  {
    const outsideDir = makeTempDir(t, 'tinadec-denv-outside-web-');
    const secretIndex = '<!doctype html><html><body>OUTSIDE_WEB</body></html>';
    fs.writeFileSync(path.join(outsideDir, 'index.html'), secretIndex, 'utf8');

    const bundleDir = makeTempDir(t, 'tinadec-denv-symlink-web-');
    fs.symlinkSync(outsideDir, path.join(bundleDir, 'web'), linkType);
    const files = { 'web/index.html': sha256Buffer(Buffer.from(secretIndex, 'utf8')) };
    fs.writeFileSync(
      path.join(bundleDir, MANIFEST_FILENAME),
      JSON.stringify({
        version: '1.0.0',
        platform: process.platform,
        arch: process.arch,
        webDir: 'web',
        files,
        sha256: computeBundleDigest(files),
        generatedAt: '2026-12-07T00:00:00.000Z',
      }),
      'utf8',
    );
    const res = verifyDenvBundle(bundleDir);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'manifest_invalid');
  }

  // 2. Manifest file parent directory is a symlink/junction pointing outside bundleRoot.
  {
    const outsideAssets = makeTempDir(t, 'tinadec-denv-outside-assets-');
    const secretJs = 'console.log("ESCAPED_ASSET");';
    fs.writeFileSync(path.join(outsideAssets, 'secret.js'), secretJs, 'utf8');

    const bundleDir = makeTempDir(t, 'tinadec-denv-symlink-fileparent-');
    const webDir = path.join(bundleDir, 'web');
    fs.mkdirSync(webDir, { recursive: true });
    const indexHtml = '<!doctype html><html><body>ok</body></html>';
    fs.writeFileSync(path.join(webDir, 'index.html'), indexHtml, 'utf8');
    fs.symlinkSync(outsideAssets, path.join(webDir, 'linked'), linkType);

    const files = {
      'web/index.html': sha256Buffer(Buffer.from(indexHtml, 'utf8')),
      'web/linked/secret.js': sha256Buffer(Buffer.from(secretJs, 'utf8')),
    };
    fs.writeFileSync(
      path.join(bundleDir, MANIFEST_FILENAME),
      JSON.stringify({
        version: '1.0.0',
        platform: process.platform,
        arch: process.arch,
        webDir: 'web',
        files,
        sha256: computeBundleDigest(files),
        generatedAt: '2026-12-07T00:00:00.000Z',
      }),
      'utf8',
    );
    const res = verifyDenvBundle(bundleDir);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'checksum_mismatch');
  }

  // 3. daemonBinary parent directory is a symlink/junction pointing outside bundleRoot.
  {
    const outsideBin = makeTempDir(t, 'tinadec-denv-outside-bin-');
    const binName = process.platform === 'win32' ? 'denv-clientd.exe' : 'denv-clientd';
    const binBytes = Buffer.from('outside-daemon-bytes', 'utf8');
    fs.writeFileSync(path.join(outsideBin, binName), binBytes);

    const bundleDir = makeTempDir(t, 'tinadec-denv-symlink-bin-');
    const webDir = path.join(bundleDir, 'web');
    fs.mkdirSync(webDir, { recursive: true });
    const indexHtml = '<!doctype html><html><body>ok</body></html>';
    fs.writeFileSync(path.join(webDir, 'index.html'), indexHtml, 'utf8');
    fs.symlinkSync(outsideBin, path.join(bundleDir, 'bin'), linkType);

    const daemonRel = `bin/${binName}`;
    const files = {
      'web/index.html': sha256Buffer(Buffer.from(indexHtml, 'utf8')),
      [daemonRel]: sha256Buffer(binBytes),
    };
    fs.writeFileSync(
      path.join(bundleDir, MANIFEST_FILENAME),
      JSON.stringify({
        version: '1.0.0',
        platform: process.platform,
        arch: process.arch,
        webDir: 'web',
        daemonBinary: daemonRel,
        files,
        sha256: computeBundleDigest(files),
        generatedAt: '2026-12-07T00:00:00.000Z',
      }),
      'utf8',
    );
    const res = verifyDenvBundle(bundleDir);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'manifest_invalid');
  }

  // 4. Loopback static HTTP server rejects incoming requests traversing a directory symlink/junction.
  {
    const outsideDir = makeTempDir(t, 'tinadec-denv-outside-http-');
    fs.writeFileSync(path.join(outsideDir, 'leak.txt'), 'TOP_SECRET_LEAK', 'utf8');
    fs.writeFileSync(path.join(outsideDir, 'index.html'), 'OUTSIDE_INDEX', 'utf8');

    const bundleDir = makeTempDir(t, 'tinadec-denv-http-symlink-');
    writeTestBundle(bundleDir);
    const webDir = path.join(bundleDir, 'web');
    fs.symlinkSync(outsideDir, path.join(webDir, 'escape'), linkType);

    const serverHandle = await startLoopbackStaticServer(webDir);
    t.after(() => serverHandle.close());

    const leakRes = await fetch(`${serverHandle.url}escape/leak.txt`);
    assert.equal(leakRes.status, 403);
    assert.doesNotMatch(await leakRes.text(), /TOP_SECRET_LEAK/);

    const dirRes = await fetch(`${serverHandle.url}escape/`);
    assert.equal(dirRes.status, 403);
    assert.doesNotMatch(await dirRes.text(), /OUTSIDE_INDEX/);
  }
});
