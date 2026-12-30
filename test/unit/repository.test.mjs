// The repository's own checks, license and version stay as the standard requires.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { VERSION } from "../../lib/version.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (/** @type {string} */ file) => readFileSync(join(repo, file), "utf8");

test("the repository and its package have the MIT license, and nothing keeps npm from publishing the package", () => {
  assert.equal(JSON.parse(read("repo.json")).license, "MIT");
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.license, "MIT");
  assert.equal(pkg.private, undefined);
  assert.match(read("LICENSE"), /^MIT License\n/);
});

test("the version the records name is the package's version", () => {
  assert.equal(VERSION, JSON.parse(read("package.json")).version);
  assert.equal(VERSION, JSON.parse(read("repo.json")).version);
});

test("Semgrep scans the whole repository with its downloaded rule packs, leaving out only dependencies", () => {
  assert.match(read("script/check"), /^script\/scan-code$/m);
  const scan = read("script/scan-code");
  for (const pack of ["default", "secrets", "command-injection"]) assert.match(scan, new RegExp(`/${pack}\\.yml`));
  assert.match(scan, / \. \\$/m);
  assert.equal(existsSync(join(repo, ".semgrep")), false);
  const ignored = read(".semgrepignore")
    .split("\n")
    .filter((line) => line && !line.startsWith("#"));
  assert.deepEqual(ignored, ["node_modules/"]);
});
