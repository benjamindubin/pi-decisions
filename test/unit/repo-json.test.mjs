// repo.json carries every field the repository format requires, with lists that may be empty.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const data = JSON.parse(readFileSync(join(repo, "repo.json"), "utf8"));
const REQUIRED = [
  "schema",
  "name",
  "description",
  "version",
  "license",
  "badaios_settings",
  "needs",
  "commands",
].concat(["visibility", "preferences", "secrets", "owner_steps", "hooks", "jobs"]);

test("repo.json has every required field, including the hooks and jobs lists", () => {
  const missing = REQUIRED.filter((key) => !(key in data));
  assert.deepEqual(missing, []);
  assert.ok(Array.isArray(data.hooks), "hooks is a list, empty when the package registers none");
  assert.ok(Array.isArray(data.jobs), "jobs is a list, empty when the package installs none");
});

test("every package the code depends on is in repo.json's needs", () => {
  const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  const declared = Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies });
  const listed = new Set(data.needs.map((/** @type {{ name: string }} */ n) => n.name));
  assert.deepEqual(
    declared.filter((name) => !listed.has(name)),
    [],
  );
});

test("package.json's description is repo.json's, the repository's one description sentence", () => {
  const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  assert.equal(pkg.description, data.description);
});

test("each command in repo.json has name, does, and optional structured options/subcommands", () => {
  const allowed = new Set(["name", "does", "options", "subcommands"]);
  const checkNode = (/** @type {any} */ node) => {
    assert.equal(typeof node.name, "string");
    assert.ok(node.name.trim().length > 0);
    assert.equal(typeof node.does, "string");
    assert.ok(node.does.trim().length > 0);
    for (const key of Object.keys(node)) assert.ok(allowed.has(key), `unexpected command key: ${key}`);
    for (const sub of node.subcommands ?? []) checkNode(sub);
  };
  for (const command of data.commands) checkNode(command);
});
