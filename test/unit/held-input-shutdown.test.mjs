// Characters held for the end of the event-loop turn while the panel chooses are dropped when the instance shuts down
// in that turn, as on a reload: they never reach the old instance's terminal interface.
import assert from "node:assert/strict";
import { test } from "node:test";
import { STORAGE } from "../helpers/fixtures.mjs";
import { instance, settle } from "../helpers/pi-session.mjs";

test("text held when a reload shuts the instance down never reaches the old prompt", async () => {
  const f = instance();
  /** @type {string[]} */
  const pasted = [];
  /** @type {any} */ (f.ctx.ui).pasteToEditor = (/** @type {string} */ text) => pasted.push(text);
  void f.tools.get("decision_ask").execute("held-1", { questions: [STORAGE] }, undefined, undefined, f.ctx);
  await f.type([]);
  // Two characters in one turn are text for the prompt, held until the turn ends; the reload comes first.
  f.send("o");
  f.send("k");
  f.stop();
  instance(f.s);
  await settle();
  assert.deepEqual(pasted, [], "nothing pasted through the old instance");
});
