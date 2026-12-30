// With the Kitty keyboard protocol or xterm's modifyOtherKeys, a terminal can send a printable key as an escape
// sequence: a held key that repeats, a letter with Caps Lock, a digit with Num Lock, a shifted letter. The panel reads
// each as the key it is.
import assert from "node:assert/strict";
import { test } from "node:test";
import { STORAGE } from "../helpers/fixtures.mjs";
import { DOWN, ENTER, instance, settle } from "../helpers/pi-session.mjs";

const ask = (/** @type {any} */ f) =>
  f.tools.get("decision_ask").execute("enc-1", { questions: [STORAGE] }, undefined, undefined, f.ctx);
/** Asks and opens the panel; with `typing`, on the "Type your own answer" field. */
async function panel({ typing = false } = {}) {
  const f = instance();
  await ask(f);
  await f.type(typing ? [DOWN, DOWN, ENTER] : []);
  return f;
}

/** Each sequence with the text it types. */
const PRINTABLE = [
  ["a repeat of a held key", "\x1b[97;1:2u", "a"],
  ["a letter with Caps Lock", "\x1b[97;65u", "a"],
  ["a digit with Num Lock", "\x1b[49;129u", "1"],
  ["a shifted letter", "\x1b[97:65;2u", "A"],
  ["a shifted letter, modifyOtherKeys", "\x1b[27;2;65~", "A"],
  ["a letter with Caps Lock, modifyOtherKeys", "\x1b[27;65;97~", "a"],
  ["a digit with Num Lock, modifyOtherKeys", "\x1b[27;129;49~", "1"],
];

for (const [name, sequence, text] of PRINTABLE) {
  test(`${name} is typed into the typed answer and into a note`, async () => {
    const f = await panel({ typing: true });
    await f.type([sequence]);
    assert.ok(f.screen().includes(`Answer: ${text}▏`), f.screen());
    await f.type(["\t", sequence]);
    assert.ok(f.screen().includes(`Note: ${text}▏`), f.screen());
    f.stop();
  });
}

for (const [name, sequence] of [
  ["Kitty with Num Lock", "\x1b[50;129u"],
  ["a held Kitty key", "\x1b[50;1:2u"],
  ["modifyOtherKeys with Num Lock", "\x1b[27;129;50~"],
]) {
  test(`a digit sent as ${name} picks its option`, async () => {
    const f = await panel();
    await f.type([sequence]);
    await settle();
    assert.match(f.screen(), /→ 2\. /);
    f.stop();
  });
}

for (const [name, sequence] of [
  ["Kitty", "\x1b[32;2u"],
  ["modifyOtherKeys", "\x1b[27;2;32~"],
]) {
  test(`a shifted space sent by ${name} is a space`, async () => {
    const f = await panel({ typing: true });
    await f.type(["a", sequence, "b"]);
    assert.ok(f.screen().includes("Answer: a b▏"), f.screen());
    f.stop();
  });
}

test("a release, a control key and an alt key type nothing, and a paste stays whole", async () => {
  const f = await panel({ typing: true });
  await f.type(["x"]);
  await f.type(["\x1b[97;1:3u", "\x1b[97;5u", "\x1b[97;3u", "\x1b[27;5;97~", "\x1b[27;3;97~"]);
  assert.ok(f.screen().includes("Answer: x▏"), f.screen());
  await f.type(["\x1b[200~[97;65u\x1b[201~"]);
  assert.ok(f.screen().includes("Answer: x[97;65u▏"), f.screen());
  f.stop();
});

test("a letter sent by modifyOtherKeys while choosing goes to Pi's prompt, and the keys with it", async () => {
  const f = await panel();
  assert.deepEqual(await f.type(["\x1b[27;2;65~"]), [undefined]);
  assert.match(f.screen(), /↑ back to the panel/);
  f.stop();
});

for (const [name, sequence] of [
  ["Shift+Backspace sent by Kitty", "\x1b[127;2u"],
  ["Shift+Backspace sent by modifyOtherKeys", "\x1b[27;2;127~"],
  ["a control character sent by Kitty", "\x1b[155;2u"],
  ["a control character sent by modifyOtherKeys", "\x1b[27;2;155~"],
])
  test(`${name} in Pi's prompt leaves the panel open`, async () => {
    const f = await panel();
    await f.type([DOWN, DOWN, DOWN, DOWN, DOWN, sequence]);
    await settle();
    assert.doesNotMatch(f.screen(), /(Option|Alt)\+D to answer/);
    f.stop();
  });
