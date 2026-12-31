// The wait for a test's processes to exit: bounded, never answered from a missing ps reading, and refusing ids that are
// not believable. It needs only sleep and ps, so it runs with the unit tests.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, untilExit } from "../helpers/fixtures.mjs";
import { untilExited } from "../helpers/run-async.mjs";

/**
 * Starts `sleep 100000` for a test. In order: SIGKILL is registered to end it when the test ends, it is registered with
 * untilExit, and only then is the test's folder made, so the folder's cleanup, which runs after the kill, waits for its
 * exit. Nothing is asserted before this returns.
 * @param {import("node:test").TestContext} t
 */
function sleeper(t) {
  const child = spawn("sleep", ["100000"], { stdio: "ignore" });
  t.after(() => child.kill("SIGKILL"));
  untilExit(t, child);
  const dir = tempDir("pi-decisions-until-exited-", t);
  return { pid: /** @type {number} */ (child.pid), dir };
}

test("a process still running when the wait's bound passes is named by id and command, and ended", async (t) => {
  const { pid } = sleeper(t);
  // The test's own short bound, so the test does not take as long as a real run's.
  await assert.rejects(untilExited({ pids: [pid], groups: [] }, 500), (/** @type {Error} */ error) =>
    error.message.endsWith(`still running 500 ms after the kill, now ended by id:\n${pid} sleep 100000`),
  );
  // The wait ended it by its id: a second wait, bounded by the helper's own value, finds it gone.
  await untilExited({ pids: [pid], groups: [] });
});

// A process counts as exited only when ps ran and showed it gone. When ps cannot answer, the wait fails naming why, and
// never reports the process as exited.
for (const [what, script, error] of /** @type {[string, string | null, RegExp][]} */ ([
  ["ps is not on PATH", null, /ps could not be run/],
  ["ps exits with an error", "#!/bin/sh\necho 'ps: broken' >&2\nexit 3\n", /ps exited with status 3: ps: broken/],
  ["ps is ended by a signal", "#!/bin/sh\nkill -KILL $$\n", /ps was ended by SIGKILL/],
  ["ps prints nothing at all", "#!/bin/sh\nexit 0\n", /ps did not give this process's group/],
  // It still answers the lookup of the test's own group, and prints nothing for the list of processes.
  [
    "ps prints no list",
    '#!/bin/sh\ncase "$*" in *-A*) exit 0 ;; *) exec /bin/ps "$@" ;; esac\n',
    /ps did not list this process/,
  ],
])) {
  test(`when ${what}, the wait for a running process fails naming that, and does not report it exited`, async (t) => {
    const { pid, dir } = sleeper(t);
    if (script) {
      writeFileSync(join(dir, "ps"), script);
      chmodSync(join(dir, "ps"), 0o755);
    }
    const path = process.env.PATH;
    t.after(() => {
      process.env.PATH = path;
    });
    process.env.PATH = dir;
    await assert.rejects(untilExited({ pids: [pid], groups: [] }), error);
  });
}

test("a list of processes longer than Node's default buffer is read to its end", async (t) => {
  const { pid, dir } = sleeper(t);
  // One line of two million characters before the real list, as on a computer that runs many long commands.
  const long = `/usr/bin/awk 'BEGIN { printf "%2000000s\\n", "" }'`;
  writeFileSync(join(dir, "ps"), `#!/bin/sh\ncase "$*" in *-A*) ${long} ;; esac\nexec /bin/ps "$@"\n`);
  chmodSync(join(dir, "ps"), 0o755);
  const path = process.env.PATH;
  t.after(() => {
    process.env.PATH = path;
  });
  process.env.PATH = dir;
  await assert.rejects(untilExited({ pids: [pid], groups: [] }, 100), /sleep|node/);
});

for (const [what, ids] of /** @type {[string, { pids: number[], groups: number[] }][]} */ ([
  ["group 0", { pids: [], groups: [0] }],
  ["group 1", { pids: [], groups: [1] }],
  ["process 1", { pids: [1], groups: [] }],
  ["this process", { pids: [process.pid], groups: [] }],
])) {
  test(`a wait on ${what} is refused before it waits or signals anything`, async () => {
    await assert.rejects(untilExited(ids), /is not a believable id/);
  });
}
