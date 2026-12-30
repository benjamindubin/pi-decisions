// A terminal that speaks the Kitty keyboard protocol with event types (Pi asks for flags 7, and VS Code's terminal
// grants them) sends two reports for one key press: the press, then the release, such as "\x1b[B" and then
// "\x1b[1;1:3B" for Down. Both match "down" in matchesKey, so a panel that read both moved two rows. The panel acts
// on the press and repeats only, for every key it reads, as Pi's own components do (pi-tui drops releases unless a
// component asks for them).
import assert from "node:assert/strict";
import { test } from "node:test";
import { STORAGE } from "../helpers/fixtures.mjs";
import { instance, session, settle } from "../helpers/pi-session.mjs";

// One press of each key, as the terminal sends it with flags 7: the press, then its release.
const DOWN = ["\x1b[B", "\x1b[1;1:3B"];
const UP = ["\x1b[A", "\x1b[1;1:3A"];
const ENTER = ["\r", "\x1b[13;1:3u"];
const ESC = ["\x1b[27u", "\x1b[27;1:3u"];
const L = ["l", "\x1b[108;1:3u"];
const ALT_D = ["\x1b[100;3u", "\x1b[100;3:3u"];

const ask = (/** @type {any} */ f) =>
  f.tools.get("decision_ask").execute("release-1", { questions: [STORAGE] }, undefined, undefined, f.ctx);
const selected = (/** @type {any} */ f) => /→ (\d)\./.exec(f.screen())?.[1];

test("one press of Down, sent as a press and a release, moves the selection one row", async () => {
  const f = instance();
  await ask(f);
  await f.type([]);
  assert.equal(selected(f), "1");
  const said = await f.type(DOWN);
  assert.equal(selected(f), "2", "one row, not two");
  assert.deepEqual(
    said,
    [{ consume: true }, { consume: true }],
    "the release is the panel's too: it never reaches the editor",
  );
  await f.type(UP);
  assert.equal(selected(f), "1");
});

test("a repeat, sent while the key is held, moves one row each", async () => {
  const f = instance();
  await ask(f);
  await f.type(["\x1b[B", "\x1b[1;1:2B", "\x1b[1;1:3B"]);
  assert.equal(selected(f), "3", "the press and one repeat: two rows");
});

test("Enter, Esc and a letter typed in the prompt act once for one press", async () => {
  const f = instance(session());
  await ask(f);
  // Down to "Type your own answer", Enter starts typing; the release of Enter must not end it.
  await f.type([...DOWN, ...DOWN, ...ENTER]);
  assert.match(f.screen(), /Answer: ▏/, "still typing after Enter's release");
  // Esc sets the panel aside with the word typed; its release is the panel's too, so Pi never sees it.
  await f.type(["x", "\x1b[120;1:3u"]);
  assert.deepEqual(await f.type([...ESC]), [{ consume: true }, { consume: true }]);
  await settle();
  assert.match(f.screen(), /(Option|Alt)\+D to answer/, "set aside once");
  for (const data of ALT_D) f.send(data);
  await settle();
  assert.match(f.screen(), /Answer: x▏/, "brought back once, with the word");
  // ↓ from the last row moves to the prompt, where L and its release are the editor's; Alt+D moves back once, and its
  // release does nothing more.
  await f.type([...DOWN, ...DOWN, ...DOWN]);
  assert.deepEqual(await f.type([...L]), [undefined, undefined]);
  assert.match(f.screen(), /↑ back to the panel/);
  for (const data of ALT_D) f.send(data);
  await settle();
  assert.match(f.screen(), /→ 5\. Chat about this instead/, "the panel has the keys again");
});
