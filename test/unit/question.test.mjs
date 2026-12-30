// A form is checked before it is shown: one to four questions, two to four options each, a recommendation, the size
// limits, and never an answer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ANSWER_FIELDS, checkForm, fitsCustom, fitsNote, normalize, questionKey } from "../../lib/question.mjs";
import { CHECKS, REGION, STORAGE } from "../helpers/fixtures.mjs";

const reason = (/** @type {any} */ input) => {
  const r = checkForm(input);
  return r.ok ? null : r.reason;
};
const one = (/** @type {any} */ overrides) => ({ questions: [{ ...STORAGE, ...overrides }] });

test("a one-question form, given as a list or at the top level, passes", () => {
  for (const input of [{ questions: [STORAGE] }, { ...STORAGE }]) {
    const r = checkForm(input);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal("blocking" in r.form, false, "no form waits, so none says whether it does");
    assert.equal(r.form.questions.length, 1);
    assert.match(r.form.id, /^f-[0-9a-f]{16}$/, "a form's id comes from the call that asked it, not its words");
    assert.deepEqual(r.form.questions[0].recommended, ["Memory"]);
  }
});

test("a form takes one to four questions, never zero or five, and never the same question twice", () => {
  assert.equal(reason({ questions: [STORAGE, REGION, CHECKS] }), null);
  assert.match(reason({ questions: [] }) ?? "", /1 to 4 questions/);
  const five = [1, 2, 3, 4, 5].map((n) => ({ ...REGION, question: `Region ${n}?` }));
  assert.match(reason({ questions: five }) ?? "", /1 to 4 questions/);
  assert.match(
    reason({ questions: [STORAGE, { ...STORAGE, header: "Again" }] }) ?? "",
    /question 2: the same question/,
  );
  const r = checkForm({ questions: [STORAGE, REGION] });
  assert.ok(r.ok && r.form.id.startsWith("f-"));
});

test("an answer-shaped field at the form or the question level is refused", () => {
  for (const field of ANSWER_FIELDS) {
    assert.match(reason({ ...one({}), [field]: "Memory" }) ?? "", /cannot carry an answer/, field);
    assert.match(reason(one({ [field]: "Memory" })) ?? "", /cannot carry an answer/, field);
  }
});

test("a recommendation is required and must be an option; only a multi-select question may recommend several", () => {
  assert.match(reason(one({ recommended: undefined })) ?? "", /recommended/);
  assert.match(reason(one({ recommended: "Maybe" })) ?? "", /must be one of the options/);
  assert.match(reason(one({ recommended: ["Memory", "Disk"] })) ?? "", /recommend one option/);
  assert.equal(reason({ questions: [CHECKS] }), null);
});

test("options: two to four, labelled, unique, labels at most 200 and descriptions at most 500 characters", () => {
  assert.match(reason(one({ options: [{ label: "Memory" }] })) ?? "", /2 to 4/);
  const five = ["a", "b", "c", "d", "e"].map((label) => ({ label }));
  assert.match(reason(one({ options: five, recommended: "a" })) ?? "", /2 to 4/);
  assert.match(reason(one({ options: [{ label: "" }, { label: "Disk" }] })) ?? "", /label/);
  assert.match(reason(one({ options: [{ label: "Memory" }, { label: "Memory" }] })) ?? "", /twice/);
  const long = "é".repeat(201);
  assert.match(
    reason(one({ options: [{ label: long }, { label: "Disk" }], recommended: "Disk" })) ?? "",
    /longer than 200/,
  );
  assert.equal(
    reason(one({ options: [{ label: "é".repeat(200) }, { label: "Disk" }], recommended: "Disk" })),
    null,
    "code points, not bytes",
  );
  assert.match(
    reason(one({ options: [{ label: "Memory", description: "x".repeat(501) }, { label: "Disk" }] })) ?? "",
    /longer than 500/,
  );
});

test("a preview is at most 8 KiB, a custom answer 4 KiB and a note 2 KiB", () => {
  const big = "x".repeat(8 * 1024 + 1);
  assert.match(
    reason(one({ options: [{ label: "Memory", preview: big }, { label: "Disk" }] })) ?? "",
    /larger than 8 KiB/,
  );
  assert.equal(reason(one({ options: [{ label: "Memory", preview: "x".repeat(8 * 1024) }, { label: "Disk" }] })), null);
  assert.equal(fitsCustom("x".repeat(4096)), true);
  assert.equal(fitsCustom("x".repeat(4097)), false);
  assert.equal(fitsNote("é".repeat(1024)), true, "1,024 two-byte characters are 2 KiB");
  assert.equal(fitsNote("é".repeat(1025)), false);
});

test("a header over 12 characters is cut to fit its tab, and the form is shown", () => {
  const header = (/** @type {string} */ text) => {
    const checked = checkForm(one({ header: text }));
    return checked.ok ? checked.form.questions[0].header : checked.reason;
  };
  assert.equal(header("Loan periods"), "Loan periods");
  assert.equal(header("Loan periods, late fees"), "Loan period…");
  assert.equal(header("Return day of the week"), "Return day…", "no space before the ellipsis");
  assert.equal(header("📚".repeat(13)), `${"📚".repeat(11)}…`, "a character is never split");
});

test("the same question in other words of case, spacing or closing punctuation has the same id", () => {
  assert.equal(normalize("  Ship   IT?? "), "ship it");
  assert.equal(questionKey("p", "Ship it?"), questionKey("p", "ship  it"));
  assert.notEqual(questionKey("p", "Ship it?"), questionKey("q", "Ship it?"), "another project is another question");
});
