// The check workflow runs once per push and on manual dispatch, without a duplicate pull_request trigger.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "..", "..");

test("check workflow triggers on push and workflow_dispatch only", () => {
  const text = readFileSync(join(root, ".github", "workflows", "check.yml"), "utf8");
  const match = /^on:\n((?: {2}[^\n]+\n)+)/m.exec(text);
  assert.ok(match, "check.yml must declare an on: trigger block");
  const triggers = match[1]
    .split("\n")
    .map((line) => line.trim().replace(/:$/, ""))
    .filter(Boolean);
  assert.deepEqual(triggers, ["push", "workflow_dispatch"]);
  assert.ok(!text.includes("for every push and pull request"), "workflow header should not claim a pull_request run");
});
