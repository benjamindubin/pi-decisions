// Every row the panel, the set-aside line and the answer card hand to Pi is one line of printable cells within the
// width, whatever the fields hold: question text, header, context, option labels, descriptions and previews, typed
// answers and notes with line breaks, carriage returns, tabs and other control characters, picked and typed, on every
// page and at every width. Color codes from the theme are the only escape sequences allowed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth as cells } from "@earendil-works/pi-tui";
import { answerCard, asideLine, PLAIN, press, questionCard, startState } from "../../lib/card.mjs";
import { checkForm } from "../../lib/question.mjs";

// A row that breaks the rule throws instead of being repaired, so this test sees every fault.
process.env.PI_DECISIONS_STRICT_ROWS = "1";

/** A theme that colors text, so rows carry real color codes. */
const COLOR = {
  fg: (/** @type {any} */ _c, /** @type {string} */ t) => `\u001b[33m${t}\u001b[39m`,
  bold: (/** @type {string} */ t) => `\u001b[1m${t}\u001b[22m`,
  style: (/** @type {string} */ t) => `\u001b[38;2;198;255;0m\u001b[1m${t}\u001b[22m\u001b[39m`,
};
// The test theme's own codes, and the reset Pi's truncation adds, are the only escape sequences a row may hold. Escapes
// in field text, a color code included, are shown as marks.
// biome-ignore lint/suspicious/noControlCharactersInRegex: the theme's color codes
const THEME_CODES = /\u001b\[(0|33|39|1|22|38;2;198;255;0)m/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the test looks for control characters
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const NASTY = ["line\nbreak", "carriage\rreturn", "tab\there", "bell\u0007ring", "esc\u001b[2Jclear", "\u001b[31mred"];
const checked = checkForm({
  questions: [
    {
      question: `Which\nstorage\tshould the cache use?\u0007`,
      header: "St\tor\nage",
      options: [
        { label: "Memory\nin the process", description: "fast\rlost\ton restart", preview: "a\tb\nc\u0007d" },
        { label: "Disk\tdrive", description: "survives\u0007 a restart" },
      ],
      recommended: "Memory\nin the process",
    },
    {
      question: "Which checks?",
      header: "Ch\u0007ecks",
      options: [NASTY[0], NASTY[4], NASTY[5], NASTY[3]].map((label) => ({ label })),
      recommended: [NASTY[0]],
      multiSelect: true,
    },
    {
      question: "Region?",
      header: "Region",
      options: [{ label: "East\rcoast" }, { label: "West" }],
      recommended: "East\rcoast",
    },
  ],
  context: "Context\nwith\ta\u0007 bell",
});
if (!checked.ok) throw new Error(checked.reason);
const F = checked.form;

function after(/** @type {string[]} */ keys) {
  let s = startState(F);
  for (const k of keys) s = press(F, s, k).state;
  return s;
}
const answered = after(["enter", "space", "down", "space", "down", "space", "down", "space", "enter", "enter"]);
const typedAndNoted = (() => {
  const s = after(["right", "right", "right"]);
  s.items[0] = {
    ...s.items[0],
    typed: "typed\nwith\tbreaks\u0007and\rreturns",
    done: true,
    picked: [],
    note: "note\twith\nbreak\u0007",
  };
  return s;
})();
const PAGES = {
  "first page": after([]),
  "several-choice page, all marked": after(["enter", "space", "down", "space", "down", "space", "down", "space"]),
  "third page": after(["enter", "space", "enter"]),
  "review page with picked multi-line options": answered,
  "review page with a typed answer and note holding control characters": typedAndNoted,
};

/** Asserts each row is one line of printable cells within the width. */
function rowsOk(/** @type {string[]} */ rows, /** @type {number} */ width, /** @type {string} */ label) {
  for (const row of rows) {
    assert.equal(typeof row, "string", label);
    assert.doesNotMatch(row.replace(THEME_CODES, ""), CONTROL, `${label}: ${JSON.stringify(row)}`);
    assert.ok(cells(row) <= width, `${label}: ${cells(row)} cells > ${width}: ${JSON.stringify(row)}`);
  }
}

for (const [name, state] of Object.entries(PAGES)) {
  test(`every row is one printable line within the width: ${name}`, () => {
    for (const theme of [PLAIN, COLOR])
      for (let width = 1; width <= 120; width += 1)
        rowsOk(questionCard(theme, F, state, width, { outputPad: 1, waiting: 2 }), width, `${name} at ${width}`);
  });
}

test("the set-aside line and the answer card are printable lines within the width", () => {
  const item = {
    kind: "submitted",
    questions: [
      {
        text: F.questions[0].text,
        kind: "option",
        answer: "Memory\nin the process",
        note: "n\tote\u0007",
        filing: null,
      },
      {
        text: "Which checks?",
        kind: "option",
        answer: NASTY.slice(1, 5).concat(NASTY[5]),
        note: "",
        filing: { ok: false, error: "the\nstore\tfailed\u0007" },
      },
      {
        text: "Region?",
        kind: "typed",
        answer: "typed\r\nanswer",
        note: "",
        filing: { ok: true, location: "/tmp/a\tb.md", bytes: 9, sha256: "f".repeat(64) },
      },
    ],
  };
  for (const theme of [PLAIN, COLOR])
    for (let width = 1; width <= 120; width += 1) {
      rowsOk(asideLine(theme, F.questions[0].text, width, { waiting: 2, outputPad: 1 }), width, `aside at ${width}`);
      for (const expanded of [false, true])
        rowsOk(answerCard(theme, item, width, expanded, 1), width, `card at ${width}`);
    }
});

test("a multi-line option picked on a form of several questions goes on the rows below on the review page", () => {
  const rows = questionCard(PLAIN, F, answered, 80).map((r) => r.replace(/^\s*│\s?|\s?│\s*$/g, ""));
  const at = rows.findIndex((r) => r.startsWith("1. "));
  // The option's own line break is kept as a break between the indented rows below the question.
  assert.match(rows[at], /^1\. Which\s*$/);
  assert.match(rows[at + 1], /^\s+storage should the cache use\?�\s*$/);
  assert.match(rows[at + 2], /^\s+Memory\s*$/);
  assert.match(rows[at + 3], /^\s+in the process\s*$/);
});

test("the narrow tab row names the review page while it is open", () => {
  for (const width of [30, 40, 50]) {
    const rows = questionCard(PLAIN, F, answered, width).map((r) => r.replace(/^\s*│\s?|\s?│\s*$/g, "").trim());
    assert.ok(
      rows.some((r) => /^Review · 3 of 3 answered|^Review/.test(r) && !/Review your answers/.test(r)),
      `width ${width}: ${rows.join(" | ")}`,
    );
    assert.ok(!rows.some((r) => /^Decision \d of \d/.test(r)), `width ${width}`);
  }
});

test("the one row check throws under PI_DECISIONS_STRICT_ROWS=1 and repairs the row otherwise, keeping color codes", async () => {
  const { checkedRows } = await import("../../lib/card.mjs");
  assert.throws(() => checkedRows(["a\nb"], 80), /a panel row holds a control character/);
  process.env.PI_DECISIONS_STRICT_ROWS = "0";
  try {
    assert.deepEqual(checkedRows(["a\nb", "\u001b[33mx\ty\u0007\u001b[39m", "plain"], 80), [
      "a b",
      "\u001b[33mx y�\u001b[39m",
      "plain",
    ]);
  } finally {
    process.env.PI_DECISIONS_STRICT_ROWS = "1";
  }
});
