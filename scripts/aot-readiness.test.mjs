import assert from "node:assert/strict";
import test from "node:test";
import { aggregate, memberOf, parseWarnings, toMarkdown } from "./aot-readiness.mjs";

// Real lines from a Native AOT publish of TinadecCore.Api, so the parser is exercised
// against the shapes the ILLink/ILC analyzers actually emit.
const LOG = [
	"C:\\git\\agent\\TinadecOffice\\TinadecCore\\Persistence\\PostgresProjectVectorDatabase.cs(60,57): warning IL3050: Using member 'System.Text.Json.JsonSerializer.Serialize<TValue>(TValue, JsonSerializerOptions)' which has 'RequiresDynamicCodeAttribute' can break functionality when AOT compiling. [C:\\git\\agent\\TinadecOffice\\TinadecCore\\Persistence\\TinadecCore.Persistence.csproj]",
	"C:\\git\\agent\\TinadecOffice\\TinadecCore\\Persistence\\Configuration\\ConfigurationProjectionCoordinator.cs(636,132): warning IL2060: Call to 'System.Reflection.MethodInfo.MakeGenericMethod(params Type[])' can not be statically analyzed. [C:\\git\\agent\\TinadecOffice\\TinadecCore\\Persistence\\TinadecCore.Persistence.csproj]",
	"C:\\git\\agent\\TinadecOffice\\TinadecCore\\Persistence\\Configuration\\ConfigurationProjectionCoordinator.cs(638,16): warning IL2091: 'TEntity' generic argument does not satisfy 'DynamicallyAccessedMemberTypes.PublicConstructors' in 'Microsoft.EntityFrameworkCore.DbContext.Set<TEntity>()'. [C:\\git\\agent\\TinadecOffice\\TinadecCore\\Persistence\\TinadecCore.Persistence.csproj]",
	"C:\\git\\agent\\TinadecOffice\\TinadecCore\\TinaChat\\TinaChatService.Tools.cs(54): Trim analysis warning IL2026: TinadecCore.TinaChat.TinaChatService.<ExecuteAsync>d__182.MoveNext(): Using member 'System.Text.Json.JsonSerializer.Serialize<Object>(Object,JsonSerializerOptions)' which has 'RequiresUnreferencedCodeAttribute'. [C:\\git\\agent\\TinadecOffice\\TinadecCore\\Api\\TinadecCore.Api.csproj]",
	"C:\\git\\agent\\TinadecOffice\\TinadecCore\\Api\\Program.cs(79,9): warning CS8602: Dereference of a possibly null reference. [C:\\git\\agent\\TinadecOffice\\TinadecCore\\Api\\TinadecCore.Api.csproj]",
	"  TinadecCore.Persistence -> C:\\out\\TinadecCore.Persistence.dll",
].join("\n");

test("parseWarnings keeps only IL warnings and reads file, position, project", () => {
	const warnings = parseWarnings(LOG);
	assert.equal(warnings.length, 4);
	assert.deepEqual(
		warnings.map((warning) => warning.code),
		["IL3050", "IL2060", "IL2091", "IL2026"],
	);
	assert.equal(warnings[0].file, "C:\\git\\agent\\TinadecOffice\\TinadecCore\\Persistence\\PostgresProjectVectorDatabase.cs");
	assert.equal(warnings[0].line, 60);
	assert.equal(warnings[0].column, 57);
	assert.equal(warnings[0].project, "TinadecCore.Persistence.csproj");
	// The ILC phase omits the column.
	assert.equal(warnings[3].line, 54);
	assert.equal(warnings[3].column, null);
});

test("parseWarnings drops compiler warnings and plain build output", () => {
	const codes = parseWarnings(LOG).map((warning) => warning.code);
	assert.ok(!codes.includes("CS8602"));
});

test("memberOf collapses generic instantiations to one row", () => {
	assert.equal(
		memberOf("Using member 'System.Text.Json.JsonSerializer.Serialize<TValue>(TValue, JsonSerializerOptions)' which has 'RequiresDynamicCodeAttribute'"),
		"System.Text.Json.JsonSerializer.Serialize",
	);
	assert.equal(memberOf("Call to 'System.Reflection.MethodInfo.MakeGenericMethod(params Type[])' can not be statically analyzed."), "System.Reflection.MethodInfo.MakeGenericMethod");
	assert.equal(memberOf("'TEntity' generic argument does not satisfy 'DynamicallyAccessedMemberTypes.PublicConstructors'"), "TEntity");
});

test("aggregate ranks by count descending and counts every warning", () => {
	const report = aggregate(parseWarnings(LOG));
	assert.equal(report.total, 4);
	assert.equal(report.byCode.length, 4);
	assert.deepEqual(report.byProject, [
		{ value: "TinadecCore.Persistence.csproj", count: 3 },
		{ value: "TinadecCore.Api.csproj", count: 1 },
	]);
});

test("toMarkdown states the total so an empty report cannot read as a pass", () => {
	const markdown = toMarkdown({ solution: "TinadecCore.slnx", configuration: "Release", buildExitCode: 0, ...aggregate(parseWarnings(LOG)) });
	assert.match(markdown, /warnings: \*\*4\*\*/);
	assert.match(markdown, /\| `IL3050` \| 1 \|/);
});
