// When an explained question's panel comes back. The rule: it comes back by itself when the explaining turn ends
// normally, as soon as no other panel is on screen; if you stop that turn, it stays on its line above the prompt until Option+D, a click on the line, or /question. And an Explain
// request that reaches the conversation after a stop is never announced as an answer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { STORAGE } from "../helpers/fixtures.mjs";
import { instance, settle } from "../helpers/pi-session.mjs";

const EXPLAIN = String(STORAGE.options.length + 2);
let calls = 0;
const ask = (/** @type {any} */ f, /** @type {any} */ question = STORAGE) =>
  f.tools.get("decision_ask").execute(`er-${++calls}`, { questions: [question] }, undefined, undefined, f.ctx);

/** Asks the storage question and chooses Explain on it; it is then set aside, waiting for the turn to end. */
async function explained(/** @type {any} */ f) {
  await ask(f);
  await f.type([EXPLAIN, "\r"]);
  await settle();
  assert.match(f.screen(), /Which storage.*to answer/, "set aside while the agent explains");
}

test("a stopped explaining turn leaves the question on its line, and the next turn that ends does not bring it back", async () => {
  const f = instance();
  await explained(f);
  f.emit("agent_settled", { aborted: true });
  await settle();
  assert.match(f.screen(), /Which storage.*to answer/, "still set aside after the stop");
  // A later turn, about something else, ends normally.
  f.emit("agent_settled", { aborted: false });
  await settle();
  assert.match(f.screen(), /Which storage.*to answer/, "the stop is the person's: no return on a later turn");
  // Option+D still brings it back.
  f.send("\x1b[100;3u");
  await settle();
  assert.match(f.screen(), /1\. Memory/);
});
