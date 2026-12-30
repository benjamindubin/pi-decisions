// The terminal tests run the screen helper under a kill timer, which bounds every wait that has no limit of its own.
// When the timer fires, the run must end then, whatever its processes do: none may be left, and the failure names the
// step it was on and the last screen. The stand-in here plays the screen helper without uv or a pseudo-terminal, so
// the timer starts counting with the stand-in already running.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir } from "../helpers/fixtures.mjs";
import { killAndAwait, readIds, runAsync, untilExited } from "../helpers/run-async.mjs";

const missing = spawnSync("python3", ["--version"]).status !== 0;

test("when the kill timer fires, the run ends at once, no process it started is left, and the failure names the step", {
  skip: missing ? "needs python3" : false,
}, async (t) => {
  /** @type {string | undefined} */
  let pids;
  // Registered before the folder, so it runs first when the test ends, on every path: it sends SIGKILL to each process
  // the stand-in wrote down and to their groups, and waits for them to be gone, bounded by KILL_TIMER_MS, before the
  // folder's cleanup runs. The ids are read when it runs, from complete lines only; a missing, empty or unfinished
  // file means nothing to wait for.
  t.after(async () => {
    const ids = pids ? readIds(pids) : [];
    await killAndAwait({ pids: ids, groups: ids.slice(0, 2) });
  });
  const root = tempDir("pi-decisions-kill-", t);
  pids = join(root, "pids");
  // A stand-in for the screen helper that ignores SIGTERM and the hang-up. It starts a program that leads a process
  // group of its own, as the program in the pseudo-terminal does, and a program that holds the output pipe open. It
  // reports like the screen helper, then never ends.
  const program = [
    'trap "" TERM HUP',
    "python3 -c 'import os, time; os.setsid(); time.sleep(100000)' &",
    "leader=$!",
    "sleep 100000 &",
    'printf \'{"pid": %s}\\n\' "$leader"',
    'printf \'{"step": {"until": "a line this program never prints"}}\\n\'',
    'printf \'{"screen": ["the stand-in is waiting", ""]}\\n\'',
    'echo "$$ $leader $!" > "$1"',
    "wait",
  ].join("\n");
  // The test's own short value for the kill timer, so the test does not take as long as a real run's.
  const error = await runAsync("sh", ["-c", program, "sh", /** @type {string} */ (pids)], {
    cwd: root,
    env: process.env,
    timeout: 3000,
  }).then(
    () => assert.fail("the run ended by itself"),
    (/** @type {any} */ e) => e,
  );
  assert.match(error.message, /stopped by the kill timer on step \{"until":"a line this program never prints"\}/);
  assert.match(error.message, /the stand-in is waiting/, "the failure shows the last screen");
  const started = readIds(/** @type {string} */ (pids));
  const groups = new Set([started[0], started[1]]);
  // Each process it started has exited, waited for up to the helper's kill-timer value.
  await untilExited({ pids: started, groups: [...groups] });
});
