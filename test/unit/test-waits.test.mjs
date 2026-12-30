// The test helpers wait on the thing itself, keep the process alive while they wait, and fail within a time limit that
// names what they waited for. A wait that cannot end ends the test file early (Node 22 cancels the rest of the file once
// the event loop empties) or never ends it at all.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { STORAGE } from "../helpers/fixtures.mjs";
import { ask, ENTER, instance } from "../helpers/pi-session.mjs";

// The URLs themselves: a checkout path with a space or a percent sign is already encoded in them once.
const helper = new URL("../helpers/pi-session.mjs", import.meta.url).href;
const fixtures = new URL("../helpers/fixtures.mjs", import.meta.url).href;

test("an answer sent when nothing else keeps the process alive still reaches the test awaiting it", () => {
  // A question left with "Chat about this instead" is answered at once, in the same turn of the event loop, with nothing left running. The
  // awaiting test must still get it, round after round, with no test runner keeping the process alive.
  const script = `
    import { STORAGE } from ${JSON.stringify(fixtures)};
    import { ask, chatOn, instance } from ${JSON.stringify(helper)};
    let rounds = 0;
    for (let i = 0; i < 20; i++) {
      const f = instance();
      const running = ask(f, { questions: [STORAGE] });
      await f.type(chatOn(STORAGE));
      await running;
      rounds += 1;
    }
    process.stdout.write("\\nrounds completed: " + rounds + "\\n");
  `;
  // Run as a plain program, not as a child of this test runner, which would keep the process alive itself.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    env,
    timeout: 30_000,
  });
  // The test runner the helpers load prints its own empty summary too.
  assert.match(run.stdout, /^rounds completed: 20$/m, `exit ${run.status}\n${run.stdout}\n${run.stderr}`);
  assert.equal(run.status, 0, run.stderr);
});

test("a wait for a panel that never opens fails within its limit, naming the panel", { timeout: 3000 }, async () => {
  const f = instance();
  const start = Date.now();
  await assert.rejects(f.type([ENTER], 1, 200), /waited 200 ms for the panel to open 1 time \(it opened 0 times\)/);
  assert.ok(Date.now() - start < 1000, `failed after ${Date.now() - start} ms`);
});

test("an awaited answer that never comes fails within its limit, naming the call", { timeout: 3000 }, async () => {
  const f = instance();
  const start = Date.now();
  const running = ask(f, { questions: [STORAGE] }, 200);
  await assert.rejects(running, /waited 200 ms for the answer to call-\d+ to reach the model/);
  assert.ok(Date.now() - start < 1000, `failed after ${Date.now() - start} ms`);
});

test("a slash command that never returns fails within its limit, naming the command", { timeout: 3000 }, async () => {
  const f = instance();
  f.commands.set("stuck", { handler: () => new Promise(() => {}) });
  const start = Date.now();
  await assert.rejects(f.run("stuck", "", 200), /waited 200 ms for \/stuck to return/);
  assert.ok(Date.now() - start < 1000, `failed after ${Date.now() - start} ms`);
});
