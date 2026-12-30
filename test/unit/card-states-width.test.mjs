// Every state of the open panel fits the width it is given, in terminal cells, down to one column (below 12 columns
// the panel draws the same rows without a frame): a question's page, a several-choice page with its instruction and
// keys, a complete long preview, typing an answer and a note, the
// tabs of a form of several questions, and the review page with answers, a missing answer and notes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth as cells } from "@earendil-works/pi-tui";
import { answerCard, PLAIN, press, questionCard, startState } from "../../lib/card.mjs";
import { checkForm } from "../../lib/question.mjs";

const LONG_PREVIEW = Array.from({ length: 30 }, (_, i) => `line ${i + 1} of a preview that runs long`).join("\n");
const checked = checkForm({
  questions: [
    {
      question: "Which storage should the page cache use for rendered pages?",
      header: "Storage",
      options: [
        { label: "Memory, in the process", description: "fastest, lost on restart", preview: LONG_PREVIEW },
        { label: "Disk", description: "survives a restart" },
      ],
      recommended: "Memory, in the process",
    },
    {
      question: "Which checks should run before every release of the package?",
      header: "Checks",
      options: [{ label: "Unit tests" }, { label: "Lint" }, { label: "Types" }],
      recommended: ["Unit tests"],
      multiSelect: true,
    },
    {
      question: "Which region serves it?",
      header: "Region",
      options: [{ label: "East" }, { label: "West" }],
      recommended: "East",
    },
  ],
  context: "The cache holds rendered pages for about an hour, and a restart empties memory.",
});
if (!checked.ok) throw new Error(checked.reason);
const F = checked.form;

/** The state after the keys. */
function after(/** @type {string[]} */ keys) {
  let s = startState(F);
  for (const k of keys) s = press(F, s, k).state;
  return s;
}

const STATES = {
  "first page with a long preview": after([]),
  "a note being typed": after(["tab", ..."because restarts are rare"]),
  "several-choice page": after(["right"]),
  "several-choice page, typing an answer": after(["right", "down", "down", "down", "enter", ..."integration suite"]),
  "review page with a missing answer and a note": after([
    "tab",
    ..."a note that is long enough to wrap",
    "tab",
    "right",
    "right",
    "right",
  ]),
  "review page with every answer": after(["enter", "space", "enter", "enter"]),
};

for (const [name, state] of Object.entries(STATES)) {
  test(`the panel fits every width from 1 to 120 columns: ${name}`, () => {
    for (const waiting of [0, 3])
      for (const outputPad of [0, 1])
        for (let width = 1; width <= 120; width += 1) {
          const wide = questionCard(PLAIN, F, state, width, { waiting, outputPad }).filter((l) => cells(l) > width);
          assert.deepEqual(wide, [], `width ${width}, waiting ${waiting}, outputPad ${outputPad}`);
        }
  });
}

test("the answer card fits every width from 1 to 120 columns, collapsed and open", () => {
  const item = {
    kind: "submitted",
    questions: [
      {
        text: "Which storage should the cache use?",
        kind: "option",
        answer: "Memory, in the process",
        note: "a note",
        filing: {
          ok: true,
          location: "/tmp/decisions/2026-11-09-x-dec-abcdefabcdef.md",
          bytes: 900,
          sha256: "f".repeat(64),
        },
      },
    ],
  };
  for (const expanded of [false, true])
    for (let width = 1; width <= 120; width += 1)
      assert.deepEqual(
        answerCard(PLAIN, item, width, expanded).filter((l) => cells(l) > width),
        [],
        `width ${width}, ${expanded ? "open" : "collapsed"}`,
      );
});

test("the review page shows every answer whole at every width, beside its question or on the rows below", () => {
  const typed = "use the disk cache for every page over one megabyte, and memory for the rest";
  const state = after([
    "down",
    "down",
    "enter",
    ...typed,
    "enter",
    "space",
    "down",
    "space",
    "down",
    "space",
    "enter",
    "enter",
  ]);
  assert.equal(state.page, 3, "the review page");
  const answers = [typed, "Unit tests, Lint, Types", "East"];
  for (let width = 1; width <= 160; width += 1) {
    const lines = questionCard(PLAIN, F, state, width);
    const text = lines
      .map((l) => l.replace(/^\s*│\s?|\s?│\s*$/g, ""))
      .join(" ")
      .replace(/\s+/g, "");
    for (const answer of answers)
      assert.ok(text.includes(answer.replace(/\s+/g, "")), `width ${width}: "${answer}" is not shown whole`);
  }
});
