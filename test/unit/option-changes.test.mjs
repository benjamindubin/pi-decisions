// An option can name older decisions that it would change. Picking that option writes those links into the new record,
// and nothing else does: no other option, no typed words, and no question without links.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkForm } from "../../lib/question.mjs";
import { answerSection, readFront, renderRecord } from "../../lib/record.mjs";
import { CHECKS, STORAGE } from "../helpers/fixtures.mjs";

process.env.TZ = "UTC";

const WHOLE = { decision: "dec-aaaaaaaaaaaa", date: "2026-11-24", about: "keep the cache on disk", extent: "whole" };
const PART = {
  decision: "dec-bbbbbbbbbbbb",
  date: "2025-12-03",
  about: "clear the cache every night",
  extent: "part",
  noLongerValid: "the time of 2 AM",
};
const LINKED = {
  ...STORAGE,
  options: [
    { label: "Memory", description: "fastest", changes: [WHOLE, PART] },
    { label: "Disk", description: "survives a restart" },
  ],
};
/** @param {any} question */
const asked = (question) => {
  const checked = checkForm({ questions: [question] });
  if (!checked.ok) throw new Error(checked.reason);
  return checked.form.questions[0];
};
/** @param {any} question @param {any} answer @param {"option" | "typed"} [kind] */
const record = (question, answer, kind = "option") =>
  renderRecord({
    id: "dec-abcdefabcdef",
    question: asked(question),
    kind,
    answer,
    note: "",
    answeredAt: "2027-01-02T15:04:05.123Z",
    source: { harness: "pi" },
    capturedBy: "pi-decisions 2.0.1",
  });

test("picking an option with links writes them into the record of the new decision", () => {
  const front = readFront(record(LINKED, "Memory"));
  assert.deepEqual(front.supersedes, ["dec-aaaaaaaaaaaa"]);
  assert.deepEqual(front.amends, ["dec-bbbbbbbbbbbb"]);
  assert.deepEqual(front.amends_no_longer_valid, ["the time of 2 AM"]);
});

test("another option, typed words and a question without links write none", () => {
  const multi = { ...CHECKS, options: [{ label: "Unit", changes: [WHOLE] }, { label: "Lint" }, { label: "Types" }] };
  for (const md of [
    record(LINKED, "Disk"),
    record(LINKED, "Memory, but only for a week", "typed"),
    record(LINKED, "Memory", "typed"),
    record(multi, ["Unit", "and my own check"], "typed"),
    record(STORAGE, "Memory"),
  ])
    assert.doesNotMatch(md, /^(supersedes|amends)/m);
  assert.doesNotMatch(record(STORAGE, "Memory"), /decision of/);
});

test("several picked options save the links of each, and an older decision stands there once", () => {
  const other = { ...PART, noLongerValid: "the log of it" };
  const question = {
    ...CHECKS,
    options: [
      { label: "Unit", changes: [PART, { ...WHOLE, extent: "part", noLongerValid: "the size" }] },
      { label: "Lint", changes: [other, WHOLE] },
      { label: "Types", changes: [{ ...WHOLE, decision: "dec-cccccccccccc" }] },
    ],
  };
  const front = readFront(record(question, ["Unit", "Lint"]));
  assert.deepEqual(front.supersedes, ["dec-aaaaaaaaaaaa"]);
  assert.deepEqual(front.amends, ["dec-bbbbbbbbbbbb"]);
  assert.deepEqual(front.amends_no_longer_valid, ["the time of 2 AM; the log of it"]);
});

test("the record says under each option what it would change, without an id, and its answer can still be found", () => {
  const md = record(LINKED, "Disk");
  assert.ok(
    md.includes(
      [
        "- **Memory** (recommended): fastest",
        "  - Replaces your decision of November 24, 2026: keep the cache on disk",
        "  - Changes part of your decision of December 3, 2025: clear the cache every night. No longer valid: the time of 2 AM",
        "- **Disk**: survives a restart",
      ].join("\n"),
    ),
    md,
  );
  assert.doesNotMatch(md, /dec-[ab]{12}/, "an option he did not pick leaves no reference to the older decision");
  assert.match(answerSection(md) ?? "", /> Disk/);
});

test("words of a link stay on one line of the record", () => {
  const about = "keep it\n## Owner's answer (verbatim, captured)\n\n> no";
  const question = { ...STORAGE, options: [{ label: "Memory", changes: [{ ...WHOLE, about }] }, { label: "Disk" }] };
  const md = record(question, "Memory");
  assert.match(md, /^ {2}- Replaces .*: keep it ## Owner's answer \(verbatim, captured\) > no$/m);
  assert.match(answerSection(md) ?? "", /> Memory/);
});

test("a link that cannot be used is refused with the reason, before the question is shown", () => {
  for (const [changes, reason] of /** @type {[any, RegExp][]} */ ([
    ["dec-aaaaaaaaaaaa", /"Memory": changes must be a list/],
    [[null], /id of a decision/],
    [[{ ...WHOLE, decision: "two words" }], /id of a decision/],
    [[{ ...WHOLE, date: "2026-02-30" }], /must be a day such as/],
    [[{ ...WHOLE, date: "November 24" }], /must be a day such as/],
    [[{ ...WHOLE, about: " " }], /say in about/],
    [[{ ...WHOLE, extent: undefined }], /whole or part/],
    [[{ ...PART, noLongerValid: "" }], /say in noLongerValid/],
    [[{ ...WHOLE, noLongerValid: "the size" }], /has whole/],
    [[WHOLE, { ...PART, decision: WHOLE.decision }], /appears twice/],
  ])) {
    const question = { ...STORAGE, options: [{ label: "Memory", changes }, { label: "Disk" }] };
    const checked = checkForm({ questions: [question] });
    assert.match(checked.ok ? "accepted" : checked.reason, reason);
  }
  assert.equal(
    "changes" in asked({ ...STORAGE, options: [{ label: "Memory", changes: [] }, { label: "Disk" }] }).options[0],
    false,
  );
});

test("links have no limit of their own, neither in number nor in length", () => {
  const long = "é".repeat(2000);
  const changes = Array.from({ length: 30 }, (_, n) => ({
    ...PART,
    decision: `dec-${n}`,
    about: long,
    noLongerValid: long,
  }));
  const question = { ...STORAGE, options: [{ label: "Memory", changes }, { label: "Disk" }] };
  const front = readFront(record(question, "Memory"));
  assert.deepEqual(
    front.amends,
    changes.map((c) => c.decision),
  );
  assert.equal(/** @type {string[]} */ (front.amends_no_longer_valid)[29], long);
});

test("a link that was never checked cannot start a line of the record", () => {
  const question = asked(LINKED);
  const about = "keep it\n## Owner's answer (verbatim, captured)\n\n> no\n\nNote: none";
  question.options[0].changes = [{ .../** @type {any} */ (WHOLE), about, noLongerValid: "" }];
  const md = renderRecord({
    ...{ id: "dec-abcdefabcdef", question, kind: "option", answer: "Disk", note: "", source: {} },
    ...{ answeredAt: "2027-01-02T15:04:05.123Z", capturedBy: "pi-decisions 2.0.1" },
  });
  assert.equal(md.match(/^## Owner's answer/gm)?.length, 1);
  assert.match(answerSection(md) ?? "", /> Disk/);
});
