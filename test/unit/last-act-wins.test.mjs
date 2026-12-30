// On a question with one answer, the last thing the person did is the answer: words typed after a pick, or an option
// picked after typing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { keptState, press, startState } from "../../lib/card.mjs";
import { CHECKS, form, REGION, STORAGE } from "../helpers/fixtures.mjs";

const three = form({ questions: [STORAGE, REGION, CHECKS] });

/**
 * @param {string[]} list
 * @returns {any} the result, or the state when the form is not finished
 */
function keys(list, state = startState(three)) {
  let s = state;
  for (const key of list) {
    const next = press(three, s, key);
    s = next.state;
    if (next.result) return next.result;
  }
  return s;
}

/** Picks "Disk" on the first question, comes back, and types "tape" on its "Type your own answer" row. */
const PICKED_THEN_TYPED = ["2", "enter", "left", "3", "t", "a", "p", "e"];
/** From the first question's page to the review page, then submit. */
const SUBMIT = ["right", "right", "right", "enter"];

test("words typed after a pick are the answer, however the person moves on", () => {
  const ways = {
    "right arrow": SUBMIT,
    "Tab and a note": ["tab", "n", "tab", ...SUBMIT],
    "leaving the row and back": ["up", "down", ...SUBMIT],
    "down to the prompt": ["down", "down", "down", ...SUBMIT],
    "left from the next page": ["right", "left", ...SUBMIT],
  };
  for (const [way, rest] of Object.entries(ways)) {
    const answer = keys([...PICKED_THEN_TYPED, ...rest]).answers[0];
    assert.deepEqual([answer.kind, answer.answer], ["typed", "tape"], way);
  }
});

test("words typed after a pick survive Escape and a restored panel", () => {
  const left = keys(PICKED_THEN_TYPED);
  assert.equal(press(three, left, "escape").result?.kind, "aside");
  const restored = keptState(three, JSON.parse(JSON.stringify(left)));
  assert.ok(restored);
  assert.equal(keys(SUBMIT, restored).answers[0].answer, "tape");
});

test("an option picked after typing is the answer", () => {
  const answer = keys([...PICKED_THEN_TYPED, "up", "up", "enter", "right", "right", "enter"]).answers[0];
  assert.deepEqual([answer.kind, answer.answer], ["option", "Memory"]);
});

test("erasing the typed words brings back the option picked before them", () => {
  const erase = ["backspace", "backspace", "backspace", "backspace"];
  const answer = keys([...PICKED_THEN_TYPED, ...erase, ...SUBMIT]).answers[0];
  assert.deepEqual([answer.kind, answer.answer], ["option", "Disk"]);
});

test("erasing typed words with no pick leaves the question unanswered, and moving on comes back to it", () => {
  // "a" typed and ended with Enter on the second question, then erased; Enter on the first goes back to the second.
  const state = keys(["right", "3", "a", "enter", "left", "backspace", "left", "enter"]);
  assert.equal(state.page, 1);
});
