// How a run settles: one outcome, set once by the first of the kill timer and the child's close, then one wait for the
// killed groups to be gone, then the run settles with that outcome. The exit wait is held here through the helper's
// awaitExit parameter, so each test can see the run unsettled while the wait is held.
import assert from "node:assert/strict";
import { test } from "node:test";
import { tempDir } from "../helpers/fixtures.mjs";
import { KILL_TIMER_MS, killAndAwait, readIds, runAsync, untilExited } from "../helpers/run-async.mjs";

/**
 * An exit wait the test holds. Each call is recorded and waits until the test releases it; released, it does the real
 * wait, untilExited.
 */
function heldWait() {
  /** @type {{ ids: { pids: number[], groups: number[] }, release: () => void }[]} */
  const calls = [];
  /** @type {(() => void)[]} */
  let waiting = [];
  /** @param {{ pids: number[], groups: number[] }} ids */
  const awaitExit = (ids) =>
    new Promise((resolve, reject) => {
      calls.push({ ids, release: () => untilExited(ids).then(resolve, reject) });
      const due = waiting;
      waiting = [];
      for (const wake of due) wake();
    });
  /** Resolves with call `n` (from 1) once it has been made. @param {number} n */
  const call = (n) =>
    new Promise((resolve) => {
      const check = () => (calls.length >= n ? resolve(calls[n - 1]) : waiting.push(check));
      check();
    });
  return { calls, awaitExit, call };
}

test("the held wait's call(3), asked for before any wait, resolves at the third call", async () => {
  const held = heldWait();
  const third = held.call(3);
  const none = { pids: [], groups: [] };
  for (let i = 0; i < 3; i++) held.awaitExit(none);
  assert.equal(await third, held.calls[2]);
});

/** The run's state, read without waiting: pending, resolved or rejected. @param {Promise<unknown>} promise */
function track(promise) {
  let state = "pending";
  promise.then(
    () => {
      state = "resolved";
    },
    () => {
      state = "rejected";
    },
  );
  return () => state;
}

/** Lets every queued callback run, so a settlement that is coming has happened. */
const turns = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};

/**
 * Waits for exit-wait call `n`, or fails at once when the run settles first, as a run that does not wait would.
 * @param {ReturnType<typeof heldWait>} held
 * @param {Promise<unknown>} job
 * @param {number} n
 */
const nextCall = (held, job, n) =>
  Promise.race([
    held.call(n),
    job.then(
      () => assert.fail("the run settled before its exit wait"),
      () => assert.fail("the run settled before its exit wait"),
    ),
  ]);

test("on close, the run stays unsettled while its exit wait is held, then resolves with the close result", async (t) => {
  const held = heldWait();
  // Registered before the folder, so it runs first: whatever the test's outcome, every group the run was waiting on
  // is killed and waited for.
  t.after(() => killAndAwait({ pids: [], groups: held.calls.flatMap((c) => c.ids.groups) }));
  const cwd = tempDir("pi-decisions-settle-", t);
  const job = runAsync("sh", ["-c", "echo the command ran"], {
    cwd,
    env: process.env,
    timeout: KILL_TIMER_MS,
    awaitExit: held.awaitExit,
  });
  const state = track(job);
  const first = /** @type {any} */ (await nextCall(held, job, 1));
  await turns();
  assert.equal(state(), "pending");
  first.release();
  const result = await job;
  assert.match(result.stdout, /the command ran/);
});

test("on the kill timer, the run stays unsettled while its exit wait is held, then rejects with the timeout", async (t) => {
  const held = heldWait();
  // Registered before the folder, so it runs first: whatever the test's outcome, every group the run was waiting on
  // is killed and waited for.
  t.after(() => killAndAwait({ pids: [], groups: held.calls.flatMap((c) => c.ids.groups) }));
  const cwd = tempDir("pi-decisions-settle-", t);
  // The test's own short value for the kill timer.
  const job = runAsync("sh", ["-c", "exec sleep 100000"], {
    cwd,
    env: process.env,
    timeout: 300,
    awaitExit: held.awaitExit,
  });
  const state = track(job);
  const first = /** @type {any} */ (await nextCall(held, job, 1));
  await turns();
  assert.equal(state(), "pending");
  first.release();
  await assert.rejects(job, /stopped by the kill timer/);
});

test("a program the command left behind in its group is gone when the run resolves after a clean close", async (t) => {
  /** @type {string | undefined} */
  let idFile;
  // Registered before the folder, so it runs first: whatever the test's outcome, the program left behind is killed
  // and waited for.
  t.after(() => killAndAwait({ pids: idFile ? readIds(idFile) : [], groups: [] }));
  const cwd = tempDir("pi-decisions-settle-", t);
  idFile = `${cwd}/left-behind`;
  // The shell leaves a sleep running in its group, with its own output away from the run's pipes so the shell's exit
  // closes them, writes the sleep's id as one line, and exits 0.
  const job = runAsync(
    "sh",
    ["-c", 'sleep 100000 >/dev/null 2>&1 </dev/null & echo "$!" > "$1"; exit 0', "sh", idFile],
    {
      cwd,
      env: process.env,
      timeout: KILL_TIMER_MS,
    },
  );
  await job;
  await untilExited({ pids: readIds(idFile), groups: [] }, 0);
});

test("when the exit wait itself fails, the run rejects with that failure instead of hanging or resolving", async (t) => {
  const cwd = tempDir("pi-decisions-settle-", t);
  const job = runAsync("sh", ["-c", "echo the command ran"], {
    cwd,
    env: process.env,
    timeout: KILL_TIMER_MS,
    awaitExit: async () => {
      throw new Error("the exit wait broke");
    },
  });
  await assert.rejects(job, /the exit wait broke/);
});

test("a close that arrives while the timer's exit wait is held does not settle the run: it rejects with the timeout, once", async (t) => {
  const held = heldWait();
  // Registered before the folder, so it runs first: whatever the test's outcome, every group the run was waiting on
  // is killed and waited for.
  t.after(() => killAndAwait({ pids: [], groups: held.calls.flatMap((c) => c.ids.groups) }));
  const cwd = tempDir("pi-decisions-settle-", t);
  /** @type {() => void} */
  let closed = () => {};
  const close = new Promise((resolve) => {
    closed = () => resolve(undefined);
  });
  const job = runAsync("sh", ["-c", "exec sleep 100000"], {
    cwd,
    env: process.env,
    timeout: 300,
    awaitExit: held.awaitExit,
    onClose: () => closed(),
  });
  const state = track(job);
  const first = /** @type {any} */ (await nextCall(held, job, 1));
  // The kill has ended the command, so its close comes while the wait is held.
  await close;
  await turns();
  assert.equal(state(), "pending", "the close did not settle the run");
  first.release();
  await assert.rejects(job, /stopped by the kill timer/);
  assert.equal(held.calls.length, 1, "the close started no second wait");
});

test("a group reported during the exit wait is waited for too, and the run stays pending until that wait ends", async (t) => {
  const held = heldWait();
  /** @type {string | undefined} */
  let pidFile;
  // Registered before the folder, so it runs first: whatever the test's outcome, the reporter and every group the run
  // was waiting on are killed and waited for.
  t.after(() =>
    killAndAwait({
      pids: pidFile ? readIds(pidFile) : [],
      groups: [...held.calls.flatMap((c) => c.ids.groups), ...(pidFile ? readIds(pidFile) : [])],
    }),
  );
  const cwd = tempDir("pi-decisions-settle-", t);
  pidFile = `${cwd}/reporter`;
  // The reporter leads a session of its own. Before anything else it writes its id as one complete line, then tells
  // the command it is ready. It learns that the command is gone from the end of the pipe the command holds open to it,
  // and only then reports its group the way the screen helper does, on standard output. Nothing in it waits on time.
  const reporter = [
    'const fs = require("node:fs");',
    'fs.writeFileSync(process.argv[1], process.pid + "\\n");',
    'fs.writeSync(3, "ready\\n");',
    'process.stdin.on("end", () => {',
    '  process.stdout.write(JSON.stringify({ pid: process.pid }) + "\\n");',
    "  setInterval(() => {}, 1 << 30);",
    "});",
    "process.stdin.resume();",
  ].join("\n");
  // The command starts the reporter, holds its input pipe, and never ends by itself.
  const command = [
    'const { spawn } = require("node:child_process");',
    `spawn(process.execPath, ["-e", ${JSON.stringify(reporter)}, process.argv[1]], {`,
    "  detached: true,",
    '  stdio: ["pipe", "inherit", "inherit", "pipe"],',
    "});",
    "setInterval(() => {}, 1 << 30);",
  ].join("\n");
  // The kill timer is the value the kill-timer tests use: the reporter needs only to start and write one line first.
  const job = runAsync(process.execPath, ["-e", command, /** @type {string} */ (pidFile)], {
    cwd,
    env: process.env,
    timeout: 3000,
    awaitExit: held.awaitExit,
  });
  const state = track(job);
  const first = /** @type {any} */ (await nextCall(held, job, 1));
  const reported = readIds(/** @type {string} */ (pidFile))[0];
  assert.ok(reported, "the reporter wrote its id before the kill timer fired");
  // The reporter is killed only once its report has been read, so its exit means the run knows its group.
  await untilExited({ pids: [reported], groups: [] });
  first.release();
  const second = /** @type {any} */ (await nextCall(held, job, 2));
  assert.ok(second.ids.groups.includes(reported), "the reported group is in the second wait");
  await turns();
  assert.equal(state(), "pending", "the run waits for the reported group");
  second.release();
  await assert.rejects(job, /stopped by the kill timer/);
});
