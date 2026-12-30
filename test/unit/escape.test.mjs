// Escape is the one key that backs out of the panel. While the panel has the keys, Escape closes it with no answer and
// the question waits set aside, and both the press and its release are the panel's, so Pi's own Escape, which stops the
// agent's turn, never fires from it. While the prompt has the keys, Escape is Pi's. escape-states.test.mjs runs Escape
// in every state of the panel.
import assert from "node:assert/strict";
import { test } from "node:test";
import { STORAGE } from "../helpers/fixtures.mjs";
import { instance, session, settle } from "../helpers/pi-session.mjs";

// One press of Escape under the Kitty keyboard protocol with event types: the press, then the release.
const ESC_PRESS = "\x1b[27u";
const ESC_RELEASE = "\x1b[27;1:3u";
const DOWN = "\x1b[B";

const ask = (/** @type {any} */ f) =>
  f.tools.get("decision_ask").execute("escape-1", { questions: [STORAGE] }, undefined, undefined, f.ctx);

test("while a turn runs, Escape on the panel closes it, and its press and release never reach Pi", async () => {
  const f = instance(session(), { idle: false });
  await ask(f);
  await f.type([]);
  assert.match(f.screen(), /Which storage/);
  const said = await f.type([ESC_PRESS, ESC_RELEASE]);
  assert.deepEqual(said, [{ consume: true }, { consume: true }], "Pi's Escape, which stops the turn, gets neither");
  await settle();
  assert.doesNotMatch(f.screen(), /╭─DECISION/, "the panel is closed");
  assert.match(f.screen(), /DECISION: Which storage.*to answer/, "and the question waits on its line");
  assert.equal(f.state.now, "streaming", "the turn goes on");
  // The question stays answerable.
  await f.run("question");
  assert.match(f.screen(), /Which storage/);
});

test("after the panel closes, later input reaches Pi as usual", async () => {
  const f = instance(session(), { idle: false });
  await ask(f);
  await f.type([ESC_PRESS, ESC_RELEASE]);
  const [next] = await f.type([ESC_PRESS]);
  assert.equal(next, undefined, "the next Escape is Pi's");
});

test("a terminal that reports no releases: the Escape after the panel closed is Pi's", async () => {
  const f = instance(session(), { idle: false });
  await ask(f);
  await f.type([ESC_PRESS]);
  const said = await f.type(["a", ESC_PRESS]);
  assert.deepEqual(said, [undefined, undefined]);
});

test("on the typed-answer row with words typed, Escape closes the panel and keeps the words", async () => {
  const f = instance(session(), { idle: false });
  await ask(f);
  await f.type([DOWN, DOWN, "\x1b[200~use disk\x1b[201~"]);
  const said = await f.type([ESC_PRESS, ESC_RELEASE]);
  assert.deepEqual(said, [{ consume: true }, { consume: true }]);
  await settle();
  assert.doesNotMatch(f.screen(), /╭─DECISION/, "closed at the first Escape");
  f.send("\x1b[100;3u");
  await settle();
  assert.match(f.screen(), /Answer: use disk▏/, "the words come back with it");
});

test("while the prompt has the keys, Escape is Pi's and the panel stays drawn", async () => {
  const f = instance(session(), { idle: false });
  await ask(f);
  await f.type([DOWN, DOWN, DOWN, DOWN, DOWN]);
  const said = await f.type([ESC_PRESS, ESC_RELEASE]);
  assert.deepEqual(said, [undefined, undefined]);
  assert.match(f.screen(), /› 5\. Chat about this instead/);
});
