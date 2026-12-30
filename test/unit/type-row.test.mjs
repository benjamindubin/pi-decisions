// "Type your own answer" is a text field in place: selecting the row puts the cursor in it, and what the person types
// goes there with no Enter first. ↑ and ↓ leave the row; Enter submits what was typed; Esc sets the panel aside with
// the words and field kept. L, the digits and Space are letters there. Tab adds a note.
import assert from "node:assert/strict";
import { test } from "node:test";
import { clickRow, PLAIN, press, questionCard, startState } from "../../lib/card.mjs";
import { keyHints } from "../../lib/commands.mjs";
import { form, REGION, STORAGE } from "../helpers/fixtures.mjs";

/** @returns {any} */
function keys(/** @type {any} */ f, /** @type {string[]} */ list, s = startState(f)) {
  for (const key of list) {
    const next = press(f, s, key);
    s = next.state;
    if (next.result) return next.result;
  }
  return s;
}
const single = form();
// The rows of the storage question: 1 Memory, 2 Disk, 3 Type your own answer, then the rows after it.
const TYPE = String(STORAGE.options.length + 1);

test("moving onto the row puts the cursor in it, and typing then Enter files the sentence with no extra Enter", () => {
  const onRow = keys(single, ["down", "down"]);
  assert.equal(onRow.items[0].mode, "type", "typing at once");
  assert.match(questionCard(PLAIN, single, onRow, 80).join("\n"), /Answer: ▏/);
  const r = keys(single, ["down", "down", ..."Use the disk".split("").map((c) => (c === " " ? "space" : c)), "enter"]);
  assert.deepEqual(r.answers[0], {
    questionId: single.questions[0].id,
    kind: "typed",
    answer: "Use the disk",
    note: "",
  });
});

test("the row's number and a click on it put the cursor in it too", () => {
  assert.equal(keys(single, [TYPE]).items[0].mode, "type");
  const lines = questionCard(PLAIN, single, startState(single), 80);
  const line = lines.findIndex((l) => l.includes("Type your own answer"));
  assert.equal(clickRow(single, startState(single), lines.rowAt, line).items[0].mode, "type");
});

test("L, the digits and Space are letters on the row", () => {
  const r = keys(single, ["down", "down", "l", "1", "space", "2", "enter"]);
  assert.equal(r.answers[0].answer, "l1 2");
});

test("up and down leave the row, and what was typed stays when the selection comes back", () => {
  const away = keys(single, ["down", "down", "h", "i", "up"]);
  assert.equal(away.items[0].mode, "pick");
  assert.equal(away.items[0].index, 1, "on Disk");
  assert.equal(away.items[0].typed, "hi");
  const back = keys(single, ["down"], away);
  assert.equal(back.items[0].mode, "type");
  assert.match(questionCard(PLAIN, single, back, 80).join("\n"), /Answer: hi▏/);
});

test("Esc sets the panel aside with the typing kept and its field open, typed or empty", () => {
  const typed = press(single, keys(single, ["down", "down", "h", "i"]), "escape");
  assert.deepEqual(typed.result, { kind: "aside", answers: [] });
  assert.equal(typed.state.items[0].typed, "hi", "the words stay");
  assert.equal(typed.state.items[0].mode, "type", "the field stays open");
  assert.deepEqual(keys(single, ["down", "down", "escape"]), { kind: "aside", answers: [] });
});

test("Enter on the empty row files nothing; Tab adds a note", () => {
  assert.equal(keys(single, ["down", "down", "enter"]).items[0].mode, "type");
  // Enter ends the note and puts the cursor back in the answer; a second Enter files it.
  const r = keys(single, ["down", "down", "x", "tab", "n", "enter", "enter"]);
  assert.deepEqual(r.answers[0], { questionId: single.questions[0].id, kind: "typed", answer: "x", note: "n" });
});

test("on a form of several questions, the review page shows what was typed, even without Enter", () => {
  const two = form({ questions: [STORAGE, REGION] });
  const review = keys(two, ["down", "down", "u", "s", "e", "right", "right"]);
  assert.match(questionCard(PLAIN, two, review, 80).join("\n"), /1\. Which storage should the cache use\? {2,}use/);
});

test("the key row on the row says the keys are letters there", () => {
  const onRow = keys(single, ["down", "down"]);
  const panel = questionCard(PLAIN, single, onRow, 100).join("\n");
  assert.ok(panel.includes(keyHints("answer")), panel);
  assert.match(keyHints("answer"), /^1-9, Space are text · /);
});
