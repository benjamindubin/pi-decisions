// A request that carries an answer-shaped field anywhere, in an option or deeper, is refused, so a model cannot slip
// its own answer into a question.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkForm } from "../../lib/question.mjs";

const base = { question: "Which?", options: [{ label: "A" }, { label: "B" }], recommended: "A" };

test("an answer field inside an option is refused", () => {
  const r = checkForm({ ...base, options: [{ label: "A", answer: "A" }, { label: "B" }] });
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.reason, /cannot carry an answer/);
});

test("an answer field nested deeper, in a list or an object, is refused", () => {
  const nested = checkForm({ questions: [{ ...base, extra: [{ meta: { selected: "B" } }] }] });
  assert.equal(nested.ok, false);
  assert.match(nested.ok ? "" : nested.reason, /cannot carry an answer \(field "selected"\)/);
  const top = checkForm({ ...base, context: "x", details: { response: "A" } });
  assert.equal(top.ok, false);
  assert.match(top.ok ? "" : top.reason, /cannot carry an answer \(field "response"\)/);
});

test("a request with no answer field anywhere is accepted", () => {
  assert.equal(checkForm({ ...base, options: [{ label: "A", description: "the first" }, { label: "B" }] }).ok, true);
});
