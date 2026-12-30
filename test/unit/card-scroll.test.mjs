// Every prose row remains readable, even when only part of a panel fits above Pi's prompt.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  answerCard,
  clickRow,
  keptState,
  PLAIN,
  press,
  questionCard,
  startState,
  visibleWidth,
} from "../../lib/card.mjs";
import { form, REGION, STORAGE } from "../helpers/fixtures.mjs";

const context = Array.from({ length: 30 }, (_, i) => `Background paragraph ${i + 1}.`).join("\n\n");
const preview = Array.from({ length: 20 }, (_, i) => `Preview row ${i + 1}.`).join("\n");
const tall = form({
  context,
  questions: [{ ...STORAGE, options: [{ ...STORAGE.options[0], preview }, STORAGE.options[1]] }],
});
const contentOf = (/** @type {string[]} */ rows, /** @type {number} */ width) =>
  (width < 12 ? rows : rows.slice(1, -1)).map((r) => (width < 12 ? r : r.slice(2, -2).trimEnd()));

/**
 * Reads the whole scrollable body by turning pages, including their overlap.
 * @param {import("../../lib/question.mjs").Form} f
 * @param {import("../../lib/card.mjs").FormState} initial
 * @param {number} width
 * @param {number} maxRows
 */
function readPages(f, initial, width, maxRows) {
  let state = initial;
  const pages = [];
  for (;;) {
    const drawn = questionCard(PLAIN, f, state, width, { maxRows });
    assert.ok(drawn.length <= maxRows, `${width} columns, ${maxRows} rows: ${drawn.length}`);
    for (const row of drawn) assert.ok(visibleWidth(row) <= width, row);
    const body = contentOf(drawn, width);
    const visible = drawn.maxScroll > 0 ? body.slice(0, drawn.viewRows) : body;
    for (const [i, row] of visible.entries()) pages[drawn.scroll + i] = row;
    if (drawn.scroll === drawn.maxScroll) break;
    state = press(f, { ...state, scroll: drawn.scroll }, "pageDown", drawn).state;
  }
  return pages.join("\n");
}

test("context paragraphs, blank lines and the entire selected preview are drawn without a height budget", () => {
  const drawn = questionCard(PLAIN, tall, startState(tall), 80);
  assert.ok(drawn.length > 80);
  assert.equal(drawn.maxScroll, 0);
  const body = contentOf(drawn, 80);
  for (const line of context.split("\n")) assert.ok(body.includes(line), line);
  for (const line of preview.split("\n")) assert.ok(body.includes(`     ${line}`), line);
});

for (const width of [12, 20, 40, 80, 120]) {
  for (const maxRows of [8, 12, 24]) {
    test(`${width} columns and ${maxRows} rows: every context and preview word can be reached by paging`, () => {
      const state = startState(tall);
      const first = questionCard(PLAIN, tall, state, width, { maxRows });
      assert.equal(first.scroll, 0, "open on the question, not the selected option below the context");
      assert.ok(first.maxScroll > 0);
      assert.ok(first[0].startsWith("╭"));
      assert.ok(first.at(-1)?.startsWith("╰"));
      const all = readPages(tall, state, width, maxRows).replace(/\s/g, "");
      for (let i = 1; i <= 30; i++) assert.ok(all.includes(`Backgroundparagraph${i}.`), `context ${i}`);
      for (let i = 1; i <= 20; i++) assert.ok(all.includes(`Previewrow${i}.`), `preview ${i}`);
      assert.ok(all.includes("Chataboutthisinstead"));
    });
  }
}

test("paging leaves selection and answers untouched, clamps at both ends, and works on the review page", () => {
  const f = form({ questions: [STORAGE, REGION], context });
  const state = startState(f);
  for (const page of [0, 2]) {
    let next = { ...state, page };
    const drawn = questionCard(PLAIN, f, next, 40, { maxRows: 12 });
    next = press(f, next, "pageDown", { ...drawn, pageStep: 10000 }).state;
    assert.equal(next.scroll, drawn.maxScroll);
    assert.deepEqual(next.items, state.items);
    next = press(f, next, "pageUp", { pageStep: 10000 }).state;
    assert.equal(next.scroll, 0);
  }
});

test("a selected option stays visible when arrows move it, and Up on the first option returns to the question", () => {
  let state = press(tall, startState(tall), "down").state;
  let drawn = questionCard(PLAIN, tall, state, 60, { maxRows: 12 });
  assert.ok(drawn.join("\n").includes("→ 2. Disk"));
  state = press(tall, { ...state, scroll: drawn.scroll }, "up").state;
  drawn = questionCard(PLAIN, tall, state, 60, { maxRows: 12 });
  assert.ok(drawn.join("\n").includes("→ 1. Memory"));
  state = press(tall, { ...state, scroll: drawn.scroll }, "up").state;
  assert.equal(questionCard(PLAIN, tall, state, 60, { maxRows: 12 }).scroll, 0);
});

test("typing follows the cursor, paging while editing writes no key names into the answer or note", () => {
  let state = press(tall, startState(tall), "3").state;
  state = press(tall, state, "An answer ".repeat(30)).state;
  const drawn = questionCard(PLAIN, tall, state, 40, { maxRows: 12 });
  assert.match(drawn.join("\n"), /▏/);
  for (const mode of /** @type {const} */ (["type", "note"])) {
    const editing = { ...state, scroll: drawn.scroll, items: state.items.map((it) => ({ ...it, mode })) };
    const up = press(tall, editing, "pageUp", drawn).state;
    assert.equal(up.follow, false);
    assert.deepEqual(up.items, editing.items);
  }
});

test("mouse hit rows track their visible offsets and never map the fixed footer to an option", () => {
  let state = startState(tall);
  const first = questionCard(PLAIN, tall, state, 40, { maxRows: 12 });
  for (let scroll = 0; scroll <= first.maxScroll; scroll++) {
    const drawn = questionCard(PLAIN, tall, { ...state, scroll }, 40, { maxRows: 12 });
    for (const [row, index] of Object.entries(drawn.rowAt)) {
      const clicked = clickRow(tall, state, drawn.rowAt, Number(row));
      assert.equal(clicked.items[0].index, index);
      assert.ok(Number(row) < drawn.length - 3, "footer is not clickable as an option");
    }
    assert.equal(clickRow(tall, state, drawn.rowAt, 0), state, "border changes nothing");
  }
  state = press(tall, state, "3").state;
  assert.equal(state.items[0].mode, "type");
});

test("changing page resets scrolling, a resized panel clamps its offset, and saved old states still load", () => {
  const f = form({ questions: [STORAGE, REGION], context });
  /** @type {import("../../lib/card.mjs").FormState} */
  let state = { ...startState(f), scroll: 10000, follow: false };
  assert.equal(
    questionCard(PLAIN, f, state, 80, { maxRows: 12 }).scroll,
    questionCard(PLAIN, f, state, 80, { maxRows: 12 }).maxScroll,
  );
  assert.equal(questionCard(PLAIN, f, state, 80, { maxRows: 1000 }).scroll, 0);
  state = press(f, state, "right").state;
  assert.equal(state.scroll, 0);
  assert.equal(state.follow, false);
  assert.deepEqual(keptState(f, state), state);
  const { scroll: _scroll, follow: _follow, ...old } = state;
  assert.deepEqual(keptState(f, old), { ...old, scroll: 0, follow: false });
  for (const scroll of [-1, NaN, Infinity, 1.5]) assert.equal(keptState(f, { ...old, scroll }), undefined);
});

test("the review uses full questions rather than tab headers and draws full answers and notes", () => {
  const question = "Which storage should hold the complete archive after the next restart?";
  const f = form({ questions: [{ ...STORAGE, question, header: "Store" }, REGION] });
  const state = startState(f);
  state.page = 2;
  state.items[0].typed = "Keep the complete archive on disk.";
  state.items[0].note = "Only after checking the saved copy.";
  for (const width of [20, 40, 80, 120]) {
    const text = readPages(f, state, width, 12).replace(/\s/g, "");
    for (const full of [question, state.items[0].typed, state.items[0].note])
      assert.ok(text.includes(full.replace(/\s/g, "")), text);
  }
});

test("compacted hints do not create scrolling when the entire body fits", () => {
  const f = form({
    context: "",
    questions: [
      { ...STORAGE, question: "A?" },
      { ...REGION, question: "B?" },
    ],
  });
  const state = startState(f);
  state.page = 2;
  const rows = questionCard(PLAIN, f, state, 20, { maxRows: 7 });
  assert.equal(rows.length, 7);
  assert.equal(rows.maxScroll, 0);
  assert.ok(rows.some((row) => row.includes("Esc close")));
  assert.ok(rows.some((row) => row.includes("1. A?")));
  assert.ok(rows.some((row) => row.includes("2. B?")));
  assert.ok(rows.every((row) => !row.includes("PgUp/PgDn")));
});

test("expanded answer history includes the entire context while the collapsed card stays compact", () => {
  const item = {
    kind: "submitted",
    context,
    questions: [{ text: STORAGE.question, kind: "option", answer: "Disk", note: "", filing: null }],
  };
  assert.doesNotMatch(answerCard(PLAIN, item, 80).join("\n"), /Background/);
  const expanded = answerCard(PLAIN, item, 80, true).join("\n");
  for (let i = 1; i <= 30; i++) assert.ok(expanded.includes(`Background paragraph ${i}.`));
});
