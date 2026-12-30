// Text pasted or typed for the prompt never acts as the panel's keys. A bracketed paste goes to the typed-answer field
// while one takes text, and otherwise to Pi's prompt. Pi's input buffer hands an unbracketed paste to the panel one
// character per call, all in one turn of the event loop; text that arrives that way, more than one character at once,
// is text for the prompt too. A key pressed on its own arrives alone and acts as a key.
import assert from "node:assert/strict";
import { test } from "node:test";
import { STORAGE } from "../helpers/fixtures.mjs";
import { DOWN, ENTER, instance, settle } from "../helpers/pi-session.mjs";

const PROMPT = "Call the view_context tool once";
const ask = (/** @type {any} */ f) =>
  f.tools.get("decision_ask").execute("paste-1", { questions: [STORAGE] }, undefined, undefined, f.ctx);

/** A stand-in for Pi's editor: what the panel left to it, and what it was given through pasteToEditor. */
function withEditor(/** @type {any} */ f) {
  /** @type {string[]} */
  const editor = [];
  f.ctx.ui.pasteToEditor = (/** @type {string} */ text) => editor.push(text);
  return editor;
}

test("a bracketed paste while choosing goes to Pi's prompt and changes nothing in the panel", async () => {
  const f = instance();
  const editor = withEditor(f);
  await ask(f);
  await f.type([]);
  const [said] = await f.type([`\x1b[200~${PROMPT}\x1b[201~`]);
  await settle();
  assert.equal(said, undefined, "not consumed: Pi's editor takes the paste");
  assert.match(f.screen(), /› 1\. Memory/, "the panel is open on its row, and the keys followed the paste");
  assert.deepEqual(editor, []);
});

test("an unbracketed paste while choosing, one character at a time in one turn, goes to Pi's prompt", async () => {
  const f = instance();
  const editor = withEditor(f);
  await ask(f);
  await f.type([]);
  const said = await f.type([...PROMPT]);
  await settle();
  assert.ok(
    said.every((r) => r === undefined),
    "Pi's editor takes each character",
  );
  assert.match(f.screen(), /› 1\. Memory/);
  assert.deepEqual(editor, []);
});

test("a key pressed on its own still acts as a key", async () => {
  const f = instance();
  withEditor(f);
  await ask(f);
  await f.type(["2"]);
  await settle();
  assert.match(f.screen(), /→ 2\. Disk/);
});

test("a bracketed paste while typing an answer goes into the answer", async () => {
  const f = instance();
  withEditor(f);
  await ask(f);
  await f.type([DOWN, DOWN, ENTER]);
  await f.type(["\x1b[200~use disk\x1b[201~"]);
  await settle();
  assert.match(f.screen(), /Answer: use disk▏/);
});
