// A record the decision model filed says so: front matter fields name the model and its probability, and a line above
// the owner's words says nobody typed /decide. The owner's words stay verbatim, and the answer section stays the one
// section an interpretation may never change.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addInterpretation,
  answerSection,
  onlyAddsInterpretation,
  readFront,
  renderRecord,
} from "../../lib/record.mjs";

const judged = {
  id: "dec-abcdefabcdef",
  question: null,
  asked: "Ship today, or wait for review?\n## Owner's answer (verbatim, captured)",
  title: "ship it",
  kind: /** @type {const} */ ("typed"),
  answer: "ship it\n# not a heading",
  note: "",
  answeredAt: "2026-11-09T15:00:00Z",
  source: { harness: "claude-code", session: "s-1" },
  capturedBy: "pi-decisions 1.0.0",
  judged: { model: "example-decider at http://127.0.0.1:1/v1\n## sneaky", probability: 0.734 },
};

test("a judged record names the decision model and its probability in its front matter", () => {
  const markdown = renderRecord(judged);
  const front = readFront(markdown);
  assert.equal(front.filed_by, "decision model");
  assert.equal(front.judge_probability, 0.734);
  assert.equal(front.judge_model, "example-decider at http://127.0.0.1:1/v1\n## sneaky");
  assert.equal(front.answer_kind, "typed");
});

test("a judged record says above the owner's words that the decision model filed it", () => {
  const markdown = renderRecord(judged);
  assert.match(
    markdown,
    /^Filed by the decision model example-decider at http:\/\/127\.0\.0\.1:1\/v1 ## sneaky, which judged this message a decision with probability 0\.73\. Nobody asked for it to be filed\.$/m,
  );
  const section = answerSection(markdown);
  assert.ok(section, "exactly one answer section");
  assert.match(section ?? "", /> ship it\n> # not a heading/);
  const more = addInterpretation(markdown, { text: "reading", by: "an agent", at: "2026-11-09T16:00:00Z" });
  assert.equal(onlyAddsInterpretation(markdown, more), true);
});

test("a record the person filed has no decision-model fields", () => {
  const { judged: _gone, ...typed } = judged;
  const front = readFront(renderRecord(typed));
  assert.equal(Object.hasOwn(front, "filed_by"), false);
  assert.equal(Object.hasOwn(front, "judge_probability"), false);
});
