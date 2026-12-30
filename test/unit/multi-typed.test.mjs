// On a question that allows several choices, the person can answer with only their own words: no listed option is
// added for them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { press, startState } from "../../lib/card.mjs";
import { CHECKS, form, REGION } from "../helpers/fixtures.mjs";

/** @returns {any} */
function keys(/** @type {any} */ f, /** @type {string[]} */ list) {
  let s = startState(f);
  for (const key of list) {
    const next = press(f, s, key);
    s = next.state;
    if (next.result) return next.result;
  }
  return s;
}

const single = form({ questions: [CHECKS] });
const TYPE = ["down", "down", "down", "enter"]; // from the recommended first option to "Type your own answer"

test("a typed answer alone submits with Enter, with no option added", () => {
  const r = keys(single, [...TYPE, "C", "I", "enter"]);
  assert.equal(r.kind, "submitted");
  assert.deepEqual(r.answers[0].answer, ["CI"]);
  assert.equal(r.answers[0].kind, "typed");
});

test("after typing, leaving the row with ↑ and pressing Enter on an option submits the typed answer alone", () => {
  const r = keys(single, [...TYPE, "C", "I", "up", "enter"]);
  assert.equal(r.kind, "submitted");
  assert.deepEqual(r.answers[0].answer, ["CI"]);
});

test("options marked with Space are kept beside the typed answer", () => {
  const r = keys(single, ["space", ...TYPE, "C", "I", "enter"]);
  assert.deepEqual(r.answers[0].answer, ["Unit", "CI"]);
});

test("with nothing marked or typed, Enter on an option still picks it", () => {
  assert.deepEqual(keys(single, ["enter"]).answers[0].answer, ["Unit"]);
});

test("in a form of several questions, a typed-only answer moves on to the next question", () => {
  const two = form({ questions: [CHECKS, REGION] });
  const state = keys(two, [...TYPE, "C", "I", "enter"]);
  assert.equal(state.page, 1);
  assert.deepEqual(state.items[0].picked, []);
  assert.equal(state.items[0].typed, "CI");
});
