// A letter typed while the panel has the keys changes nothing in the panel: on an option row and the review page it goes
// to Pi's prompt, and the keys with it, so a sentence begun there arrives whole. On "Type your own answer" and in a note,
// letters are text. Digits, arrows, Enter, Space and Tab keep their meaning.
import assert from "node:assert/strict";
import { test } from "node:test";
import { press, startState } from "../../lib/card.mjs";
import { CHECKS, form, REGION, STORAGE } from "../helpers/fixtures.mjs";
import { instance, settle } from "../helpers/pi-session.mjs";

/** @returns {any} */
function keys(/** @type {any} */ f, /** @type {string[]} */ list, s = startState(f)) {
  for (const key of list) {
    const next = press(f, s, key);
    s = next.state;
    if (next.result) return next.result;
  }
  return s;
}

const LETTERS = ["l", "L", "a", "q", "z", "é"];

test("a letter on an option row changes nothing and ends nothing", () => {
  for (const f of [form(), form({ questions: [CHECKS] }), form({ questions: [STORAGE, REGION] })]) {
    for (const letter of LETTERS) {
      const start = startState(f);
      const next = press(f, start, letter);
      assert.equal(next.result, undefined, `${letter} ends nothing`);
      assert.deepEqual(next.state, start, `${letter} changes nothing`);
    }
  }
});

test("a letter on the review page of a form of several questions changes nothing and ends nothing", () => {
  const two = form({ questions: [STORAGE, REGION] });
  const review = keys(two, ["right", "right"]);
  assert.equal(review.page, 2, "on the review page");
  for (const letter of LETTERS) {
    const next = press(two, review, letter);
    assert.equal(next.result, undefined, `${letter} ends nothing`);
    assert.deepEqual(next.state, review);
  }
});

test("in a note and on the typed-answer row, L is a letter", () => {
  const single = form();
  assert.equal(keys(single, ["tab", "l"]).items[0].note, "l");
  assert.equal(keys(single, ["down", "down", "l"]).items[0].typed, "l");
});

test("digits, Space and Tab keep their meaning on an option row", () => {
  const checks = form({ questions: [CHECKS] });
  assert.equal(keys(checks, ["2"]).items[0].index, 1);
  assert.deepEqual(keys(checks, ["2", "space"]).items[0].picked, ["Lint"]);
  assert.equal(keys(checks, ["tab"]).items[0].mode, "note");
});

test("in the extension, a sentence typed while choosing reaches the prompt whole, however its characters arrive", async () => {
  for (const reads of [
    ["w", "h", "y", " ", "no", "t", " ", "2", "?"],
    ["2 di", "sks"],
    ["12", "3", "x"],
    ["/", "d", "e", "c"],
  ]) {
    const f = /** @type {any} */ (instance());
    const { input } = f.editor;
    f.ctx.ui.getEditorText = () => input.join("");
    await f.tools
      .get("decision_ask")
      .execute(`letters-${reads}`, { questions: [STORAGE] }, undefined, undefined, f.ctx);
    await f.type([]);
    for (const read of reads) {
      // Pi hands a read over one character per call, all in one turn, and the editor takes what no listener consumed.
      for (const ch of read) if (f.send(ch) === undefined) input.push(ch);
      await settle();
    }
    assert.equal(input.join(""), reads.join(""));
    assert.match(f.screen(), /› 1\. Memory/, "the panel stays open on its row, without the keys");
  }
});

test("in the extension, digits typed in one read and Enter after them are the prompt's, encoded or not", async () => {
  for (const read of [
    ["1", "2", "\r"],
    ["\x1b[49;1u", "\x1b[50;1u", "\r"],
    ["\x1b[49;129u", "\x1b[49;129:3u", "\x1b[50;129u", "\r"],
    ["\x1b[27;1;49~", "\x1b[27;1;50~", "\r"],
  ]) {
    const f = /** @type {any} */ (instance());
    const { input } = f.editor;
    f.ctx.ui.getEditorText = () => input.join("");
    await f.tools.get("decision_ask").execute(`digits-${read}`, { questions: [STORAGE] }, undefined, undefined, f.ctx);
    await f.type([]);
    for (const data of read) if (f.send(data) === undefined) input.push(data);
    await settle();
    assert.equal(input.join(""), "12\r", JSON.stringify(read));
    assert.match(f.screen(), /› 1\. Memory/, "nothing is answered or selected");
  }
});

test("in the extension, one encoded digit still selects its row", async () => {
  for (const digit of ["2", "\x1b[50;1u", "\x1b[27;1;50~"]) {
    const f = /** @type {any} */ (instance());
    await f.tools.get("decision_ask").execute(`one-${digit}`, { questions: [STORAGE] }, undefined, undefined, f.ctx);
    await f.type([digit]);
    await settle();
    assert.match(f.screen(), /→ 2\. Disk/, JSON.stringify(digit));
  }
});

test("in the extension, text begun with digits goes whole to a dialog shown in the prompt's place", async () => {
  for (const fullscreen of [true, false]) {
    const f = /** @type {any} */ (instance(undefined, { fullscreen }));
    f.ctx.ui.getEditorText = () => "";
    await f.tools
      .get("decision_ask")
      .execute(`dialog-${fullscreen}`, { questions: [STORAGE] }, undefined, undefined, f.ctx);
    await f.type([]);
    f.dialog.show("editor");
    /** @type {string[]} */
    const got = [];
    f.dialog.component.handleInput = (/** @type {string} */ d) => got.push(d);
    // In regular mode no click reaches Pi, and the panel keeps the keys while a dialog opens.
    if (fullscreen) f.clickPanel(1);
    // Pi gives what no listener took to the component with its focus.
    for (const ch of "12ab") if (f.send(ch) === undefined) f.tui.getFocusedComponent().handleInput(ch);
    await settle();
    assert.equal(got.join(""), "12ab", `fullscreen ${fullscreen}`);
    assert.deepEqual(f.editor.input, [], "nothing goes to the hidden prompt");
  }
});
