// The panel's keys, and the panel and the answer card drawn on a fixed-width grid.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  answerCard,
  asideLine,
  CHAT_ROW,
  clickRow,
  PLAIN,
  press,
  questionCard,
  startState,
  TYPE_ROW,
  visibleWidth,
} from "../../lib/card.mjs";
import { CHECKS, form, REGION, STORAGE } from "../helpers/fixtures.mjs";

/**
 * Presses the keys and returns the result, or the state when the form is not finished.
 * @returns {any}
 * @param {any} f
 * @param {string[]} list
 */
function keys(f, list) {
  let s = startState(f);
  for (const key of list) {
    const next = press(f, s, key);
    s = next.state;
    if (next.result) return next.result;
  }
  return s;
}
const single = form();
const three = form({ questions: [STORAGE, REGION, CHECKS] });

test("one question: the recommended option starts selected, and Enter submits its exact label", () => {
  assert.equal(startState(single).items[0].index, 0);
  assert.deepEqual(keys(single, ["enter"]), {
    kind: "submitted",
    answers: [{ questionId: single.questions[0].id, kind: "option", answer: "Memory", note: "" }],
  });
  assert.equal(keys(single, ["down", "enter"]).answers[0].answer, "Disk");
  assert.equal(keys(single, ["2", "enter"]).answers[0].answer, "Disk");
});

test("a typed answer is returned exactly, with a note added through Tab, spaces kept", () => {
  const r = keys(single, [
    "tab",
    "o",
    "k",
    "space",
    "!",
    "enter",
    "down",
    "down",
    "enter",
    "S",
    "S",
    "D",
    "backspace",
    "space",
    "x",
    "enter",
  ]);
  assert.deepEqual(r.answers[0], { questionId: single.questions[0].id, kind: "typed", answer: "SS x", note: "ok !" });
});

test("an empty typed answer is not submitted, and typing past 4 KiB stops", () => {
  const empty = keys(single, ["down", "down", "enter", "enter"]);
  assert.equal(empty.items[0].mode, "type", "still on the typed-answer row");
  assert.equal(empty.kind, undefined, "nothing submitted");
  const big = Array(4100).fill("x");
  const state = keys(single, ["down", "down", "enter", ...big]);
  assert.equal(state.items[0].typed.length, 4096);
});

test("chat about this and Escape return no answer; Escape sets the panel aside at once; no letter does", () => {
  assert.equal(keys(single, ["down", "down", "down", "down", "enter"]).kind, "chat");
  assert.deepEqual(keys(single, ["escape"]), { kind: "aside", answers: [] });
  assert.equal(keys(single, ["l"]).kind, undefined, "l sets nothing aside");
  assert.equal(keys(single, ["L"]).kind, undefined);
  assert.equal(
    keys(single, ["down", "down", "enter", "l", "enter"]).answers[0].answer,
    "l",
    "l is text while typing an answer",
  );
});

test("a form of three: each answer moves to the next question, then a review page, where Enter submits", () => {
  const r = keys(three, ["down", "enter", "enter", "space", "down", "space", "enter", "enter"]);
  assert.equal(r.kind, "submitted");
  assert.deepEqual(
    r.answers.map((/** @type {any} */ a) => a.answer),
    ["Disk", "East", ["Unit", "Lint"]],
  );
});

test("multi-select marks with Space, keeps option order, and adds a typed answer to the marks", () => {
  const f = form({ questions: [CHECKS] });
  const r = keys(f, ["space", "down", "down", "space", "down", "enter", "C", "I", "enter", "up", "enter"]);
  assert.deepEqual(r.answers[0], {
    questionId: f.questions[0].id,
    kind: "typed",
    answer: ["Unit", "Types", "CI"],
    note: "",
  });
});

test("clicking marks all three choices until Enter, and clicking a mark again clears it", () => {
  const f = form({ questions: [CHECKS] });
  let state = startState(f);
  const click = (/** @type {number} */ index) => {
    const { rowAt } = questionCard(PLAIN, f, state, 80);
    const row = Object.keys(rowAt).find((line) => rowAt[Number(line)] === index);
    assert.notEqual(row, undefined);
    state = clickRow(f, state, rowAt, Number(row), true);
    state = clickRow(f, state, rowAt, Number(row), false);
  };
  for (const option of [2, 0, 1]) click(option);
  assert.deepEqual(press(f, state, "enter").result?.answers[0].answer, ["Unit", "Lint", "Types"]);
  click(1);
  assert.deepEqual(press(f, state, "enter").result?.answers[0].answer, ["Unit", "Types"]);
  state = press(f, state, "space").state;
  assert.deepEqual(press(f, state, "enter").result?.answers[0].answer, ["Unit", "Lint", "Types"]);
  click(CHECKS.options.length);
  assert.equal(state.items[0].mode, "type");
  assert.equal(state.items[0].picked.length, 3);
});

test("left and right move between questions and the review page, and a question left unanswered says so", () => {
  const state = keys(three, ["right", "right", "right"]);
  assert.equal(state.page, 3);
  const review = questionCard(PLAIN, three, state, 80).join("\n");
  assert.match(review, /Review your answers/);
  assert.match(review, /no answer/);
  const r = keys(three, ["right", "right", "right", "enter"]);
  assert.deepEqual(
    r.answers.map((/** @type {any} */ a) => a.kind),
    ["none", "none", "none"],
  );
});

test("every line of either card is exactly the requested width, framed, with its label in the top border", () => {
  for (const width of [40, 72, 120]) {
    for (const f of [single, three]) {
      const panel = questionCard(PLAIN, f, startState(f), width, { waiting: 1, outputPad: 1 });
      assert.ok(panel[0].startsWith(" ╭─DECISION: ─"), panel[0]);
      for (const line of panel) assert.equal(visibleWidth(line), width, line);
    }
    const panel = questionCard(PLAIN, single, startState(single), width).join("\n");
    assert.match(panel, /Memory \(recommended\)/);
    assert.ok(panel.includes(TYPE_ROW) && panel.includes(CHAT_ROW));
    assert.match(
      questionCard(PLAIN, three, startState(three), width).join("\n"),
      width >= 72 ? /Storage {2}· {2}Region {2}· {2}Checks {2}· {2}Review/ : /Decision 1 of 3/,
    );
    const answer = answerCard(
      PLAIN,
      {
        kind: "submitted",
        questions: [
          {
            text: STORAGE.question,
            kind: "option",
            answer: "Memory",
            note: "",
            filing: { ok: true, location: "/r/x.md", bytes: 812 },
          },
        ],
      },
      width,
    );
    assert.ok(answer[0].startsWith("╭─DECISION: ─"), answer[0]);
    for (const line of answer) assert.equal(visibleWidth(line), width, line);
  }
});

test("one row per choice, the selected one marked in the activity color, no blank rows or inner rules", () => {
  const panel = questionCard(PLAIN, single, startState(single), 100);
  const text = panel.join("\n");
  assert.match(text, /^│ → 1\. Memory \(recommended\) · fastest, lost on restart +│$/m);
  assert.match(text, /^│ {3}2\. Disk · survives a restart +│$/m);
  assert.match(text, /^│ {3}3\. Type your own answer +│$/m);
  assert.match(text, /^│ {3}4\. Explain +│$/m);
  assert.match(text, /^│ {3}5\. Chat about this instead +│$/m);
  assert.match(text, /^│ ↑↓ · Enter · Tab note · Esc close · ↓ to prompt +│$/m);
  const inside = panel.slice(1, -1).map((line) => line.slice(2, -2));
  assert.equal(inside.filter((line) => line.trim() === "").length, 0, "no blank rows");
  assert.equal(inside.filter((line) => /^─+$/.test(line.trim())).length, 0, "no inner rules");
  assert.doesNotMatch(text, /Note:/, "no note row until there is a note");
  const narrow = questionCard(PLAIN, single, startState(single), 40).join("\n");
  assert.match(narrow, /→ 1\. Memory \(recommended\)/, "the tag stays with its label when the description wraps");
  assert.match(narrow, /^│ {6}fastest, lost on restart +│$/m);
  assert.equal(keys(single, ["3", "enter", "x", "enter"]).answers[0].answer, "x", "3 selects the typed-answer row");
});

/** The rows of the panel that show a preview, without the frame and the indent. @param {string} preview @param {number} width */
function previewRows(preview, width) {
  const f = form({ questions: [{ ...STORAGE, options: [{ label: "Memory", preview }, { label: "Disk" }] }] });
  const rows = questionCard(PLAIN, f, startState(f), width);
  const from = rows.findIndex((row) => row.includes("1. Memory")) + 1;
  const to = rows.findIndex((row) => row.includes("2. Disk"));
  return rows.slice(from, to).map((row) => row.replace(/^│ {6}/, "").replace(/ *│$/, ""));
}

test("a preview keeps a drawn box, an indent and the spaces between columns", () => {
  const drawn = ["+------------+", "| Save       |", "|            |", "|   Cancel   |", "+------------+"];
  assert.deepEqual(previewRows(drawn.join("\n"), 90), drawn);
  const diff = ["  if (ready) {", "-     save( );", "+     save(now,   later);", "  }"];
  assert.deepEqual(previewRows(diff.join("\n"), 90), diff);
  assert.deepEqual(previewRows("if (ready)\n\tsave()", 90), ["if (ready)", "    save()"], "a tab stays an indent");
});

test("a preview row wider than the panel continues below, at a space where it has one, and moves no other row", () => {
  const rows = previewRows(`first  row\n    ${"word ".repeat(16).trim()}\n${"x".repeat(70)}\nlast  row`, 50);
  assert.equal(rows[0], "first  row");
  assert.equal(rows.at(-1), "last  row");
  assert.ok(rows[1]?.startsWith("    word word"), rows[1]);
  assert.equal(rows.join(" ").match(/word/g)?.length, 16);
  assert.equal(rows.join("").match(/x/g)?.length, 70);
  assert.ok(
    rows.every((row) => !/\bwor?$|^(?:ord|rd|d) /.test(row)),
    rows.join("\n"),
  );
});

test("a preview keeps every character within the panel, however narrow the panel or wide the characters", () => {
  const texts = [
    "漢字カナ混じりの文 and more",
    "👩‍👩‍👧 🇩🇪 family",
    `${" ".repeat(30)}deep indent`,
    `a\n${" ".repeat(40)}\nb`,
    "\t\ttabs",
    "word",
  ];
  for (const width of [12, 16, 24, 40]) {
    for (const text of texts) {
      const f = form({ questions: [{ ...STORAGE, options: [{ label: "Memory", preview: text }, { label: "Disk" }] }] });
      const rows = questionCard(PLAIN, f, startState(f), width);
      for (const row of rows) assert.ok(visibleWidth(row) <= width, `${width}: ${row}`);
      const shown = rows
        .map((row) => row.replace(/^│|│$/g, ""))
        .join("")
        .replace(/\s/g, "");
      assert.ok(shown.includes(text.replace(/\s/g, "")), `${width}: ${text}`);
    }
  }
});

test("the selected option's preview shows under it in full", () => {
  const f = form({
    questions: [
      {
        ...STORAGE,
        options: [
          { label: "Memory", preview: Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n") },
          { label: "Disk", preview: "disk preview" },
        ],
      },
    ],
  });
  const panel = questionCard(PLAIN, f, startState(f), 60).join("\n");
  assert.match(panel, /^│ {6}line 8 /m);
  assert.match(panel, /line 9/);
  assert.match(panel, /line 12/);
  assert.doesNotMatch(panel, /more preview lines/);
  assert.doesNotMatch(panel, /disk preview/, "only the selected option's preview shows");
});

test("the answer card: the title row, the words and the state closed; each question and its receipt open", () => {
  const filed = { ok: true, location: "/records/2026/x.md", bytes: 812, sha256: "abcdef0123456789" };
  const item = {
    kind: "submitted",
    questions: [
      { text: STORAGE.question, kind: "option", answer: "Memory", note: "", filing: filed },
      { text: CHECKS.question, kind: "option", answer: ["Unit", "Types"], note: "for now", filing: null },
    ],
  };
  const closed = answerCard(PLAIN, item, 80).join("\n");
  assert.match(closed, /● 2 decisions ▸/);
  assert.match(closed, /Memory · Unit, Types · Filing · Details/);
  const open = answerCard(
    PLAIN,
    { ...item, questions: [item.questions[0], { ...item.questions[1], filing: filed }] },
    80,
    true,
  ).join("\n");
  assert.match(open, /✓ 2 decisions ▾/);
  assert.match(open, /➜ Unit, Types/);
  assert.match(open, /Note: for now/);
  assert.match(open, /Saved to \/records\/2026\/x\.md · 812 bytes · SHA-256 abcdef012345/);
  const failed = answerCard(
    PLAIN,
    { kind: "submitted", questions: [{ ...item.questions[0], filing: { ok: false, error: "disk full" } }] },
    60,
    true,
  ).join("\n");
  assert.match(failed, /× Which storage/);
  assert.match(failed, /Not filed: disk full/);
  const chat = answerCard(PLAIN, { kind: "chat", questions: [{ ...item.questions[0], answer: null }] }, 60).join("\n");
  assert.match(chat, /! Which storage/);
  assert.match(chat, /Chose to talk about it instead/);
});

test("a form set aside shows as one line with the key that brings it back", () => {
  const [line] = asideLine(PLAIN, STORAGE.question, 100, { waiting: 1 });
  assert.match(
    line,
    /^DECISION: Which storage should the cache use\? · \/question or (Option|Alt)\+D to answer · 1 more$/,
  );
  assert.equal(visibleWidth(asideLine(PLAIN, "x".repeat(300), 60)[0]), 60);
});

test("the label takes the theme's activity color for the package when the theme file names one, and never accent", async (t) => {
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tempDir } = await import("../helpers/fixtures.mjs");
  const dir = tempDir("theme-", t);
  const path = join(dir, "Example.json");
  writeFileSync(path, JSON.stringify({ vars: { teal: "#00695c", "activity.pi-decisions": "teal" } }));
  /** @type {any[]} */
  const styled = [];
  const theme = {
    ...PLAIN,
    sourcePath: path,
    style: (/** @type {string} */ text, /** @type {any} */ options) => {
      styled.push([text, options]);
      return text;
    },
  };
  questionCard(theme, single, startState(single), 60);
  const painted = Object.fromEntries(styled.map(([text, options]) => [text, options]));
  assert.ok(painted["DECISION:"]?.bold && painted["DECISION:"]?.fg, "the label, bold, in a parsed color");
  assert.ok(painted["→ "]?.fg, "the selected row's marker");
  assert.ok(painted["1. Memory"]?.bold, "the selected row's label, without its muted tag");
  assert.equal(painted["2. Disk"], undefined, "other rows keep the theme's text color");
  /** @type {any[]} */
  const tokens = [];
  const record = (/** @type {any} */ c, /** @type {any} */ t) => {
    tokens.push(c);
    return t;
  };
  questionCard({ ...PLAIN, fg: record }, single, startState(single), 60);
  assert.ok(!tokens.includes("accent"), "a theme without a file gets the package's own color, never accent");
});
