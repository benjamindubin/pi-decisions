// A wait set in config.json may be longer than one Node timer can hold, which Node would cut to 1 ms. Each such wait
// lasts as long as the person set it. The backend's timeoutMs is tested in backend.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeLimit } from "../../lib/judge.mjs";
import { Judgments } from "../../lib/judgments.mjs";

const LONGEST_TIMER = 2 ** 31 - 1;
const turn = () => new Promise((resolve) => setImmediate(resolve));

test("a classifierTimeoutMs above Node's longest timer lasts as long as it says", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const limit = timeLimit(LONGEST_TIMER + 1_000);
  t.mock.timers.tick(LONGEST_TIMER);
  t.mock.timers.tick(999);
  assert.equal(limit.signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(limit.signal.aborted, true);
  assert.equal(limit.signal.reason.name, "TimeoutError");
});

test("a quitWaitMs above Node's longest timer lasts as long as it says", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const judgments = new Judgments(/** @type {any} */ ({}));
  /** @type {(value?: unknown) => void} */
  let saved = () => {};
  judgments.track(new Promise((resolve) => (saved = resolve)));
  let over = false;
  const quit = judgments.quit(LONGEST_TIMER + 1_000)?.then(() => (over = true));
  t.mock.timers.tick(LONGEST_TIMER);
  t.mock.timers.tick(999);
  await turn();
  assert.equal(over, false);
  t.mock.timers.tick(1);
  await quit;
  assert.equal(over, true);
  saved();
});

test("a wait that is called off ends no judgment later", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const limit = timeLimit(LONGEST_TIMER + 1_000);
  t.mock.timers.tick(LONGEST_TIMER);
  limit.done();
  t.mock.timers.tick(LONGEST_TIMER);
  assert.equal(limit.signal.aborted, false);
});
