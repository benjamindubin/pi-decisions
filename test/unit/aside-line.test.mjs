// A question set aside keeps its line above the prompt while another question's panel is open: the line sits above
// that panel and counts every question set aside, so no question waits unnamed. There Option+D, a click on the line and
// /question act on the open panel, so the line names none of them: it says its question comes after this panel.
import assert from "node:assert/strict";
import { test } from "node:test";
import { REGION, STORAGE } from "../helpers/fixtures.mjs";
import { instance, SET_ASIDE, settle } from "../helpers/pi-session.mjs";

let calls = 0;
const ask = (/** @type {any} */ f, /** @type {any} */ question) =>
  f.tools.get("decision_ask").execute(`line-${++calls}`, { questions: [question] }, undefined, undefined, f.ctx);
const ZONE = {
  question: "Which zone should serve it?",
  header: "Zone",
  options: [{ label: "A" }, { label: "B" }],
  recommended: "A",
};

/** The storage question set aside. */
async function storageAside() {
  const f = instance();
  void ask(f, STORAGE);
  await f.type(SET_ASIDE);
  await settle();
  assert.match(f.screen(), /DECISION: Which storage should the cache use\? · .*(Option|Alt)\+D to answer/);
  return f;
}

test("with a question set aside, another question's panel opens below its line", async () => {
  const f = await storageAside();
  void ask(f, REGION);
  await settle();
  const lines = f.screen().split("\n");
  const line = lines.findIndex((/** @type {string} */ l) => /DECISION: Which storage.*after this panel/.test(l));
  const panel = lines.findIndex((/** @type {string} */ l) => /Which region should serve it/.test(l));
  assert.ok(line >= 0, f.screen());
  assert.ok(panel > line, "the line is above the open panel");
  assert.match(f.screen(), /1\. East/);
});

test("the line counts every question set aside while a panel is open", async () => {
  const f = await storageAside();
  void ask(f, ZONE);
  await f.type(SET_ASIDE, 3);
  await settle();
  void ask(f, REGION);
  await settle();
  assert.match(f.screen(), /DECISION: Which zone should serve it\? · after this panel · 1 more/, f.screen());
  assert.match(f.screen(), /1\. East/);
});

test("a click on the open panel below the line still selects the row clicked", async () => {
  const f = await storageAside();
  void ask(f, REGION);
  await settle();
  const row = f
    .screen()
    .split("\n")
    .findIndex((/** @type {string} */ l) => l.includes("2. West"));
  f.clickPanel(row);
  await settle();
  assert.match(f.screen(), /→ 2\. West/, f.screen());
});

test("when the open panel is answered, the line stays and the panel goes", async () => {
  const f = await storageAside();
  void ask(f, REGION);
  await settle();
  f.send("\r");
  await settle();
  assert.match(f.screen(), /DECISION: Which storage.*to answer/);
  assert.doesNotMatch(f.screen(), /1\. East/);
});

test("above an open panel the line names no way back, and Option+D and a click on it give the open panel the keys", async () => {
  const f = await storageAside();
  void ask(f, REGION);
  await settle();
  const line = f.screen().split("\n")[0];
  assert.match(line, /DECISION: Which storage should the cache use\? · after this panel/, line);
  assert.doesNotMatch(line, /click|\/question|Option\+D|Alt\+D/, "no way back is offered there");
  // Down to the prompt, then Option+D: the keys come back to the open panel, and nothing is brought back.
  for (let i = 0; i < 8; i++) f.send("\x1b[B");
  await settle();
  assert.match(f.screen(), /↑ back to the panel/);
  f.send("\x1b[100;3u");
  await settle();
  assert.match(f.screen(), /→ 5\. Chat about this instead/, "Option+D gave the open panel the keys, on its last row");
  // Down to the prompt again, then a click on the line: the same.
  for (let i = 0; i < 8; i++) f.send("\x1b[B");
  await settle();
  f.clickPanel(0);
  await settle();
  assert.match(f.screen(), /→ 5\. Chat about this instead/, "the click gave the open panel the keys");
  assert.match(f.screen().split("\n")[0], /Which storage.*after this panel/, "the storage question still waits");
});
