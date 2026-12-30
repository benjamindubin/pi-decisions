// A question set aside comes back after a reload, a resume or a restart exactly as it was left: its row, the words typed
// in its answer and note, and the field that was open. The session keeps the place; a kept place that does not fit the
// form is not used.
import assert from "node:assert/strict";
import { test } from "node:test";
import { keptState, startState } from "../../lib/card.mjs";
import { form, STORAGE } from "../helpers/fixtures.mjs";
import { instance, records, settle } from "../helpers/pi-session.mjs";

const DOWN = "\x1b[B";
const OPTION_D = "\x1b[100;3u";
let calls = 0;
const ask = (/** @type {any} */ f) =>
  f.tools.get("decision_ask").execute(`kept-${++calls}`, { questions: [STORAGE] }, undefined, undefined, f.ctx);

/** A new instance on the same session, as a reload, a resume or a restart makes it; then Option+D. */
async function again(/** @type {any} */ f) {
  f.stop();
  const next = instance(f.s);
  await settle();
  next.send(OPTION_D);
  await settle();
  return next;
}

test("the words typed in the answer, with its field open, come back after a reload", async () => {
  const f = instance();
  void ask(f);
  // Row 3 takes typing at once; Pi stops with the panel on screen and the field open.
  await f.type([DOWN, DOWN, "d", "b"]);
  await settle();
  const next = await again(f);
  assert.match(next.screen(), /Answer: db▏/, next.screen());
});

test("the row and a note come back after a reload, and Enter files that row's option", async () => {
  const f = instance();
  void ask(f);
  await f.type(["2", "\t", "n", "b", "\t"]);
  await settle();
  const next = await again(f);
  assert.match(next.screen(), /Note: nb/, next.screen());
  assert.match(next.screen(), /→ 2\. Disk/, next.screen());
  next.send("\r");
  await settle();
  assert.ok(
    records(next.s).some((/** @type {string} */ r) => /\n> Disk\b/.test(r)),
    records(next.s).join("\n"),
  );
});

test("a panel on screen when Pi stops comes back set aside on its row", async () => {
  const f = instance();
  void ask(f);
  await f.type(["2"]);
  await settle();
  const next = await again(f);
  assert.match(next.screen(), /→ 2\. Disk/, next.screen());
});

test("a kept place that does not fit the form is not used", () => {
  const single = form();
  const good = startState(single);
  assert.deepEqual(keptState(single, good), good);
  assert.equal(keptState(single, { ...good, page: 3 }), undefined);
  assert.equal(keptState(single, { ...good, items: [{ ...good.items[0], index: 9 }] }), undefined);
  assert.equal(keptState(single, { ...good, items: [{ ...good.items[0], picked: ["Tape"] }] }), undefined);
  assert.equal(keptState(single, { ...good, items: [{ ...good.items[0], mode: "edit" }] }), undefined);
  assert.equal(keptState(single, null), undefined);
});
