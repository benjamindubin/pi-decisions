// An option labeled like a built-in row ("Type your own answer", "Chat about this instead") is still that option.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_ROW, press, startState, TYPE_ROW } from "../../lib/card.mjs";
import { checkForm } from "../../lib/question.mjs";

/** @param {any} input */
function form(input) {
  const checked = checkForm(input);
  if (!checked.ok) throw new Error(checked.reason);
  return checked.form;
}

test("an option labeled like a built-in row is picked as that option", () => {
  const f = form({
    question: "Which row?",
    options: [{ label: TYPE_ROW }, { label: CHAT_ROW }],
    recommended: TYPE_ROW,
  });
  const first = press(f, startState(f), "enter");
  assert.equal(first.result?.kind, "submitted", "Enter on the option submits it, not the typing field");
  assert.equal(first.result?.answers[0].answer, TYPE_ROW);
  const second = press(f, press(f, startState(f), "down").state, "enter");
  assert.equal(second.result?.kind, "submitted", "the chat-labeled option is not the chat action");
  assert.equal(second.result?.answers[0].answer, CHAT_ROW);
});
