// Other packages ask over a synchronous event bus: presence, acceptance or refusal before emit returns, then the
// answer and the filing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EVENTS, listen, sendAnswer, sendFiled } from "../../lib/contract.mjs";
import { checkForm } from "../../lib/question.mjs";
import { bus } from "../helpers/fixtures.mjs";

const request = (overrides = {}) => ({
  schema: "decision-request.v1",
  requestId: "r-1",
  from: "example-package",
  question: "Fix the minor finding now?",
  options: [{ label: "Fix now" }, { label: "Leave as is" }],
  recommended: "Fix now",
  blocking: false,
  ...overrides,
});

function setup() {
  const b = bus();
  const seen = new Set();
  listen(b, "1.0.0", (req) => {
    // As the extension does: a request is matched by its request id, never by its words.
    const checked = checkForm({ ...req, callId: `bus:${req.requestId}` });
    if (!checked.ok) return { ok: false, reason: checked.reason };
    if (seen.has(checked.form.id)) return { ok: false, reason: "duplicate", questionId: checked.form.id };
    seen.add(checked.form.id);
    return { ok: true, questionId: checked.form.id };
  });
  return b;
}

const last = (/** @type {any} */ b, /** @type {string} */ channel) =>
  b.seen.filter((/** @type {any} */ e) => e.channel === channel).pop()?.data;

test("a presence check is answered before emit returns, naming the accepted request schema", () => {
  const b = setup();
  b.emit(EVENTS.capabilitiesRequest, { schema: "decision-capabilities-request.v1" });
  assert.deepEqual(last(b, EVENTS.capabilities), {
    schema: "decision-capabilities.v1",
    version: "1.0.0",
    accepts: ["decision-request.v1"],
    settleBySession: true,
  });
});

test("a good request is accepted at once with its question id", () => {
  const b = setup();
  b.emit(EVENTS.request, request());
  const accepted = last(b, EVENTS.accepted);
  assert.equal(accepted.requestId, "r-1");
  assert.match(accepted.questionId, /^f-/);
});

test("a request carrying an answer, an unknown schema, or a repeat of the same request is refused with the reason", () => {
  const b = setup();
  b.emit(EVENTS.request, request({ answer: "Fix now" }));
  assert.match(last(b, EVENTS.refused).reason, /cannot carry an answer/);
  b.emit(EVENTS.request, request({ schema: "decision-request.v9" }));
  assert.match(last(b, EVENTS.refused).reason, /unsupported schema/);
  b.emit(EVENTS.request, request());
  b.emit(EVENTS.request, request());
  const refused = last(b, EVENTS.refused);
  assert.equal(refused.reason, "duplicate");
  assert.equal(refused.questionId, last(b, EVENTS.accepted).questionId);
});

test("a request without a request id is ignored", () => {
  const b = setup();
  b.emit(EVENTS.request, request({ requestId: undefined }));
  assert.equal(b.seen.length, 1);
});

test("the answer carries the person's words only for an option or a typed answer", () => {
  const b = bus();
  sendAnswer(b, "r-1", "q-1", { kind: "option", answer: "Fix now", note: "" });
  sendAnswer(b, "r-2", "q-2", { kind: "chat", answer: "ignored", note: "" });
  const [a, c] = b.seen.map((e) => e.data);
  assert.deepEqual(a, {
    schema: "decision-answer.v1",
    requestId: "r-1",
    questionId: "q-1",
    kind: "option",
    answer: "Fix now",
    note: "",
  });
  assert.equal(c.answer, null);
  sendFiled(b, "r-1", "q-1", { ok: false, error: "disk full" });
  assert.deepEqual(last(b, EVENTS.filed), {
    schema: "decision-filed.v1",
    requestId: "r-1",
    questionId: "q-1",
    ok: false,
    error: "disk full",
  });
});

test("a request whose requestId is missing, empty or blank, or not a string, gets no reply of any kind", () => {
  const b = setup();
  for (const requestId of [undefined, "", "   ", 7, null]) b.emit(EVENTS.request, request({ requestId }));
  assert.deepEqual(
    b.seen.filter((/** @type {any} */ e) => e.channel === EVENTS.accepted || e.channel === EVENTS.refused),
    [],
  );
});

test("each field rule the event reference states refuses the request, with the reason naming the rule", () => {
  /** @type {[Record<string, unknown>, RegExp][]} */
  const cases = [
    [{ question: "  " }, /the question is empty/],
    [{ question: 7 }, /the question is empty/],
    [{ options: [{ label: "Only one" }] }, /give 2 to 4 options/],
    [{ options: [{ label: "  " }, { label: "B" }] }, /every option needs a label/],
    [{ options: [{ label: "x".repeat(201) }, { label: "B" }] }, /label is longer than 200 characters/],
    [{ options: [{ label: "A" }, { label: "A" }] }, /appears twice/],
    [{ options: [{ label: "A", description: "d".repeat(501) }, { label: "B" }] }, /longer than 500 characters/],
    [{ recommended: undefined }, /name the recommended option/],
    [{ recommended: "Neither" }, /must be one of the options/],
    [{ nested: { deeper: { answer: "Fix now" } } }, /cannot carry an answer/],
  ];
  for (const [n, [overrides, reason]] of cases.entries()) {
    const b = setup();
    b.emit(EVENTS.request, request({ requestId: `r-${n}`, ...overrides }));
    assert.match(last(b, EVENTS.refused)?.reason ?? "", reason, JSON.stringify(overrides));
  }
});

test("from, context and project that are not strings are left out, and the question is still asked", () => {
  const checked = checkForm({ ...request({ from: 7, context: { a: 1 }, project: 3 }), callId: "bus:r-1" });
  assert.ok(checked.ok);
  if (!checked.ok) return;
  assert.equal(checked.form.from, "model", "the agent is told the question is its own");
  assert.equal(checked.form.context, "");
  assert.equal(checked.form.project, null);
});

test("requestId and schema are compared exactly as sent: spaces make a different request, and a different schema", () => {
  const b = setup();
  for (const requestId of ["r-1", "r-1 ", " r-1"]) b.emit(EVENTS.request, request({ requestId }));
  const accepted = b.seen.filter((/** @type {any} */ e) => e.channel === EVENTS.accepted).map((e) => e.data);
  assert.deepEqual(
    accepted.map((a) => a.requestId),
    ["r-1", "r-1 ", " r-1"],
    "three requests, three questions",
  );
  assert.equal(new Set(accepted.map((a) => a.questionId)).size, 3);
  b.emit(EVENTS.request, request({ requestId: "r-2", schema: " decision-request.v1" }));
  assert.match(last(b, EVENTS.refused).reason, /unsupported schema/);
});

test("a description that is not a string is left out, and a from that is blank or the word model names no package", () => {
  const withNumber = checkForm({
    ...request({ options: [{ label: "Fix now", description: 7 }, { label: "Leave as is" }] }),
    callId: "bus:r-1",
  });
  assert.ok(withNumber.ok);
  if (withNumber.ok) assert.equal(withNumber.form.questions[0].options[0].description, "");
  for (const from of ["", "   ", "model"]) {
    const checked = checkForm({ ...request({ from }), callId: "bus:r-1" });
    assert.ok(checked.ok && checked.form.from === "model", JSON.stringify(from));
  }
});
