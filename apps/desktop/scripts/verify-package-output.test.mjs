import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { assertNoFatalElectronStderr } from "./smokeAssertions.mjs";
import {
	assertNoBundledDenv,
	extractStaticRequirePackages,
	resolveVerifyOptions,
	verifyAsar,
	verifyInstallableArtifacts,
	verifyPackageOutput,
} from "./verify-package-output.mjs";

const require = createRequire(import.meta.url);
const { createPackage, uncacheAll } = require("@electron/asar");

function amd64PeStub() {
	const buf = Buffer.alloc(0x100);
	buf.writeUInt16LE(0x5a4d, 0); // MZ
	buf.writeUInt32LE(0x80, 0x3c); // e_lfanew
	buf.writeUInt32LE(0x00004550, 0x80); // PE\0\0
	buf.writeUInt16LE(0x8664, 0x84); // IMAGE_FILE_MACHINE_AMD64
	return buf;
}

function writeNonEmpty(filePath, content = "placeholder") {
	mkdirSync(dirname(filePath), { recursive: true });
	writeFileSync(filePath, content);
}

async function createMockAsar(resourcesDir, version) {
	const srcDir = mkdtempSync(join(tmpdir(), "tinadec-asar-src-"));
	try {
		writeNonEmpty(
			join(srcDir, "package.json"),
			JSON.stringify({ name: "@tinadec/desktop", version, main: "electron/main.cjs" }),
		);
		writeNonEmpty(join(srcDir, "dist", "index.html"), "<!doctype html>");
		writeNonEmpty(join(srcDir, "electron", "main.cjs"), "");
		writeNonEmpty(join(srcDir, "electron", "preload.cjs"), "");
		writeNonEmpty(join(srcDir, "electron", "serviceManager.cjs"), "");
		mkdirSync(resourcesDir, { recursive: true });
		await createPackage(srcDir, join(resourcesDir, "app.asar"));
	} finally {
		rmSync(srcDir, { recursive: true, force: true });
	}
}

async function createMockReleaseTree({ setupLabel, portableLabel = setupLabel, asarVersion }) {
	const releaseDir = mkdtempSync(join(tmpdir(), "tinadec-verify-pkg-"));
	const pe = amd64PeStub();

	writeNonEmpty(join(releaseDir, `TinadecOffice-${setupLabel}-win-x64-setup.exe`), pe);
	writeNonEmpty(join(releaseDir, `TinadecOffice-${portableLabel}-win-x64-portable.exe`), pe);

	const unpacked = join(releaseDir, "win-unpacked");
	const resources = join(unpacked, "resources");
	writeNonEmpty(join(unpacked, "TinadecOffice.exe"), pe);
	writeNonEmpty(join(unpacked, "resources.pak"), "pak");
	writeNonEmpty(join(unpacked, "icudtl.dat"), "icu");
	writeNonEmpty(join(unpacked, "locales", "en-US.pak"), "en-US");

	await createMockAsar(resources, asarVersion);

	const nodePtyRoot = join(resources, "app.asar.unpacked", "node_modules", "node-pty");
	writeNonEmpty(join(nodePtyRoot, "package.json"), '{"name":"node-pty"}');
	const prebuilds = join(nodePtyRoot, "prebuilds", "win32-x64");
	for (const file of [
		"pty.node",
		"conpty.node",
		"conpty_console_list.node",
		"winpty-agent.exe",
		"winpty.dll",
		join("conpty", "OpenConsole.exe"),
		join("conpty", "conpty.dll"),
	]) {
		writeNonEmpty(join(prebuilds, file), pe);
	}

	const runtime = join(resources, "runtime");
	writeNonEmpty(join(runtime, "core", "TinadecCore.Api.exe"), pe);
	writeNonEmpty(join(runtime, "core", "appsettings.json"), "{}");
	writeNonEmpty(join(runtime, "core", "Configuration", "default-agent-runtime.toml"), "[runtime]\n");
	writeNonEmpty(join(runtime, "gateway", "TinadecGateway.exe"), pe);
	writeNonEmpty(join(runtime, "tools", "TinadecTools.exe"), pe);
	writeNonEmpty(join(runtime, "tools", "Nlog.config"), "<nlog/>");
	writeNonEmpty(join(runtime, "tools", "rg.exe"), pe);
	writeNonEmpty(join(runtime, "native", "rg", "rg.exe"), pe);
	writeNonEmpty(join(runtime, "git", "cmd", "git.exe"), pe);
	writeNonEmpty(join(runtime, "git", "bin", "bash.exe"), pe);

	return { releaseDir, resources };
}

test("resolveVerifyOptions defaults cleanly for Stable, Nightly, and env overrides", () => {
	assert.deepEqual(resolveVerifyOptions({}, {}), {
		artifactLabel: "",
		expectedPackageVersion: "",
	});

	assert.deepEqual(
		resolveVerifyOptions(
			{},
			{
				OFFICE_ARTIFACT_LABEL: " nightly-723c7d5 ",
				OFFICE_RELEASE_VERSION: "v0.0.0-nightly.723c7d5",
			},
		),
		{
			artifactLabel: "nightly-723c7d5",
			expectedPackageVersion: "0.0.0-nightly.723c7d5",
		},
	);

	// Explicit options override environment variables.
	assert.deepEqual(
		resolveVerifyOptions(
			{ artifactLabel: "main-abc1234", expectedPackageVersion: "0.0.0-main.abc1234" },
			{ OFFICE_ARTIFACT_LABEL: "ignored", OFFICE_RELEASE_VERSION: "v9.9.9" },
		),
		{
			artifactLabel: "main-abc1234",
			expectedPackageVersion: "0.0.0-main.abc1234",
		},
	);

	// When artifactLabel is set without OFFICE_RELEASE_VERSION, falls back to apps/desktop/package.json version.
	const withLabelOnly = resolveVerifyOptions({}, { OFFICE_ARTIFACT_LABEL: "nightly-723c7d5" });
	assert.equal(withLabelOnly.artifactLabel, "nightly-723c7d5");
	assert.match(withLabelOnly.expectedPackageVersion, /^\d+\.\d+\.\d+/);
});

test("verifyInstallableArtifacts and verifyAsar accept Stable artifacts with matching version", async () => {
	const dir = mkdtempSync(join(tmpdir(), "tinadec-stable-artifacts-"));
	try {
		writeNonEmpty(join(dir, "TinadecOffice-0.5.0-win-x64-setup.exe"), "setup");
		writeNonEmpty(join(dir, "TinadecOffice-0.5.0-win-x64-portable.exe"), "portable");
		const resources = join(dir, "resources");
		await createMockAsar(resources, "0.5.0");

		const artifacts = verifyInstallableArtifacts(dir);
		assert.equal(artifacts.expectedLabel, "0.5.0");
		assert.equal(artifacts.expectedVersion, "0.5.0");
		const asar = verifyAsar(resources, artifacts.expectedLabel);
		assert.ok(asar.entries >= 5);
	} finally {
		uncacheAll();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("verifyInstallableArtifacts and verifyAsar accept Nightly artifactLabel distinct from semver package version", async () => {
	const dir = mkdtempSync(join(tmpdir(), "tinadec-nightly-artifacts-"));
	try {
		writeNonEmpty(join(dir, "TinadecOffice-nightly-723c7d5-win-x64-setup.exe"), "setup");
		writeNonEmpty(join(dir, "TinadecOffice-nightly-723c7d5-win-x64-portable.exe"), "portable");
		const resources = join(dir, "resources");
		await createMockAsar(resources, "0.0.0-nightly.723c7d5");

		const artifacts = verifyInstallableArtifacts(dir, { artifactLabel: "nightly-723c7d5" });
		assert.equal(artifacts.expectedLabel, "nightly-723c7d5");
		const asar = verifyAsar(resources, "0.0.0-nightly.723c7d5");
		assert.ok(asar.entries >= 5);

		assert.throws(
			() => verifyAsar(resources, "0.5.0"),
			/Unexpected app\.asar version 0\.0\.0-nightly\.723c7d5; expected 0\.5\.0/,
		);
	} finally {
		uncacheAll();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("verifyInstallableArtifacts rejects mismatched setup/portable labels and mismatched expected artifactLabel", () => {
	const dir = mkdtempSync(join(tmpdir(), "tinadec-mismatch-artifacts-"));
	try {
		writeNonEmpty(join(dir, "TinadecOffice-nightly-723c7d5-win-x64-setup.exe"), "setup");
		writeNonEmpty(join(dir, "TinadecOffice-0.5.0-win-x64-portable.exe"), "portable");

		assert.throws(
			() => verifyInstallableArtifacts(dir),
			/Windows installer label 'nightly-723c7d5' does not match portable package label '0\.5\.0'/,
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}

	const dir2 = mkdtempSync(join(tmpdir(), "tinadec-wrong-label-"));
	try {
		writeNonEmpty(join(dir2, "TinadecOffice-0.5.0-win-x64-setup.exe"), "setup");
		writeNonEmpty(join(dir2, "TinadecOffice-0.5.0-win-x64-portable.exe"), "portable");

		assert.throws(
			() => verifyInstallableArtifacts(dir2, { artifactLabel: "nightly-723c7d5" }),
			/Windows artifact label '0\.5\.0' does not match expected artifact label 'nightly-723c7d5'/,
		);
	} finally {
		rmSync(dir2, { recursive: true, force: true });
	}
});

test(
	"verifyPackageOutput end-to-end validates Stable, Nightly, and rejects mismatched labels on Windows x64",
	{ skip: process.platform !== "win32" || process.arch !== "x64" },
	async () => {
		const stable = await createMockReleaseTree({ setupLabel: "0.5.0", asarVersion: "0.5.0" });
		const nightly = await createMockReleaseTree({
			setupLabel: "nightly-723c7d5",
			asarVersion: "0.0.0-nightly.723c7d5",
		});
		const prevLabel = process.env.OFFICE_ARTIFACT_LABEL;
		const prevVer = process.env.OFFICE_RELEASE_VERSION;
		try {
			delete process.env.OFFICE_ARTIFACT_LABEL;
			delete process.env.OFFICE_RELEASE_VERSION;

			const stableResult = verifyPackageOutput(stable.releaseDir);
			assert.equal(stableResult.expectedLabel, "0.5.0");
			assert.equal(stableResult.expectedPackageVersion, "0.5.0");

			const nightlyResult = verifyPackageOutput(nightly.releaseDir, {
				artifactLabel: "nightly-723c7d5",
				expectedPackageVersion: "0.0.0-nightly.723c7d5",
			});
			assert.equal(nightlyResult.expectedLabel, "nightly-723c7d5");
			assert.equal(nightlyResult.expectedPackageVersion, "0.0.0-nightly.723c7d5");

			assert.throws(
				() =>
					verifyPackageOutput(nightly.releaseDir, {
						artifactLabel: "main-723c7d5",
						expectedPackageVersion: "0.0.0-nightly.723c7d5",
					}),
				/does not match expected artifact label 'main-723c7d5'/,
			);
		} finally {
			if (prevLabel === undefined) delete process.env.OFFICE_ARTIFACT_LABEL;
			else process.env.OFFICE_ARTIFACT_LABEL = prevLabel;
			if (prevVer === undefined) delete process.env.OFFICE_RELEASE_VERSION;
			else process.env.OFFICE_RELEASE_VERSION = prevVer;
			uncacheAll();
			rmSync(stable.releaseDir, { recursive: true, force: true });
			rmSync(nightly.releaseDir, { recursive: true, force: true });
		}
	},
);

test("assertNoBundledDenv passes for pure open-source builds and fails loudly if resources/denv exists", () => {
	const dir = mkdtempSync(join(tmpdir(), "tinadec-verify-no-denv-"));
	try {
		assert.doesNotThrow(() => assertNoBundledDenv(dir));

		// Any presence of resources/denv must fail verification.
		mkdirSync(join(dir, "denv"), { recursive: true });
		assert.throws(
			() => assertNoBundledDenv(dir),
			/must not contain closed-source resources\/denv directory/,
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("verifyAsar rejects missing required runtime packages, transitive dependencies, and entry files", async () => {
	const writeAsarWithFiles = async (files) => {
		const resources = mkdtempSync(join(tmpdir(), "tinadec-asar-runtime-"));
		const srcDir = mkdtempSync(join(tmpdir(), "tinadec-asar-runtime-src-"));
		try {
			writeNonEmpty(
				join(srcDir, "package.json"),
				JSON.stringify({ name: "@tinadec/desktop", version: "0.6.3", main: "electron/main.cjs" }),
			);
			writeNonEmpty(join(srcDir, "dist", "index.html"), "<!doctype html>");
			writeNonEmpty(join(srcDir, "electron", "main.cjs"), "const { autoUpdater } = require('electron-updater');");
			writeNonEmpty(join(srcDir, "electron", "preload.cjs"), "");
			writeNonEmpty(join(srcDir, "electron", "serviceManager.cjs"), "");
			for (const [rel, content] of Object.entries(files)) {
				writeNonEmpty(join(srcDir, rel), content);
			}
			await createPackage(srcDir, join(resources, "app.asar"));
			return resources;
		} finally {
			rmSync(srcDir, { recursive: true, force: true });
		}
	};

	const missingRoot = await writeAsarWithFiles({});
	const missingDep = await writeAsarWithFiles({
		"node_modules/electron-updater/package.json": JSON.stringify({
			name: "electron-updater",
			main: "out/main.js",
			dependencies: { "builder-util-runtime": "^9.0.0" },
		}),
		"node_modules/electron-updater/out/main.js": "require('builder-util-runtime');",
	});
	const missingEntry = await writeAsarWithFiles({
		"node_modules/electron-updater/package.json": JSON.stringify({
			name: "electron-updater",
			main: "out/main.js",
			dependencies: { "js-yaml": "^4.0.0" },
		}),
		"node_modules/electron-updater/out/main.js": "require('js-yaml');",
		"node_modules/js-yaml/package.json": JSON.stringify({
			name: "js-yaml",
			exports: { ".": { require: "./index.js" } },
		}),
	});
	const complete = await writeAsarWithFiles({
		"electron/terminalManager.cjs": "const pty = require('node-pty');",
		"node_modules/electron-updater/package.json": JSON.stringify({
			name: "electron-updater",
			main: "out/main.js",
			dependencies: { "js-yaml": "^4.0.0", ms: "^2.1.0" },
		}),
		"node_modules/electron-updater/out/main.js": "module.exports = {};",
		"node_modules/js-yaml/package.json": JSON.stringify({
			name: "js-yaml",
			exports: { ".": { require: "./index.js" } },
		}),
		"node_modules/js-yaml/index.js": "module.exports = {};",
		"node_modules/ms/package.json": JSON.stringify({ name: "ms", main: "./index" }),
		"node_modules/ms/index.js": "module.exports = () => {};",
		"node_modules/node-pty/package.json": JSON.stringify({
			name: "node-pty",
			main: "./lib/index.js",
			dependencies: { "node-addon-api": "^7.0.0" },
		}),
		"node_modules/node-pty/lib/index.js": "module.exports = {};",
	});

	try {
		assert.throws(
			() => verifyAsar(missingRoot, "0.6.3"),
			/app\.asar is missing node_modules\/electron-updater\/package\.json \(required by electron\/main\.cjs\)/,
		);
		assert.throws(
			() => verifyAsar(missingDep, "0.6.3"),
			/app\.asar is missing node_modules\/builder-util-runtime\/package\.json \(required by electron-updater\)/,
		);
		assert.throws(
			() => verifyAsar(missingEntry, "0.6.3"),
			/app\.asar is missing entry file for js-yaml/,
		);
		const verified = verifyAsar(complete, "0.6.3");
		assert.deepEqual(verified.runtimeModules, ["electron-updater", "js-yaml", "ms", "node-pty"]);
	} finally {
		uncacheAll();
		for (const dir of [missingRoot, missingDep, missingEntry, complete]) {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

test("apps/desktop/package.json build.files covers every non-builtin electron require and its transitive dependencies", () => {
	const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
	const electronDir = join(desktopDir, "electron");
	const pkg = JSON.parse(readFileSync(join(desktopDir, "package.json"), "utf8"));
	const includedModules = new Set(
		(pkg.build?.files ?? [])
			.filter((entry) => entry && typeof entry === "object" && typeof entry.to === "string" && entry.to.startsWith("node_modules/"))
			.map((entry) => entry.to.slice("node_modules/".length)),
	);

	const walkCjs = (dir, out = []) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) walkCjs(full, out);
			else if (entry.name.endsWith(".cjs") && !entry.name.endsWith(".test.cjs") && !entry.name.endsWith(".probe.cjs")) {
				out.push(full);
			}
		}
		return out;
	};

	const resolvePkgManifest = (name, fromDir) => {
		let cur = fromDir;
		while (true) {
			const candidate = join(cur, "node_modules", name, "package.json");
			if (existsSync(candidate)) return candidate;
			const parent = dirname(cur);
			if (parent === cur) return null;
			cur = parent;
		}
	};

	const queue = [];
	for (const file of walkCjs(electronDir)) {
		const source = readFileSync(file, "utf8");
		for (const name of extractStaticRequirePackages(source)) {
			queue.push({ name, fromDir: desktopDir });
		}
	}

	const visited = new Set();
	const missing = [];
	while (queue.length > 0) {
		const { name, fromDir } = queue.shift();
		if (visited.has(name)) continue;
		visited.add(name);
		if (!includedModules.has(name)) missing.push(name);
		if (name === "node-pty") continue;
		const manifestPath = resolvePkgManifest(name, fromDir);
		assert.ok(manifestPath, `Cannot resolve package manifest for '${name}'`);
		const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
		for (const dep of Object.keys(manifest.dependencies ?? {})) {
			if (!visited.has(dep)) queue.push({ name: dep, fromDir: dirname(manifestPath) });
		}
	}

	assert.deepEqual(missing, [], `build.files is missing runtime packages: ${missing.join(", ")}`);
	assert.ok(visited.has("electron-updater"));
	assert.ok(visited.has("smol-toml"));
	assert.ok(visited.has("node-pty"));
});

test("assertNoFatalElectronStderr rejects unhandled rejections and missing modules", () => {
	assert.doesNotThrow(() => assertNoFatalElectronStderr("[tinadec] ready\n", "Packaged Windows"));
	assert.throws(
		() => assertNoFatalElectronStderr("UnhandledPromiseRejectionWarning: Error: Cannot find module 'electron-updater'\n", "Packaged Windows"),
		/logged fatal Electron error/,
	);
	assert.throws(
		() => assertNoFatalElectronStderr("Error: MODULE_NOT_FOUND\n", "linux-x64 packaged"),
		/logged fatal Electron error/,
	);
});
