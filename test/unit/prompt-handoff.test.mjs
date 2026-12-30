// The panel has the keys when it opens. ↓ from its last row moves the
// person to Pi's prompt: the panel stays drawn, its selection mark goes quiet, and keys reach the editor. What is typed
// or pasted there reaches the editor once and leaves the panel open, so a message can be written and sent beside it. ↑
// from a prompt of one line, Option+D, or a click on the panel gives the keys back. While Pi shows its completions, ↑
// moves in them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { STORAGE } from "../helpers/fixtures.mjs";
import { instance, settle } from "../helpers/pi-session.mjs";

const DOWN = "\x1b[B";
const DOWN_UP = "\x1b[1;1:3B";
const UP = "\x1b[A";
const RIGHT = "\x1b[C";
const HOME = "\x1b[H";
const SHIFT = "\x1b[57441u";
const SHIFT_UP = "\x1b[57441;2:3u";
const ALT_D = "\x1b[100;3u";
// The storage question has five rows: Memory, Disk, Type your own answer, Explain, Chat about this instead.
const TO_LAST = [DOWN, DOWN, DOWN, DOWN];

const ask = (/** @type {any} */ f) =>
  f.tools.get("decision_ask").execute("handoff-1", { questions: [STORAGE] }, undefined, undefined, f.ctx);

/** A stand-in for Pi's editor: its text, and what was pasted into it. */
function withEditor(/** @type {any} */ f, text = "") {
  const editor = { text, pasted: /** @type {string[]} */ ([]) };
  f.ctx.ui.getEditorText = () => editor.text;
  f.ctx.ui.pasteToEditor = (/** @type {string} */ t) => editor.pasted.push(t);
  return editor;
}

const aside = (/** @type {any} */ f) => /(Option|Alt)\+D to answer/.test(f.screen());

test("↓ from the last row moves to the prompt: the panel stays drawn, its mark goes quiet, keys reach the editor", async () => {
  const f = instance();
  withEditor(f);
  await ask(f);
  await f.type(TO_LAST);
  assert.match(f.screen(), /→ 5\. Chat about this instead/, "on the last row, with the keys");
  const said = await f.type([DOWN, DOWN_UP]);
  assert.deepEqual(said[0], { consume: true }, "the panel's own ↓");
  assert.ok(!aside(f), "still drawn, not set aside");
  assert.doesNotMatch(f.screen(), /→/, "the selection mark is quiet");
  assert.match(f.screen(), /› 5\. Chat about this instead/);
  assert.match(f.screen(), /↑ back to the panel/, "the key row says how to come back");
  // Keys that type nothing now belong to the editor and set nothing aside.
  for (const key of [DOWN, RIGHT, HOME, SHIFT, SHIFT_UP, "\r", "\x7f", "\x1b[27u", "\x1b[27;1:3u"]) {
    const [result] = await f.type([key]);
    assert.equal(result, undefined, `${JSON.stringify(key)} reaches the editor`);
  }
  await settle();
  assert.ok(!aside(f), "nothing typed, nothing set aside");
  assert.match(f.screen(), /› 5\. Chat about this instead/);
});

test("what is typed or pasted in the prompt reaches the editor once, and the panel stays open", async () => {
  for (const text of [["h", "i"], ["\x1b[200~use disk\x1b[201~"], [..."use disk 2"]]) {
    const f = instance();
    const editor = withEditor(f);
    await ask(f);
    await f.type([...TO_LAST, DOWN]);
    const said = await f.type(text);
    assert.ok(
      said.every((r) => r === undefined),
      "every part reaches the editor, neither held nor doubled",
    );
    assert.deepEqual(editor.pasted, [], "nothing is pasted for them: Pi's editor took each one itself");
    await settle();
    assert.ok(!aside(f), "not set aside");
    assert.match(f.screen(), /› 5\. Chat about this instead/, "the panel waits as it was");
    f.send(ALT_D);
    await settle();
    assert.match(f.screen(), /→ 5\. Chat about this instead/, "and takes the keys back");
  }
});

test("while Pi shows its completions, ↑ moves in them and not to the panel", async () => {
  const f = instance();
  withEditor(f, "/dec");
  await ask(f);
  await f.type([...TO_LAST, DOWN]);
  let shown = true;
  Object.assign(f.editor, { isShowingAutocomplete: () => shown });
  assert.deepEqual(await f.type([UP]), [undefined]);
  assert.match(f.screen(), /› 5\. Chat about this instead/);
  shown = false;
  assert.deepEqual(await f.type([UP]), [{ consume: true }]);
  assert.match(f.screen(), /→ 5\. Chat about this instead/);
});

test("↑ from a prompt of one line gives the keys back on the last row; on a prompt of several lines it is the editor's", async () => {
  const f = instance();
  const editor = withEditor(f, "a draft on one line");
  await ask(f);
  await f.type([...TO_LAST, DOWN]);
  const [up] = await f.type([UP]);
  assert.deepEqual(up, { consume: true });
  assert.match(f.screen(), /→ 5\. Chat about this instead/, "the keys are back, on the last row");
  // Back to the prompt, now with a draft of two lines.
  await f.type([DOWN]);
  editor.text = "line one\nline two";
  const [upMulti] = await f.type([UP]);
  assert.equal(upMulti, undefined, "↑ moves the editor's cursor on a draft of several lines");
  assert.match(f.screen(), /› 5\. Chat about this instead/, "the panel still waits without the keys");
  const [altD] = await f.type([ALT_D]);
  assert.deepEqual(altD, { consume: true }, "Option+D gives the keys back from any prompt");
  assert.match(f.screen(), /→ 5\. Chat about this instead/);
});

test("an empty prompt: ↑ gives the keys back", async () => {
  const f = instance();
  withEditor(f, "");
  await ask(f);
  await f.type([...TO_LAST, DOWN]);
  const [up] = await f.type([UP]);
  assert.deepEqual(up, { consume: true });
  assert.match(f.screen(), /→ 5\. Chat about this instead/);
});

test("a click on the panel gives it the keys back", async () => {
  const f = instance();
  withEditor(f);
  await ask(f);
  await f.type([...TO_LAST, DOWN]);
  assert.match(f.screen(), /› 5\. Chat about this instead/, "in the prompt");
  const row = f
    .screen()
    .split("\n")
    .findIndex((/** @type {string} */ l) => l.includes("2. Disk"));
  assert.deepEqual(f.clickPanel(row), { handled: true, focus: true });
  assert.match(f.screen(), /→ 2\. Disk/, "the keys are back, on the row clicked");
  assert.deepEqual(await f.type(["1"]), [{ consume: true }], "the panel has the keys again");
});
