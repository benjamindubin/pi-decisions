// Typed answers and notes take no control characters, C1 (U+0080 to U+009F) included.
import assert from "node:assert/strict";
import { test } from "node:test";
import { press, startState } from "../../lib/card.mjs";
import { form } from "../helpers/fixtures.mjs";

const single = form();
const C1 = ["\u0080", "\u0085", "\u009b", "\u009f"];

/** @param {string[]} list */
function typed(list) {
  let s = startState(single);
  for (const key of list) s = press(single, s, key).state;
  return s.items[0];
}

test("a C1 control character never enters a typed answer or a note", () => {
  assert.equal(typed(["3", "a", ...C1, "\u00a0", "é"]).typed, "a\u00a0é");
  assert.equal(typed(["tab", "a", ...C1, "\u00a0", "é"]).note, "a\u00a0é");
});
