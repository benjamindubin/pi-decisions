// killAndAwait, the cleanup for processes a test starts itself, and readIds, which reads the ids a stand-in wrote down.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, untilExit } from "../helpers/fixtures.mjs";
import { killAndAwait, readIds, untilExited } from "../helpers/run-async.mjs";

test("killAndAwait sends SIGKILL to a live id and a live group, and returns only when both are gone", async (t) => {
  const plain = spawn("sleep", ["100000"], { stdio: "ignore" });
  // A child in a process group of its own, which it leads.
  const leader = spawn("sleep", ["100000"], { stdio: "ignore", detached: true });
  for (const child of [plain, leader]) {
    t.after(() => child.kill("SIGKILL"));
    untilExit(t, child);
  }
  tempDir("pi-decisions-kill-and-await-", t);
  const ids = [/** @type {number} */ (plain.pid), /** @type {number} */ (leader.pid)];
  await killAndAwait({ pids: [ids[0]], groups: [ids[1]] });
  // Gone at once: a wait with no time at all finds neither.
  await untilExited({ pids: ids, groups: [] }, 0);
});

test("killAndAwait skips 0, 1, NaN, the test's own group and its own pid, without throwing or signalling", async () => {
  const own = Number(spawnSync("ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8" }).stdout.trim());
  /** @type {[number, string][]} */
  const signalled = [];
  await killAndAwait(
    { pids: [0, 1, Number.NaN, process.pid, own], groups: [0, 1, Number.NaN, own] },
    { kill: (id, signal) => signalled.push([id, signal]) },
  );
  assert.deepEqual(signalled, []);
});

for (const [what, text, ids] of /** @type {[string, string, number[]][]} */ ([
  ["an empty file", "", []],
  ["a line without its newline", "54321", []],
  ["a line cut in the middle of a number", "54321 6789\n543", [54321, 6789]],
  ["a complete line", "54321 6789\n", [54321, 6789]],
])) {
  test(`readIds reads only complete lines: ${what}`, (t) => {
    const file = join(tempDir("pi-decisions-read-ids-", t), "ids");
    writeFileSync(file, text);
    assert.deepEqual(readIds(file), ids);
  });
}

test("readIds reads nothing from a file that does not exist", (t) => {
  assert.deepEqual(readIds(join(tempDir("pi-decisions-read-ids-", t), "missing")), []);
});
