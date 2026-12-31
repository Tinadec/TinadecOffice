import assert from "node:assert/strict";
import { test } from "node:test";

import { parseReleaseTargets } from "./merge-office-channel-catalog.mjs";
import { runtimeTargetKeys } from "./runtimeTargets.mjs";

const ALL = runtimeTargetKeys();

test("parseReleaseTargets returns the full shipping matrix when unset or blank", () => {
	assert.deepEqual(parseReleaseTargets(undefined), ALL);
	assert.deepEqual(parseReleaseTargets(""), ALL);
	assert.deepEqual(parseReleaseTargets("   "), ALL);
});

test("parseReleaseTargets narrows to a comma-separated subset with whitespace tolerated", () => {
	assert.deepEqual(parseReleaseTargets("win-x64,linux-x64"), ["win-x64", "linux-x64"]);
	assert.deepEqual(parseReleaseTargets(" win-x64 , osx-arm64 "), ["win-x64", "osx-arm64"]);
	assert.deepEqual(parseReleaseTargets("osx-arm64"), ["osx-arm64"]);
});

test("parseReleaseTargets rejects unknown targets and empty parsed sets", () => {
	assert.throws(() => parseReleaseTargets("win-x64,osx-x64"), /non-shipping target\(s\): osx-x64/);
	assert.throws(() => parseReleaseTargets(" , , "), /empty after parsing/);
});

test("parseReleaseTargets always returns a copy — callers cannot mutate the matrix", () => {
	const result = parseReleaseTargets("");
	assert.notEqual(result, ALL);
});
