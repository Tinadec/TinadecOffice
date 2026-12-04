#!/usr/bin/env node
/**
 * Measures how far a .NET solution is from Native AOT / trimming, and writes the
 * result as a sortable list instead of 4000 interleaved console warnings.
 *
 * The analyzers are switched on from the command line, so no project file changes and
 * no developer's ordinary build gains thousands of warnings. `IsAotCompatible` /
 * `IsTrimmable` are deliberately NOT set: they stamp an assembly-level claim into
 * packable libraries, and this script exists to find out whether that claim would be true.
 *
 * Usage: node scripts/aot-readiness.mjs --solution <path> --out <dir> [--configuration Release] [--allow-clean]
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WARNING_LINE =
	/^(?<file>.+?)\((?<line>\d+)(?:,(?<column>\d+))?\):\s+(?:(?:Trim|AOT) analysis )?warning\s+(?<code>IL\d{4}):\s+(?<message>.*?)\s+\[(?<project>[^\]]+)\]\s*$/;

/// The member a warning is about, so `JsonSerializer.Serialize` does not appear 184 times.
export function memberOf(message) {
	const quoted = message.match(/(?:Using member|Call to) '(?<member>[^']+)'/);
	if (quoted?.groups?.member) return normalizeMember(quoted.groups.member);
	const argument = message.match(/'(?<member>[^']+)' generic argument does not satisfy/);
	if (argument?.groups?.member) return normalizeMember(argument.groups.member);
	return message.length > 120 ? `${message.slice(0, 120)}…` : message;
}

/// Generic arguments and parameter lists differ per call site; the member does not.
function normalizeMember(member) {
	return member.replace(/<.*$/, "").replace(/\(.*$/, "");
}

export function parseWarnings(text) {
	const warnings = [];
	for (const raw of text.split(/\r?\n/)) {
		const match = WARNING_LINE.exec(raw.trim());
		if (!match?.groups) continue;
		const { file, line, column, code, message, project } = match.groups;
		warnings.push({
			code,
			file,
			line: Number(line),
			column: column ? Number(column) : null,
			project: project.split(/[\\/]/).pop(),
			projectPath: project,
			member: memberOf(message),
			message,
		});
	}
	return warnings;
}

function rank(warnings, key) {
	const counts = new Map();
	for (const warning of warnings) {
		const value = warning[key];
		counts.set(value, (counts.get(value) ?? 0) + 1);
	}
	return [...counts.entries()].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

export function aggregate(warnings) {
	return {
		total: warnings.length,
		byCode: rank(warnings, "code"),
		byProject: rank(warnings, "project"),
		byMember: rank(warnings, "member"),
		byFile: rank(warnings, "file"),
	};
}

function table(title, rows, header) {
	const lines = [`### ${title}`, "", `| ${header} | warnings |`, "| --- | ---: |"];
	for (const row of rows.slice(0, 40)) lines.push(`| \`${row.value}\` | ${row.count} |`);
	if (rows.length > 40) lines.push(`| … ${rows.length - 40} more | |`);
	return `${lines.join("\n")}\n`;
}

export function toMarkdown(report) {
	return [
		"# Native AOT / trimming readiness",
		"",
		`- solution: \`${report.solution}\``,
		`- configuration: \`${report.configuration}\``,
		`- analyzers: \`EnableAotAnalyzer=true\`, \`EnableTrimAnalyzer=true\``,
		`- warnings: **${report.total}**`,
		`- build exit code: ${report.buildExitCode}`,
		"",
		table("By warning code", report.byCode, "code"),
		table("By member", report.byMember, "member"),
		table("By project", report.byProject, "project"),
		table("By file", report.byFile, "file"),
	].join("\n");
}

function parseArgs(argv) {
	const args = { solution: null, out: null, configuration: "Release", allowClean: false };
	for (let i = 0; i < argv.length; i += 1) {
		const flag = argv[i];
		if (flag === "--solution") args.solution = argv[++i];
		else if (flag === "--out") args.out = argv[++i];
		else if (flag === "--configuration") args.configuration = argv[++i];
		else if (flag === "--allow-clean") args.allowClean = true;
		else throw new Error(`unknown argument: ${flag}`);
	}
	if (!args.solution || !args.out) throw new Error("usage: node scripts/aot-readiness.mjs --solution <path> --out <dir>");
	return args;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const args = parseArgs(process.argv.slice(2));
	const outDir = resolve(args.out);
	mkdirSync(outDir, { recursive: true });

	const build = spawnSync(
		"dotnet",
		[
			"build",
			args.solution,
			"-c",
			args.configuration,
			"-p:EnableAotAnalyzer=true",
			"-p:EnableTrimAnalyzer=true",
			"--nologo",
		],
		{ encoding: "utf8", maxBuffer: 512 * 1024 * 1024, windowsHide: true },
	);
	if (build.error) {
		console.error(`[aot-readiness] failed to launch dotnet: ${build.error.message}`);
		process.exit(1);
	}

	const log = `${build.stdout ?? ""}\n${build.stderr ?? ""}`;
	const warnings = parseWarnings(log);
	const report = {
		solution: args.solution,
		configuration: args.configuration,
		buildExitCode: build.status ?? 1,
		...aggregate(warnings),
	};

	writeFileSync(join(outDir, "build.log"), log);
	writeFileSync(join(outDir, "aot-readiness.json"), `${JSON.stringify({ ...report, warnings }, null, 2)}\n`);
	writeFileSync(join(outDir, "aot-readiness.md"), toMarkdown(report));

	console.log(`[aot-readiness] ${report.total} warnings in ${args.solution}`);
	for (const row of report.byCode.slice(0, 15)) console.log(`  ${row.value}  ${row.count}`);
	console.log("[aot-readiness] top members:");
	for (const row of report.byMember.slice(0, 15)) console.log(`  ${row.count}  ${row.value}`);

	if (report.buildExitCode !== 0) {
		console.error(`[aot-readiness] build failed with exit code ${report.buildExitCode}`);
		process.exit(1);
	}
	if (report.total === 0 && !args.allowClean) {
		// Zero warnings from a solution that is nowhere near AOT-clean means the instrument
		// stopped measuring, not that the code became clean. Fail rather than report "clean".
		console.error(
			"[aot-readiness] 0 warnings found. Either the analyzers did not run, or the solution is genuinely clean — rerun with --allow-clean once you have confirmed which.",
		);
		process.exit(3);
	}
}
