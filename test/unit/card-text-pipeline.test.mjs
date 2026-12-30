// Field text reaches a row through one pipeline: plain() makes it safe once (a CRLF becomes one line break, a lone
// carriage return and a tab become spaces, every other control character, the escape that starts a terminal sequence
// included, becomes the mark "�"), the drawing code measures the plain text and wraps or cuts it to the width, and
// checkedRows, the last step, refuses a row that holds a control character (strict mode) or repairs it and fits the
// repaired row to the width. Only the theme's own color codes pass into a row.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { visibleWidth as cells } from "@earendil-works/pi-tui";
import { checkedRows, PLAIN, Plain, plain, press, questionCard, startState } from "../../lib/card.mjs";
import { checkForm } from "../../lib/question.mjs";

process.env.PI_DECISIONS_STRICT_ROWS = "1";

/** The rows of the panel without the frame, trimmed at the right. */
const inside = (/** @type {string[]} */ rows) => rows.map((r) => r.replace(/^\s*│ ?|\s?│\s*$/g, "").trimEnd());

/** @param {any} input */
function form(input) {
  const checked = checkForm(input);
  if (!checked.ok) throw new Error(checked.reason);
  return checked.form;
}
function keys(/** @type {any} */ f, /** @type {string[]} */ list) {
  let s = startState(f);
  for (const k of list) s = press(f, s, k).state;
  return s;
}

test("the one rule: CRLF is one line break, a lone carriage return and a tab are spaces, other controls are marks", () => {
  assert.deepEqual(plain("East\rcoast").lines, ["East coast"]);
  assert.deepEqual(plain("a\r\nb\r\nc").lines, ["a", "b", "c"]);
  assert.deepEqual(plain("a\n\rb").lines, ["a", " b"]);
  assert.deepEqual(plain("a\tb").lines, ["a b"]);
  assert.deepEqual(plain("bell\u0007").lines, ["bell�"]);
  assert.deepEqual(plain("\u001b[31mred").lines, ["�[31mred"]);
  assert.deepEqual(plain("esc\u001b[2Jclear").lines, ["esc�[2Jclear"]);
  assert.equal(plain("a\nb").text, "a b");
  assert.equal(plain("a\nb").multiLine, true);
  assert.ok(plain("x") instanceof Plain);
});

const F = form({
  questions: [
    {
      question: "Which\nstorage?",
      header: "Store",
      options: [
        { label: "East\rcoast", description: "near", preview: "one\r\ntwo\r\nthree" },
        { label: "\u001b[31mred", description: "esc\u001b[2Jclear" },
      ],
      recommended: "East\rcoast",
    },
    {
      question: "Checks?",
      header: "Checks",
      options: [{ label: "Unit" }, { label: "Lint" }],
      recommended: ["Unit"],
      multiSelect: true,
    },
  ],
});

test("a lone carriage return in a label stays on one row, and a CRLF preview has no blank rows", () => {
  const rows = inside(questionCard(PLAIN, F, startState(F), 80));
  assert.ok(rows.includes("→ 1. East coast (recommended) · near"), rows.join("\n"));
  const at = rows.findIndex((r) => r.trim() === "one");
  assert.deepEqual(
    rows.slice(at, at + 3).map((r) => r.trim()),
    ["one", "two", "three"],
  );
});

test("escape sequences in field text are shown as marks and never reach the terminal", () => {
  const rows = questionCard(PLAIN, F, keys(F, ["down"]), 80);
  const text = inside(rows).join("\n");
  assert.match(text, /2\. �\[31mred/);
  assert.match(text, /esc�\[2Jclear/);
  assert.ok(!rows.some((r) => r.includes("\u001b")), "no escape character in any row");
});

test("a multi-line question that fits gets one row per line, and its text is drawn once", () => {
  for (const width of [30, 80, 120]) {
    const rows = inside(questionCard(PLAIN, F, startState(F), width));
    const title = rows.findIndex((r) => r.startsWith("● "));
    assert.equal(rows[title], "● Which", `width ${width}`);
    assert.equal(rows[title + 1], "  storage? ▾", `width ${width}`);
    assert.equal(rows.filter((r) => /storage\?/.test(r)).length, 1, `width ${width}: drawn once`);
  }
});

test("a question that plain() widens is drawn whole, measured after plain()", () => {
  const q = `${"\u0007".repeat(20)}abc`;
  const f = form({ question: q, options: [{ label: "A" }, { label: "B" }], recommended: "A" });
  for (let width = 12; width <= 60; width += 1) {
    const rows = inside(questionCard(PLAIN, f, startState(f), width));
    const start = rows.findIndex((r) => r.startsWith("● "));
    const end = rows.findIndex((r) => /^\s*→? ?1\. A/.test(r));
    const drawn = rows
      .slice(start, end)
      .join("")
      .replace(/[●▾\s]/g, "");
    assert.equal(drawn, plain(q).text.replace(/\s/g, ""), `width ${width}`);
  }
});

/** The review page rows answer by answer: question name row, then the answer rows that follow. */
function reviewAnswers(/** @type {string[]} */ rows, /** @type {number} */ count) {
  const out = [];
  for (let i = 1; i <= count; i += 1) {
    const at = rows.findIndex((r) => r.startsWith(`${i}. `));
    const next = rows.findIndex(
      (r, k) => k > at && (r.startsWith(`${i + 1}. `) || r.startsWith("Enter submit") || /^\s+Note: /.test(r)),
    );
    const block = rows.slice(at, next).join("").replace(/\s/g, "");
    const question = plain(F.questions[i - 1].text).text.replace(/\s/g, "");
    assert.ok(block.startsWith(`${i}.${question}`), block);
    out.push(block.slice(`${i}.${question}`.length));
  }
  return out;
}

test("on the review page each answer, joined across its rows, is exactly its plain text, at every width from 30 columns", () => {
  const long = "use the disk\r\ncache for every page\tover one megabyte\u0007";
  const state = keys(F, ["down", "down", "enter", "x", "enter", "space", "enter"]);
  state.items[0].typed = long;
  for (let width = 1; width <= 160; width += 1) {
    const rows = inside(questionCard(PLAIN, F, state, width));
    if (width < 30) continue; // the numbered question starts on one row at these widths
    const [first, second] = reviewAnswers(rows, 2);
    assert.equal(first.replace(/\s+/g, ""), plain(long).text.replace(/\s+/g, ""), `width ${width}`);
    assert.equal(second.replace(/\s+/g, ""), "Unit", `width ${width}`);
  }
});

const TWO = form({
  questions: [
    { question: "Store?", header: "Store", options: [{ label: "A" }, { label: "B" }], recommended: "A" },
    {
      question: "Checks?",
      header: "Checks",
      options: [{ label: "Unit" }, { label: "Lint" }],
      recommended: ["Unit"],
      multiSelect: true,
    },
  ],
});

test("a typed answer cleared with Backspace is not counted as answered, in the chips or the narrow row", () => {
  const typed = keys(TWO, ["down", "down", "enter", "x", "enter"]);
  // Back on the first question the typed-answer row is still selected, with the cursor in it: Backspace clears it.
  const cleared = keys(TWO, ["down", "down", "enter", "x", "enter", "left", "backspace", "right", "right"]);
  assert.equal(cleared.page, 2);
  assert.equal(cleared.items[0].typed, "");
  const wide = inside(questionCard(PLAIN, TWO, cleared, 80)).find((r) => /Store {2}·/.test(r)) ?? "";
  assert.match(wide, /^Store {2}· {2}Checks/);
  const narrow = inside(questionCard(PLAIN, TWO, cleared, 30)).find((r) => r.startsWith("Review ·")) ?? "";
  assert.match(narrow, /^Review · 0 of 2 answered/);
  assert.equal(typed.page, 1);
});

test("a typed answer left with → on a several-choice question is counted as answered, as it is submitted", () => {
  const s = keys(TWO, ["enter", "down", "down", "enter", "C", "I", "right"]);
  assert.equal(s.page, 2);
  assert.equal(s.items[1].done, false, "typing state alone would say not answered");
  const wide = inside(questionCard(PLAIN, TWO, s, 80)).find((r) => /Store {2}·/.test(r)) ?? "";
  assert.match(wide, /^✓ Store {2}· {2}✓ Checks/);
  const narrow = inside(questionCard(PLAIN, TWO, s, 30)).find((r) => r.startsWith("Review ·")) ?? "";
  assert.match(narrow, /^Review · 2 of 2 answered/);
});

test("a row repaired outside strict mode is fitted to the width", () => {
  process.env.PI_DECISIONS_STRICT_ROWS = "0";
  try {
    const [row] = checkedRows(["ab\u0007\u0007\u0007\u0007"], 4);
    assert.ok(cells(row) <= 4, JSON.stringify(row));
  } finally {
    process.env.PI_DECISIONS_STRICT_ROWS = "1";
  }
});

test("the drawing code measures and splits only plain text", () => {
  const src = readFileSync(fileURLToPath(new URL("../../lib/card.mjs", import.meta.url)), "utf8");
  const ALLOWED = new Set([
    "visibleWidth",
    "Plain",
    "wrap",
    "previewLines",
    "takeCells",
    "cut",
    "fit",
    "rowWidth",
    "frame",
    "checkedRows",
  ]);
  /** The name of the function or class each line of the file is in. */
  let current = "";
  const offenders = [];
  for (const [n, line] of src.split("\n").entries()) {
    const start = /^(?:export )?(?:function|class|const) (\w+)/.exec(line);
    if (start) current = start[1];
    if (
      /\b(visibleWidth|cellWidth)\(/.test(line) &&
      !ALLOWED.has(current) &&
      !/^export function visibleWidth/.test(line)
    )
      offenders.push(`${n + 1} (${current}): measures with ${line.trim()}`);
    const looksForBreaks =
      /(\.split\(|\.test\(|\.includes\(|\.indexOf\()[^)]*\\[nr]/.test(line) ||
      /\/[^/\n]*\\[nr][^/\n]*\/[gimsuy]*\.(test|exec)\(/.test(line);
    if (looksForBreaks)
      if (current !== "Plain") offenders.push(`${n + 1} (${current}): looks for line breaks in ${line.trim()}`);
    if (
      /rowWidth\([^)]*\.(text|header|label|description|preview|context|typed|note|answer|error|location)\b/.test(line)
    )
      offenders.push(`${n + 1} (${current}): measures a raw field: ${line.trim()}`);
  }
  assert.deepEqual(offenders, []);
});
