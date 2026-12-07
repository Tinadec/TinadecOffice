import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hostRuntimeTarget } from "./runtimeTargets.mjs";

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tempDir = join(desktopDir, ".runtime-cache", "tmp");
const ARTIFACT_LABEL_RE = /^[0-9A-Za-z._-]+$/u;
const VALID_COMPRESSIONS = new Set(["store", "normal", "maximum"]);

// electron-builder's own flag names, keyed by the platform facts module so the packaging entry and
// the staged runtime can never disagree about which platforms exist.
const BUILDER_FLAGS = {
	"win-x64": { flag: "--win", arch: "--x64", script: "package:win" },
	"linux-x64": { flag: "--linux", arch: "--x64", script: "package:linux" },
	"osx-arm64": { flag: "--mac", arch: "--arm64", script: "package:mac" },
};

function requireBuilderTarget(targetKey) {
	const entry = BUILDER_FLAGS[targetKey];
	if (!entry) {
		throw new Error(
			`No electron-builder mapping for '${targetKey}'. Known: ${Object.keys(BUILDER_FLAGS).join(", ")}.`,
		);
	}
	return entry;
}

function readDesktopPackage(baseDir = desktopDir) {
	return JSON.parse(readFileSync(join(baseDir, "package.json"), "utf8"));
}

function readDesktopVersion(baseDir = desktopDir) {
	return readDesktopPackage(baseDir).version;
}

export function hasDenvBundle(baseDir = desktopDir) {
	return existsSync(join(baseDir, "resources", "denv", "denv-bundle.manifest.json"));
}

export function buildDenvExtraResourcesConfig(baseDir = desktopDir) {
	const pkg = readDesktopPackage(baseDir);
	const buildConfig = pkg.build && typeof pkg.build === "object" ? { ...pkg.build } : {};
	const existing = Array.isArray(buildConfig.extraResources) ? [...buildConfig.extraResources] : [];
	const hasDenvEntry = existing.some(
		(entry) =>
			entry &&
			typeof entry === "object" &&
			entry.from === "resources/denv" &&
			entry.to === "denv",
	);
	if (!hasDenvEntry) {
		existing.push({
			from: "resources/denv",
			to: "denv",
			filter: ["**/*"],
		});
	}
	return {
		...buildConfig,
		extraResources: existing,
	};
}

export function denvBundleOverrides({
	baseDir = desktopDir,
	configPath = join(baseDir, ".runtime-cache", "tmp", "electron-builder-denv.json"),
} = {}) {
	if (!hasDenvBundle(baseDir)) return [];
	const merged = buildDenvExtraResourcesConfig(baseDir);
	mkdirSync(dirname(configPath), { recursive: true });
	writeFileSync(configPath, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
	return ["--config", configPath];
}

export function artifactLabelOverrides(targetKey, { artifactLabel, packageVersion } = {}) {
	requireBuilderTarget(targetKey);
	if (!artifactLabel) return [];
	const label = String(artifactLabel).trim();
	if (!label || label === packageVersion) return [];
	if (!ARTIFACT_LABEL_RE.test(label)) {
		throw new Error(
			`Invalid artifact label '${label}'. Artifact labels must match /^[0-9A-Za-z._-]+$/.`,
		);
	}
	switch (targetKey) {
		case "win-x64":
			return [
				`-c.nsis.artifactName=TinadecOffice-${label}-win-x64-setup.\${ext}`,
				`-c.portable.artifactName=TinadecOffice-${label}-win-x64-portable.\${ext}`,
			];
		case "linux-x64":
			return [`-c.linux.artifactName=TinadecOffice-${label}-linux-x64.\${ext}`];
		case "osx-arm64":
			return [
				`-c.mac.artifactName=TinadecOffice-${label}-osx-arm64.\${ext}`,
				`-c.dmg.artifactName=TinadecOffice-${label}-osx-arm64.\${ext}`,
			];
		default:
			return [];
	}
}

export function compressionOverrides({
	compression = process.env.OFFICE_BUILDER_COMPRESSION,
} = {}) {
	if (compression === undefined || compression === null) return [];
	const mode = String(compression).trim();
	if (!mode) return [];
	if (!VALID_COMPRESSIONS.has(mode)) {
		throw new Error(
			`Invalid builder compression '${mode}'. Expected one of: store, normal, maximum (or empty for default).`,
		);
	}
	return [`-c.compression=${mode}`];
}

export function builderArgs(
	targetKey,
	extra = [],
	{
		artifactLabel = process.env.OFFICE_ARTIFACT_LABEL,
		packageVersion = readDesktopVersion(),
		compression = process.env.OFFICE_BUILDER_COMPRESSION,
		baseDir = desktopDir,
		denvConfigPath,
	} = {},
) {
	const entry = requireBuilderTarget(targetKey);
	const overrides = [
		...artifactLabelOverrides(targetKey, { artifactLabel, packageVersion }),
		...compressionOverrides({ compression }),
		...denvBundleOverrides({
			baseDir,
			...(denvConfigPath ? { configPath: denvConfigPath } : {}),
		}),
	];
	return [entry.flag, entry.arch, "--publish", "never", ...overrides, ...extra];
}

const isDirectRun =
	process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
	const target = hostRuntimeTarget();
	const passthrough = process.argv.slice(2);
	mkdirSync(tempDir, { recursive: true });
	const result = spawnSync("bun", ["x", "electron-builder", ...builderArgs(target.key, passthrough)], {
		cwd: desktopDir,
		env: {
			...process.env,
			// macOS signing stays off until there is a Developer ID to use; without this,
			// electron-builder spends minutes looking for an identity and then fails the build.
			CSC_IDENTITY_AUTO_DISCOVERY: "false",
			TEMP: tempDir,
			TMP: tempDir,
			TMPDIR: tempDir,
		},
		stdio: "inherit",
		windowsHide: true,
	});
	if (result.error) throw result.error;
	process.exit(result.status ?? 1);
}
