import { builtinModules, createRequire } from "node:module";
import {
	existsSync,
	readFileSync,
	readdirSync,
	statSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { extractFile, listPackage } = require("@electron/asar");
const scriptsDir = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(scriptsDir, "..");
const productName = "TinadecOffice";
const BUILTIN_MODULES = new Set([
	...builtinModules,
	...builtinModules.map((name) => `node:${name}`),
	"electron",
]);
// node-pty declares node-addon-api strictly for native build-time headers.
const SKIP_TRANSITIVE_DEPS = new Set(["node-pty"]);

function packageNameFromSpecifier(specifier) {
	if (!specifier || specifier.startsWith(".") || specifier.startsWith("/") || BUILTIN_MODULES.has(specifier)) {
		return null;
	}
	return specifier.startsWith("@")
		? specifier.split("/").slice(0, 2).join("/")
		: specifier.split("/")[0];
}

function stripCommentsKeepingStrings(source) {
	let out = "";
	let i = 0;
	while (i < source.length) {
		const ch = source[i];
		const next = source[i + 1];
		if (ch === "/" && next === "/") {
			while (i < source.length && source[i] !== "\n") i += 1;
			continue;
		}
		if (ch === "/" && next === "*") {
			i += 2;
			while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
			i += 2;
			continue;
		}
		if (ch === "'" || ch === '"' || ch === "`") {
			const quote = ch;
			out += ch;
			i += 1;
			while (i < source.length) {
				const cur = source[i];
				out += cur;
				if (cur === "\\") {
					if (i + 1 < source.length) out += source[i + 1];
					i += 2;
					continue;
				}
				i += 1;
				if (cur === quote) break;
			}
			continue;
		}
		out += ch;
		i += 1;
	}
	return out;
}

export function extractStaticRequirePackages(source) {
	const cleaned = stripCommentsKeepingStrings(source);
	const packages = new Set();
	const pattern = /\brequire\(\s*(['"])([^'"]+)\1\s*\)/g;
	let match;
	while ((match = pattern.exec(cleaned)) !== null) {
		const pkg = packageNameFromSpecifier(match[2]);
		if (pkg) packages.add(pkg);
	}
	return [...packages].sort();
}

function resolveExportTarget(target) {
	if (typeof target === "string") return target;
	if (!target || typeof target !== "object") return null;
	for (const key of ["require", "node", "default"]) {
		const resolved = resolveExportTarget(target[key]);
		if (resolved) return resolved;
	}
	return null;
}

export function resolvePackageEntryCandidates(manifest) {
	let entry = null;
	if (manifest.exports) {
		if (typeof manifest.exports === "string") entry = manifest.exports;
		else if (typeof manifest.exports === "object") {
			entry = resolveExportTarget(manifest.exports["."] ?? manifest.exports);
		}
	}
	if (!entry && typeof manifest.main === "string" && manifest.main.trim()) {
		entry = manifest.main.trim();
	}
	if (!entry) entry = "index.js";
	const normalized = entry.replaceAll("\\", "/").replace(/^\.\//, "");
	return [
		normalized,
		`${normalized}.js`,
		`${normalized}.cjs`,
		`${normalized}/index.js`,
		`${normalized}/index.cjs`,
	];
}

export function verifyAsarRuntimeModules(appAsar, entries) {
	const entrySet = entries instanceof Set ? entries : new Set(entries);
	const electronFiles = [...entrySet]
		.filter((entry) => entry.startsWith("electron/") && entry.endsWith(".cjs"))
		.sort();
	const queue = [];
	for (const file of electronFiles) {
		const source = extractFile(appAsar, file.replaceAll("/", sep)).toString("utf8");
		for (const pkg of extractStaticRequirePackages(source)) {
			queue.push({ name: pkg, requiredBy: file });
		}
	}
	const checked = new Set();
	while (queue.length > 0) {
		const { name, requiredBy } = queue.shift();
		if (checked.has(name)) continue;
		checked.add(name);
		const pkgPrefix = `node_modules/${name}`;
		const manifestEntry = `${pkgPrefix}/package.json`;
		if (!entrySet.has(manifestEntry)) {
			throw new Error(`app.asar is missing ${manifestEntry} (required by ${requiredBy}).`);
		}
		let manifest;
		try {
			manifest = JSON.parse(extractFile(appAsar, manifestEntry.replaceAll("/", sep)).toString("utf8"));
		} catch (error) {
			throw new Error(
				`Cannot read ${manifestEntry} in app.asar: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		const candidates = resolvePackageEntryCandidates(manifest);
		if (!candidates.some((candidate) => entrySet.has(`${pkgPrefix}/${candidate}`))) {
			throw new Error(
				`app.asar is missing entry file for ${name} (tried ${candidates.map((c) => `${pkgPrefix}/${c}`).join(", ")}).`,
			);
		}
		if (SKIP_TRANSITIVE_DEPS.has(name)) continue;
		for (const dep of Object.keys(manifest.dependencies ?? {})) {
			if (!checked.has(dep)) queue.push({ name: dep, requiredBy: name });
		}
	}
	return [...checked].sort();
}

function requireWindowsX64() {
	if (process.platform !== "win32" || process.arch !== "x64") {
		throw new Error("Windows package verification requires native Windows x64.");
	}
}

function requireDirectory(path, label) {
	if (!existsSync(path) || !statSync(path).isDirectory()) {
		throw new Error(`${label} is missing: ${path}`);
	}
	return path;
}

function requireFile(path, label) {
	if (!existsSync(path) || !statSync(path).isFile() || statSync(path).size === 0) {
		throw new Error(`${label} is missing or empty: ${path}`);
	}
	return path;
}

function peMachine(path) {
	const bytes = readFileSync(requireFile(path, "Windows PE file"));
	if (bytes.length < 0x40 || bytes.readUInt16LE(0) !== 0x5a4d) {
		throw new Error(`Windows executable has no PE header: ${path}`);
	}
	const peOffset = bytes.readUInt32LE(0x3c);
	if (peOffset + 6 > bytes.length || bytes.readUInt32LE(peOffset) !== 0x00004550) {
		throw new Error(`Windows executable has no PE signature: ${path}`);
	}
	return bytes.readUInt16LE(peOffset + 4);
}

function requireAmd64File(path, label) {
	if (peMachine(path) !== 0x8664) {
		throw new Error(`${label} is not Windows x64: ${path}`);
	}
	return path;
}

function findSingleFile(directory, predicate, label) {
	const matches = readdirSync(directory, { withFileTypes: true })
		.filter((entry) => entry.isFile() && predicate(entry.name))
		.map((entry) => join(directory, entry.name));
	if (matches.length !== 1) {
		throw new Error(
			`Expected one ${label} in ${directory}; found ${matches.length}.`,
		);
	}
	return requireFile(matches[0], label);
}

function readDesktopVersion() {
	return JSON.parse(readFileSync(join(desktopDir, "package.json"), "utf8")).version;
}

export function resolveVerifyOptions(options = {}, env = process.env) {
	const artifactLabel =
		(options.artifactLabel !== undefined ? options.artifactLabel : env.OFFICE_ARTIFACT_LABEL)?.trim() || "";
	const explicitVersion =
		(options.expectedPackageVersion !== undefined
			? options.expectedPackageVersion
			: env.OFFICE_RELEASE_VERSION)?.trim() || "";
	const expectedPackageVersion = explicitVersion
		? explicitVersion.replace(/^v/u, "")
		: artifactLabel
			? readDesktopVersion().replace(/^v/u, "")
			: "";
	return { artifactLabel, expectedPackageVersion };
}

export function verifyInstallableArtifacts(releaseDir, { artifactLabel } = {}) {
	const installer = findSingleFile(
		releaseDir,
		(name) =>
			name.startsWith(`${productName}-`) &&
			name.endsWith("-win-x64-setup.exe"),
		"Windows NSIS setup",
	);
	const portable = findSingleFile(
		releaseDir,
		(name) =>
			name.startsWith(`${productName}-`) &&
			name.endsWith("-win-x64-portable.exe"),
		"Windows portable package",
	);
	const latestPath = join(releaseDir, "latest.yml");
	const blockmapPath = `${installer}.blockmap`;
	const latestExists = existsSync(latestPath);
	const blockmapExists = existsSync(blockmapPath);
	if (latestExists !== blockmapExists) {
		throw new Error(
			`Incomplete builder update metadata: ${latestExists ? blockmapPath : latestPath} is missing.`,
		);
	}
	if (latestExists) {
		requireFile(latestPath, "Builder latest.yml");
		requireFile(blockmapPath, "Builder NSIS blockmap");
		const latest = readFileSync(latestPath, "utf8");
		if (!latest.includes(installer.split(/[\\/]/u).at(-1))) {
			throw new Error(`latest.yml does not reference ${installer}.`);
		}
	}
	const installerName = installer.split(/[\\/]/u).at(-1);
	const portableName = portable.split(/[\\/]/u).at(-1);
	const setupMatch = installerName?.match(/^TinadecOffice-(.+)-win-x64-setup\.exe$/u);
	if (!setupMatch) throw new Error(`Cannot derive artifact label from ${String(installerName)}.`);
	const portableMatch = portableName?.match(/^TinadecOffice-(.+)-win-x64-portable\.exe$/u);
	if (!portableMatch) throw new Error(`Cannot derive artifact label from ${String(portableName)}.`);
	const setupLabel = setupMatch[1];
	const portableLabel = portableMatch[1];
	if (setupLabel !== portableLabel) {
		throw new Error(
			`Windows installer label '${setupLabel}' does not match portable package label '${portableLabel}'.`,
		);
	}
	const requestedLabel = artifactLabel?.trim() || "";
	if (requestedLabel && setupLabel !== requestedLabel) {
		throw new Error(
			`Windows artifact label '${setupLabel}' does not match expected artifact label '${requestedLabel}'.`,
		);
	}
	return {
		installer,
		portable,
		updateMetadata: latestExists,
		expectedLabel: setupLabel,
		expectedVersion: setupLabel,
	};
}

export function verifyAsar(resources, expectedVersion) {
	const appAsar = requireFile(join(resources, "app.asar"), "app.asar");
	const entries = new Set(
		listPackage(appAsar).map((entry) =>
			entry.replaceAll("\\", "/").replace(/^\/+/, ""),
		),
	);
	for (const entry of [
		"package.json",
		"dist/index.html",
		"electron/main.cjs",
		"electron/preload.cjs",
		"electron/serviceManager.cjs",
	]) {
		if (!entries.has(entry)) throw new Error(`app.asar is missing ${entry}.`);
	}
	if ([...entries].some((entry) => entry.endsWith(".test.cjs"))) {
		throw new Error("app.asar contains Electron test files.");
	}
	let manifest;
	try {
		manifest = JSON.parse(extractFile(appAsar, "package.json").toString("utf8"));
	} catch (error) {
		throw new Error(
			`Cannot read the app.asar package manifest: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	if (manifest.name !== "@tinadec/desktop") {
		throw new Error(`Unexpected app.asar package name: ${String(manifest.name)}`);
	}
	if (manifest.main !== "electron/main.cjs") {
		throw new Error(`Unexpected app.asar main entry: ${String(manifest.main)}`);
	}
	if (manifest.version !== expectedVersion) {
		throw new Error(
			`Unexpected app.asar version ${String(manifest.version)}; expected ${expectedVersion}.`,
		);
	}
	const runtimeModules = verifyAsarRuntimeModules(appAsar, entries);
	return { appAsar, entries: entries.size, runtimeModules };
}

function verifyUnpackedNodePty(resources) {
	const root = requireDirectory(
		join(resources, "app.asar.unpacked", "node_modules", "node-pty"),
		"Unpacked node-pty module",
	);
	requireFile(join(root, "package.json"), "Unpacked node-pty manifest");
	const nativeRoot = requireDirectory(
		join(root, "prebuilds", "win32-x64"),
		"Unpacked node-pty win32-x64 prebuilds",
	);
	for (const file of [
		"pty.node",
		"conpty.node",
		"conpty_console_list.node",
		"winpty-agent.exe",
		"winpty.dll",
		join("conpty", "OpenConsole.exe"),
		join("conpty", "conpty.dll"),
	]) {
		const path = join(nativeRoot, file);
		requireAmd64File(path, `node-pty native file ${file}`);
	}
	return nativeRoot;
}

function verifyRuntime(resources) {
	const runtime = requireDirectory(join(resources, "runtime"), "Bundled runtime");
	const core = requireDirectory(join(runtime, "core"), "Bundled Core runtime");
	const gateway = requireDirectory(
		join(runtime, "gateway"),
		"Bundled Gateway runtime",
	);
	const tools = requireDirectory(join(runtime, "tools"), "Bundled Tools runtime");
	const native = requireDirectory(join(runtime, "native"), "Bundled native tools");
	const git = requireDirectory(join(runtime, "git"), "Bundled PortableGit");
	const required = [
		requireAmd64File(
			join(core, "TinadecCore.Api.exe"),
			"Core executable",
		),
		requireFile(join(core, "appsettings.json"), "Core appsettings"),
		requireFile(
			join(core, "Configuration", "default-agent-runtime.toml"),
			"Core runtime TOML",
		),
		requireAmd64File(
			join(gateway, "TinadecGateway.exe"),
			"Gateway executable",
		),
		requireAmd64File(
			join(tools, "TinadecTools.exe"),
			"TinadecTools executable",
		),
		requireFile(join(tools, "Nlog.config"), "TinadecTools config"),
		requireAmd64File(join(tools, "rg.exe"), "Tools ripgrep executable"),
		requireAmd64File(join(native, "rg", "rg.exe"), "Native ripgrep executable"),
		requireAmd64File(join(git, "cmd", "git.exe"), "PortableGit git executable"),
		requireAmd64File(
			join(git, "bin", "bash.exe"),
			"PortableGit Bash executable",
		),
	];
	return required;
}

/**
 * Pure open-source packaging guard: TinadecOffice installers must NEVER contain a
 * closed-source `resources/denv` directory.
 */
export function assertNoBundledDenv(resources) {
	const denvDir = join(resources, "denv");
	if (existsSync(denvDir)) {
		throw new Error(
			`Packaged TinadecOffice must not contain closed-source resources/denv directory: ${denvDir}`,
		);
	}
}

export function verifyPackageOutput(releaseDir = join(desktopDir, "release"), options = {}) {
	requireWindowsX64();
	const resolvedReleaseDir = resolve(releaseDir);
	requireDirectory(resolvedReleaseDir, "Electron Builder release directory");
	const unpackedRoot = requireDirectory(
		join(resolvedReleaseDir, "win-unpacked"),
		"Windows unpacked directory",
	);
	const resources = requireDirectory(
		join(unpackedRoot, "resources"),
		"Packaged resources directory",
	);
	requireAmd64File(
		join(unpackedRoot, `${productName}.exe`),
		"Packaged desktop executable",
	);
	requireFile(join(unpackedRoot, "resources.pak"), "Electron resources.pak");
	requireFile(join(unpackedRoot, "icudtl.dat"), "Electron ICU data");
	const locales = requireDirectory(
		join(unpackedRoot, "locales"),
		"Electron locales directory",
	);
	requireFile(join(locales, "en-US.pak"), "Electron en-US locale");
	const { artifactLabel, expectedPackageVersion } = resolveVerifyOptions(options);
	const artifacts = verifyInstallableArtifacts(resolvedReleaseDir, { artifactLabel });
	const expectedAsarVersion = expectedPackageVersion || artifacts.expectedLabel;
	const asar = verifyAsar(resources, expectedAsarVersion);
	const nodePty = verifyUnpackedNodePty(resources);
	const runtimeFiles = verifyRuntime(resources);
	assertNoBundledDenv(resources);
	console.log(
		`Windows package output passed: ${artifacts.installer}; ${artifacts.portable}; update metadata ${artifacts.updateMetadata ? "present" : "not produced"}.`,
	);
	console.log(
		`Verified app.asar (${asar.entries} entries), node-pty (${nodePty}), ${runtimeFiles.length} runtime files, and pure open-source resources (no resources/denv).`,
	);
	for (const path of runtimeFiles) {
		console.log(`  ${relative(resources, path)}`);
	}
	return {
		releaseDir: resolvedReleaseDir,
		unpackedRoot,
		resources,
		executable: join(unpackedRoot, `${productName}.exe`),
		installer: artifacts.installer,
		portable: artifacts.portable,
		expectedLabel: artifacts.expectedLabel,
		expectedPackageVersion: expectedAsarVersion,
		updateMetadata: artifacts.updateMetadata,
		appAsar: asar.appAsar,
		nodePty,
		runtimeFiles,
	};
}

const invokedAsScript = process.argv[1]
	? resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
	: false;
if (invokedAsScript) {
	try {
		verifyPackageOutput(process.argv[2]);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
