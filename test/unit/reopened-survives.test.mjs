// A question brought back with /question after its panel ended stays open until the person answers it or ends that
// panel again, across a reload, a restart of Pi and a resumed session. What comes back is decided by what the person
// last did with the question: a panel brought back and then set aside, or still on screen when Pi stopped, comes back
// set aside with its place and draft; one answered, or ended again with "Chat about this instead", does not.
import assert from "node:assert/strict";
import { test } from "node:test";
import { REGION, STORAGE } from "../helpers/fixtures.mjs";
import { chatOn, instance, records, session, settle } from "../helpers/pi-session.mjs";

const DOWN = "\x1b[B";
const ESC = "\x1b";
const OPTION_D = "\x1b[100;3u";
const RIGHT = "\x1b[C";
const ZONE = {
  question: "Which zone should serve it?",
  header: "Zone",
  options: [{ label: "A" }, { label: "B" }],
  recommended: "A",
};
let calls = 0;

/** Asks the storage question, ends its panel with "Chat about this instead", then brings it back with /question. */
async function reopened(s = session()) {
  const f = instance(s);
  void f.tools.get("decision_ask").execute(`reopen-${++calls}`, { questions: [STORAGE] }, undefined, undefined, f.ctx);
  await f.type(chatOn(STORAGE));
  await settle();
  await f.run("question");
  assert.match(f.screen(), /1\. Memory/, "the panel is back");
  // A draft in "Type your own answer".
  await f.type([DOWN, DOWN, "d", "b"]);
  await settle();
  assert.match(f.screen(), /Answer: db▏/);
  return f;
}

const setAside = (/** @type {any} */ f) => /DECISION: Which storage.*to answer/.test(f.screen());
const lateAnswers = (/** @type {any} */ f) =>
  f.messages.filter((/** @type {any} */ m) => /after its panel had closed/.test(m.message.content));

for (const reason of ["reload", "startup", "resume"]) {
  const what = { reload: "a reload", startup: "a restart of Pi", resume: "a resumed session" }[reason];
  test(`a question brought back with /question, given a draft and set aside with Esc, survives ${what}`, async () => {
    const f = await reopened();
    await f.type([ESC]);
    await settle();
    assert.ok(setAside(f), f.screen());
    f.stop();
    const next = instance(f.s, { reason });
    await settle();
    assert.ok(setAside(next), `its line is back:\n${next.screen()}`);
    next.send(OPTION_D);
    await settle();
    assert.match(next.screen(), /Answer: db▏/, "with its draft and open field");
    next.send("\r");
    await settle();
    assert.ok(
      records(next.s).some((/** @type {string} */ r) => /\n> db\n/.test(r)),
      records(next.s).join("\n"),
    );
    assert.equal(lateAnswers(next).length, 1, "the agent hears the answer once");
    next.stop();
  });

  test(`a question brought back with /question and still on screen when Pi stops survives ${what}`, async () => {
    const f = await reopened();
    f.stop();
    const next = instance(f.s, { reason });
    await settle();
    assert.ok(setAside(next), next.screen());
    next.send(OPTION_D);
    await settle();
    assert.match(next.screen(), /Answer: db▏/);
    next.stop();
  });
}

test("a question answered after it was brought back does not come back after a reload", async () => {
  const f = await reopened();
  await f.type(["\r"]);
  await settle();
  assert.equal(records(f.s).length, 1);
  f.stop();
  const next = instance(f.s, { reason: "reload" });
  await settle();
  assert.equal(next.screen(), "", next.screen());
  assert.deepEqual(next.messages, [], "nothing is sent again");
  next.stop();
});

test('a question brought back, set aside, brought back again and ended with "Chat about this instead" does not come back', async () => {
  const f = await reopened();
  await f.type([ESC]);
  await settle();
  f.send(OPTION_D);
  await settle();
  assert.match(f.screen(), /Answer: db▏/, "back in its open text field");
  // ↓ leaves the text field for Explain, then ↓ again reaches "Chat about this instead"; Enter chooses it.
  await f.type([DOWN, DOWN]);
  assert.match(f.screen(), /→ 5\. Chat about this instead/, f.screen());
  await f.type(["\r"]);
  await settle();
  assert.doesNotMatch(f.screen(), /DECISION/, "the panel ended, and nothing is set aside");
  assert.deepEqual(records(f.s), [], "nothing was filed");
  assert.equal(lateAnswers(f).length, 0, "the agent was sent no answer");
  f.stop();
  const next = instance(f.s, { reason: "reload" });
  await settle();
  assert.equal(next.screen(), "", next.screen());
  next.stop();
});

test("a form of three questions, one answered, the rest brought back with /question and set aside with a draft, survives a reload", async () => {
  const f = instance();
  void f.tools
    .get("decision_ask")
    .execute(`reopen-${++calls}`, { questions: [STORAGE, REGION, ZONE] }, undefined, undefined, f.ctx);
  // Memory for the storage question, then on to the review page, and submit: the other two stay unanswered.
  await f.type(["\r"]);
  await f.type([RIGHT, RIGHT]);
  await settle();
  await f.type(["\r"]);
  await settle();
  assert.equal(records(f.s).length, 1);
  await f.run("question");
  assert.doesNotMatch(f.screen(), /Storage/, "only the unanswered questions are back");
  // The zone question, the second of those brought back: its typed-answer row, and a draft.
  await f.type([RIGHT, DOWN, DOWN, "n", "w"]);
  await settle();
  assert.match(f.screen(), /Which zone[\s\S]*Answer: nw▏/, f.screen());
  await f.type([ESC]);
  await settle();
  f.stop();
  const next = instance(f.s, { reason: "reload" });
  await settle();
  assert.ok(/DECISION: 2 decisions/.test(next.screen()), next.screen());
  next.send(OPTION_D);
  await settle();
  assert.match(next.screen(), /Region/, next.screen());
  assert.doesNotMatch(next.screen(), /Storage/, "exactly the unanswered questions");
  assert.match(next.screen(), /Which zone[\s\S]*Answer: nw▏/, "on the zone question, with its draft");
  next.stop();
});

// A question that has an answer on record is never asked again, whatever else the session's records say. Each route
// below answers a reopened question without the record that its reopened panel ended.

test("a reopened question answered with /answer in a session with no terminal does not come back in the next one", async () => {
  const f = await reopened();
  await f.type([ESC]);
  await settle();
  f.stop();
  // Print mode: no panel is shown, and /answer files the answer through Desk.answerLate.
  const print = instance(f.s, { mode: "print" });
  await settle();
  await print.run("answer", "Disk from print mode");
  await settle();
  assert.equal(records(f.s).length, 1);
  print.stop();
  const next = instance(f.s, { reason: "resume" });
  await settle();
  assert.equal(next.screen(), "", `an answered question is not asked again:\n${next.screen()}`);
  next.stop();
});

test("a reopened question answered, with Pi stopped before its panel's end was recorded, does not come back", async () => {
  const f = await reopened();
  await f.type([ESC]);
  await settle();
  await f.run("answer", "Disk");
  await settle();
  assert.equal(records(f.s).length, 1);
  f.stop();
  // The stop landed between the answer's record and the record that the reopened panel ended.
  const ended = f.s.entries.findLastIndex(
    (/** @type {any} */ e) => e.customType === "pi-decisions-reopen" && e.data?.ended,
  );
  assert.ok(ended >= 0);
  f.s.entries.splice(ended, 1);
  const next = instance(f.s, { reason: "reload" });
  await settle();
  assert.equal(next.screen(), "", `an answered question is not asked again:\n${next.screen()}`);
  next.stop();
});
