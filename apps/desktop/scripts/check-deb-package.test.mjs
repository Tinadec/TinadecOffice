import assert from "node:assert/strict";
import { test } from "node:test";

import { expectedDebianVersionPrefixes, inspectDeb, parseTarVerboseLine, readDeb } from "./check-deb-package.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const RUNTIME_EXECUTABLES = [
	"core/TinadecCore.Api",
	"gateway/TinadecGateway",
	"tools/TinadecTools",
	"tools/bwrap",
	"tools/rg",
	"native/rg/rg",
];

const RUNTIME_RESOURCES = [
	"core/appsettings.json",
	"core/Configuration/default-agent-runtime.toml",
	"tools/Nlog.config",
];

function createLinuxX64ElfHead() {
	const head = Buffer.alloc(64);
	head.writeUInt32BE(0x7f454c46, 0);
	head[4] = 2; // 64-bit ELF
	head[5] = 1; // little-endian
	head.writeUInt16LE(62, 18); // EM_X86_64
	return head;
}

function createValidDebFixture(controlVersion) {
	const elfHead = createLinuxX64ElfHead();
	const runtimeFiles = {};
	for (const executable of RUNTIME_EXECUTABLES) {
		runtimeFiles[executable] = {
			size: 128,
			head: elfHead,
			permissions: "-rwxr-xr-x",
		};
	}
	for (const resource of RUNTIME_RESOURCES) {
		runtimeFiles[resource] = {
			size: 64,
			head: Buffer.alloc(0),
			permissions: "-rw-r--r--",
		};
	}

	const dataEntries = [
		"./opt/TinadecOffice/TinadecOffice",
		...[...RUNTIME_EXECUTABLES, ...RUNTIME_RESOURCES].map(
			(file) => `./opt/TinadecOffice/resources/runtime/${file}`,
		),
		"./usr/share/applications/TinadecOffice.desktop",
		"./usr/share/icons/hicolor/512x512/apps/TinadecOffice.png",
	];

	const control = [
		"Package: tinadec-office",
		`Version: ${controlVersion}`,
		"Maintainer: Tinadec <ops@tinadec.com>",
		"Architecture: amd64",
		"Depends: libcap2 (>= 1:2.25)",
		"Description: TinadecOffice desktop client",
	].join("\n");

	const desktopFile = [
		"[Desktop Entry]",
		"Name=TinadecOffice",
		"Exec=/opt/TinadecOffice/TinadecOffice %U",
		"Icon=TinadecOffice",
	].join("\n");

	return {
		control,
		desktopEntries: ["./postinst", "./postrm"],
		dataEntries,
		desktopFile,
		runtimeFiles,
	};
}

test("expectedDebianVersionPrefixes maps SemVer prerelease hyphens to Debian tilde versions", () => {
	assert.deepEqual(expectedDebianVersionPrefixes("0.5.0"), ["0.5.0"]);
	assert.deepEqual(expectedDebianVersionPrefixes("0.0.0-main.a98bcb9"), [
		"0.0.0-main.a98bcb9",
		"0.0.0~main.a98bcb9",
	]);
	assert.deepEqual(expectedDebianVersionPrefixes("0.0.0-nightly.a98bcb9"), [
		"0.0.0-nightly.a98bcb9",
		"0.0.0~nightly.a98bcb9",
	]);
	assert.deepEqual(expectedDebianVersionPrefixes("0.6.0-rc-1"), [
		"0.6.0-rc-1",
		"0.6.0~rc~1",
	]);
	assert.deepEqual(expectedDebianVersionPrefixes(""), []);
});

test("inspectDeb accepts stable and Debian tilde-normalized prerelease control versions", () => {
	assert.deepEqual(
		inspectDeb({
			...createValidDebFixture("0.5.0"),
			version: "0.5.0",
		}),
		[],
	);

	assert.deepEqual(
		inspectDeb({
			...createValidDebFixture("0.0.0~main.a98bcb9"),
			version: "0.0.0-main.a98bcb9",
		}),
		[],
	);

	assert.deepEqual(
		inspectDeb({
			...createValidDebFixture("0.0.0~nightly.a98bcb9"),
			version: "0.0.0-nightly.a98bcb9",
		}),
		[],
	);
});

test("inspectDeb rejects mismatched control versions", () => {
	assert.deepEqual(
		inspectDeb({
			...createValidDebFixture("0.4.1"),
			version: "0.5.0",
		}),
		["control Version '0.4.1' does not carry the app version '0.5.0'"],
	);
});

test("parseTarVerboseLine parses GNU and BSD tar listings including symlinks, hardlinks, and spaces", () => {
	assert.deepEqual(
		parseTarVerboseLine("-rwxr-xr-x root/root 1234 2026-12-26 03:37 ./opt/TinadecOffice/resources/runtime/core/TinadecCore.Api"),
		{ permissions: "-rwxr-xr-x", entry: "./opt/TinadecOffice/resources/runtime/core/TinadecCore.Api" },
	);
	assert.deepEqual(
		parseTarVerboseLine("lrwxrwxrwx root/root 0 2026-12-26 03:37 ./usr/bin/tinadec -> /opt/TinadecOffice/TinadecOffice"),
		{ permissions: "lrwxrwxrwx", entry: "./usr/bin/tinadec" },
	);
	assert.deepEqual(
		parseTarVerboseLine("-rw-r--r-- 0 root root 512 Dec 26 03:37 ./usr/share/applications/Tinadec Office.desktop"),
		{ permissions: "-rw-r--r--", entry: "./usr/share/applications/Tinadec Office.desktop" },
	);
	assert.deepEqual(
		parseTarVerboseLine("-rwxr-xr-x root/root 0 2026-12-26 03:37 ./opt/a link to ./opt/b"),
		{ permissions: "-rwxr-xr-x", entry: "./opt/a" },
	);
	assert.equal(parseTarVerboseLine("not a tar line"), null);
});

test("readDeb inspects data.tar in two passes (tvf + single xf) instead of four", () => {
	const dataCalls = [];
	const result = readDeb("/tmp/fake.deb", {
		runCommand(command, args, cwd) {
			if (command === "ar") {
				writeFileSync(join(cwd, "control.tar.xz"), "c");
				writeFileSync(join(cwd, "data.tar.xz"), "d");
				return "";
			}
			if (command === "tar" && args[1] === "control.tar.xz") {
				return args[0] === "tf" ? "./control\n./postinst\n" : "Package: tinadec-office\n";
			}
			if (command === "tar" && args[1] === "data.tar.xz") {
				dataCalls.push(args[0]);
				if (args[0] === "tvf") {
					return [
						"-rwxr-xr-x root/root 100 2026-12-26 03:37 ./opt/TinadecOffice/TinadecOffice",
						"-rw-r--r-- root/root 20 2026-12-26 03:37 ./usr/share/applications/TinadecOffice.desktop",
						"-rwxr-xr-x root/root 64 2026-12-26 03:37 ./opt/TinadecOffice/resources/runtime/core/TinadecCore.Api",
					].join("\n");
				}
				if (args[0] === "xf") {
					const outDir = args[4];
					mkdirSync(join(outDir, "usr/share/applications"), { recursive: true });
					mkdirSync(join(outDir, "opt/TinadecOffice/resources/runtime/core"), { recursive: true });
					writeFileSync(join(outDir, "usr/share/applications/TinadecOffice.desktop"), "[Desktop Entry]\nExec=/opt/TinadecOffice/TinadecOffice %U\n");
					writeFileSync(join(outDir, "opt/TinadecOffice/resources/runtime/core/TinadecCore.Api"), createLinuxX64ElfHead());
					return "";
				}
			}
			throw new Error(`Unexpected command: ${command} ${args.join(" ")}`);
		},
	});
	assert.deepEqual(dataCalls, ["tvf", "xf"]);
	assert.match(result.desktopFile, /\[Desktop Entry\]/);
	assert.equal(result.runtimeFiles["core/TinadecCore.Api"].permissions, "-rwxr-xr-x");
	assert.equal(result.runtimeFiles["core/TinadecCore.Api"].size, 64);
});
