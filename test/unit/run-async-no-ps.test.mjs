// runAsync looks up the test's own process group when a run starts, so loading the helper needs no ps, and a run
// without ps fails with the helper's own message.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { tempDir } from "../helpers/fixtures.mjs";
import { KILL_TIMER_MS } from "../helpers/run-async.mjs";

const helper = new URL("../helpers/run-async.mjs", import.meta.url).href;

test("without ps on PATH, the helper loads, and a run fails with the helper's message naming why", (t) => {
  const empty = tempDir("pi-decisions-no-ps-", t);
  const script = `
    const { KILL_TIMER_MS, runAsync } = await import(${JSON.stringify(helper)});
    console.log("loaded");
    try {
      runAsync("true", [], { cwd: ${JSON.stringify(empty)}, env: process.env, timeout: KILL_TIMER_MS });
    } catch (error) {
      console.log(error.constructor.name + ": " + error.message);
    }
  `;
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    env: { ...env, PATH: empty },
    timeout: KILL_TIMER_MS,
  });
  assert.match(r.stdout, /^loaded$/m, r.stderr);
  assert.match(r.stdout, /^Error: run-async\.mjs: ps could not be run: /m, r.stdout + r.stderr);
});
