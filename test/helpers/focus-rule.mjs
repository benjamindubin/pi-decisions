// Where the open panel's keys are, checked in every state against every event, and over random sequences of events.
// In Pi's fullscreen mode the keys follow Pi's focus: the panel acts on keys only while Pi's focus is on its current
// widget. A character that is no panel key goes to Pi's prompt, with the focus, and leaves the panel open. The panel takes Pi's
// focus only from Pi's prompt or when the person acts on the panel, gives it back only to Pi's prompt, and never leaves
// it on a widget it no longer uses or on a dialog that has closed. A widget made again keeps the keys where they were.
// Each opening makes a new focus machine, so the states include panels opened and brought back while a dialog holds
// Pi's focus, which never saw Pi's prompt with the focus, and dialogs that close while the panel holds it.
//
// test/unit/focus-rule.test.mjs runs every state against every event, and the test/unit/focus-rule-random-*.test.mjs
// files share the random sequences, so the test runner runs them side by side.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { REGION, STORAGE } from "./fixtures.mjs";
import { instance } from "./pi-session.mjs";

const DOWN = "\x1b[B";
const UP = "\x1b[A";
const ESC = "\x1b[27u";
const CTRL_C = "\x03";
const OPTION_D = "\x1b[100;3u";
const tick = () => new Promise((r) => setImmediate(r));
async function ticks(n = 4) {
  for (let i = 0; i < n; i++) await tick();
}
let calls = 0;

/** A fresh session with Pi's editor focused. @returns {any} */
function start() {
  /** @type {any} */
  const f = instance();
  f.ctx.ui.getEditorText = () => "";
  f.ctx.ui.pasteToEditor = () => {};
  return f;
}

const onScreen = (/** @type {any} */ f) => /╭─DECISION/.test(f.screen());
/** The panel draws itself without the keys: its key row says how to come back. */
const drawnWithoutKeys = (/** @type {any} */ f) => /↑ back to the panel/.test(f.screen());

/**
 * Each event a person, Pi or another package makes; `when` says whether it can happen now.
 * @type {Record<string, { run: (f: any) => void, when?: (f: any) => boolean }>}
 */
const EVENTS = {
  "↓ from the last row": {
    run: (/** @type {any} */ f) => {
      for (let i = 0; i < 7; i++) f.send(DOWN);
    },
  },
  "↑ from a one-line prompt": { run: (/** @type {any} */ f) => f.send(UP) },
  "a left press on the prompt": { run: (/** @type {any} */ f) => f.clickPrompt() },
  "a left press on the panel": { run: (/** @type {any} */ f) => f.clickPanel(0), when: onScreen },
  "a left press on the conversation": { run: (/** @type {any} */ f) => f.clickConversation() },
  "a left press on the open dialog": { run: (/** @type {any} */ f) => f.dialog.press(), when: (f) => f.dialog.open },
  "an overlay dialog opens": { run: (/** @type {any} */ f) => f.dialog.show("overlay"), when: (f) => !f.dialog.open },
  "a dialog in the prompt's place opens": {
    run: (/** @type {any} */ f) => f.dialog.show("editor"),
    when: (f) => !f.dialog.open,
  },
  "the dialog closes": { run: (/** @type {any} */ f) => f.dialog.close(), when: (f) => f.dialog.open },
  "a character typed": { run: (/** @type {any} */ f) => f.send("q") },
  "the widget made again": { run: (/** @type {any} */ f) => f.remount(), when: onScreen },
  Enter: { run: (/** @type {any} */ f) => f.send("\r") },
  Escape: { run: (/** @type {any} */ f) => f.send(ESC) },
  "Option+D": { run: (/** @type {any} */ f) => f.send(OPTION_D) },
  // The panel leaves Ctrl+C to Pi, which gives it to the component with its focus.
  "Ctrl+C": {
    run: (/** @type {any} */ f) => {
      if (f.send(CTRL_C) === undefined) f.tui.getFocusedComponent()?.handleInput?.(CTRL_C);
    },
  },
  "another question asked": {
    run: (/** @type {any} */ f) => {
      void f.tools
        .get("decision_ask")
        .execute(`focus-${++calls}`, { questions: [REGION] }, undefined, undefined, f.ctx);
    },
  },
};
/** Events by which the person acts on the panel, and so may take Pi's focus from another component. */
const ON_PANEL = new Set(["a left press on the panel", "Option+D"]);

/** What can be seen, and Pi's focus, before an event. */
function look(/** @type {any} */ f) {
  return {
    promptShown: !(f.dialog.open && f.dialog.kind === "editor"),
    editorInput: f.editor.input.length,
    focus: f.tui.getFocusedComponent(),
    widget: f.widget(),
    onScreen: onScreen(f),
    keys: onScreen(f) && f.tui.getFocusedComponent() === f.widget(),
    screen: f.screen(),
    typing: /Answer: .*▏/.test(f.screen()),
  };
}

/** The rule's properties, after `event` moved the session from `before`. */
function check(
  /** @type {any} */ f,
  /** @type {string} */ event,
  /** @type {any} */ before,
  /** @type {string} */ path,
) {
  const now = look(f);
  const where = `${path}\n${f.screen()}`;
  // The panel draws itself with the keys exactly while Pi's focus is on its current widget.
  if (now.onScreen) assert.equal(!drawnWithoutKeys(f), now.focus === now.widget, `keys drawn where they are: ${where}`);
  // Pi's focus never stays on a widget the panel no longer uses.
  for (const old of f.widgetsMade()) {
    if (old !== now.widget || !now.onScreen) assert.notEqual(now.focus, old, `focus on an unused widget: ${where}`);
  }
  // With no panel on screen, Pi's focus is on Pi's prompt or on the dialog that took it.
  if (!now.onScreen) assert.ok(now.focus === f.editor || now.focus === f.dialog.component, `focus lost: ${where}`);
  // Pi's focus is never on a dialog that has closed.
  if (now.focus === f.dialog.component) assert.ok(f.dialog.open, `focus on a closed dialog: ${where}`);
  // Where the panel gives the keys back is Pi's prompt whenever it is on screen: ↓ from the last row, the panel's end,
  // and Ctrl+C, which the panel's widget passes on.
  const fromPanel = before.keys && now.promptShown;
  if (fromPanel && event === "↓ from the last row") assert.equal(now.focus, f.editor, `↓ not to the prompt: ${where}`);
  if (
    fromPanel &&
    before.onScreen &&
    (!now.onScreen || now.widget !== before.widget) &&
    event !== "another question asked"
  )
    assert.ok(now.focus === f.editor || now.focus === now.widget, `the panel's end not to the prompt: ${where}`);
  if (fromPanel && event === "Ctrl+C")
    assert.equal(f.editor.input.length, before.editorInput + 1, `Ctrl+C did not reach the prompt: ${where}`);
  // The panel takes Pi's focus from another component only when the person acts on the panel, or when that component
  // gives it back, as an overlay that closes gives its focus to what had it when it opened.
  const fromOther = before.focus !== f.editor && before.focus !== before.widget && before.focus !== undefined;
  const givenBack = event === "the dialog closes" && f.dialog.kind === "overlay";
  if (fromOther && !ON_PANEL.has(event) && !givenBack)
    assert.notEqual(now.focus, now.widget, `focus taken from a dialog: ${where}`);
  // A character never closes the panel. Typed while the panel has the keys, it moves them to the prompt, except in the
  // panel's own text field.
  if (event === "a character typed" && before.onScreen) {
    assert.ok(now.onScreen && now.widget === before.widget, `a character closed the panel: ${where}`);
    if (fromPanel && !before.typing) assert.equal(now.focus, f.editor, `the keys did not follow the text: ${where}`);
  }
  // A widget made again keeps the keys where they were and draws the same.
  if (event === "the widget made again") {
    assert.equal(now.keys, before.keys, `the keys moved on a remount: ${where}`);
    assert.equal(now.screen, before.screen, `the panel changed on a remount: ${where}`);
  }
}

/** Opens the storage question's panel. */
async function opened() {
  const f = start();
  void f.tools.get("decision_ask").execute(`focus-${++calls}`, { questions: [STORAGE] }, undefined, undefined, f.ctx);
  await ticks(6);
  assert.ok(onScreen(f));
  return f;
}

/** Runs one event, waits for Pi and the panel to settle, then checks the properties. */
async function step(/** @type {any} */ f, /** @type {string} */ name, /** @type {string} */ path) {
  const before = look(f);
  EVENTS[/** @type {keyof typeof EVENTS} */ (name)].run(f);
  await ticks();
  check(f, name, before, path);
}

/** The states, each reached from an open panel by a short path of events. */
const STATES = {
  "panel on screen, keys on the panel": [],
  "panel on screen, keys in the prompt by ↓": ["↓ from the last row"],
  "panel on screen, keys in the prompt by a press": ["a left press on the prompt"],
  "panel on screen, an overlay dialog has the keys": ["an overlay dialog opens"],
  "panel on screen, a dialog in the prompt's place has the keys": ["a dialog in the prompt's place opens"],
  "panel on screen, keys in the prompt, then an overlay dialog": [
    "a left press on the prompt",
    "an overlay dialog opens",
  ],
  "panel on screen, the widget made again": ["the widget made again"],
  "panel on screen, a message begun in the prompt": ["↓ from the last row", "a character typed"],
  "panel on screen, a message begun from the panel": ["a character typed"],
  "panel set aside, a dialog open": ["Escape", "an overlay dialog opens"],
  "panel answered": ["Enter"],
  "panel set aside with Escape": ["Escape"],
  "panel answered while an overlay dialog was open": ["an overlay dialog opens", "a left press on the panel", "Enter"],
  "panel brought back while an overlay dialog has the keys": ["Escape", "an overlay dialog opens", "Option+D"],
  "panel brought back over an overlay dialog, which then closes": [
    "Escape",
    "an overlay dialog opens",
    "Option+D",
    "the dialog closes",
  ],
  "panel opened while an overlay dialog has the keys": ["Enter", "an overlay dialog opens", "another question asked"],
  "panel opened under an overlay dialog, pressed, then the dialog closes": [
    "Enter",
    "an overlay dialog opens",
    "another question asked",
    "a left press on the panel",
    "the dialog closes",
  ],
  "panel opened while a dialog in the prompt's place has the keys, then pressed": [
    "Enter",
    "a dialog in the prompt's place opens",
    "another question asked",
    "a left press on the panel",
  ],
};

/** Every state against every event: test/unit/focus-rule.test.mjs. */
export function gridTests() {
  for (const [state, path] of Object.entries(STATES)) {
    for (const event of Object.keys(EVENTS)) {
      test(`${state} × ${event}`, async () => {
        const f = await opened();
        for (const p of path) await step(f, p, `${state}: ${p}`);
        const e = EVENTS[/** @type {keyof typeof EVENTS} */ (event)];
        if (e.when && !e.when(f)) return;
        await step(f, event, `${state} × ${event}`);
        f.stop();
      });
    }
  }
}

/** A small seeded random number generator, so a failing sequence can be run again. */
function random(/** @type {number} */ seed) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

const SEQUENCES = 2000;
const LENGTH = 10;
/** How many files share the random sequences, each running a run of SEQUENCES / PARTS of them in order. */
export const PARTS = 4;

/**
 * One part of the random sequences, test/unit/focus-rule-random-`part`.test.mjs. Sequence n always starts from the same
 * state with the same seed, so the parts together run the same sequences as one test would.
 * @param {number} part from 1 to PARTS
 */
export function randomSequences(part) {
  assert.ok(Number.isInteger(part) && part >= 1 && part <= PARTS, `part ${part} is not one of 1 to ${PARTS}`);
  // A file left out would leave its sequences unrun.
  for (let n = 1; n <= PARTS; n++) {
    const file = new URL(`../unit/focus-rule-random-${n}.test.mjs`, import.meta.url);
    assert.ok(existsSync(file), `${fileURLToPath(file)} runs part ${n} of ${PARTS} of the random sequences`);
  }
  const first = ((part - 1) * SEQUENCES) / PARTS;
  const last = (part * SEQUENCES) / PARTS;
  test(`random sequences ${first + 1} to ${last} of ${SEQUENCES}, of ${LENGTH} events each, each from one of the states, keep every property`, {
    timeout: 300_000,
  }, async () => {
    const names = Object.keys(EVENTS);
    const starts = Object.entries(STATES);
    for (let n = first; n < last; n++) {
      const next = random(n + 1);
      const f = await opened();
      // Each sequence starts in one of the states, in turn, so openings and bring-backs under a dialog start many.
      const [state, way] = starts[n % starts.length];
      for (const p of way) await step(f, p, `sequence ${n + 1} from ${state}: ${p}`);
      /** @type {string[]} */
      const path = [state];
      for (let i = 0; i < LENGTH; i++) {
        const can = names.filter((name) => {
          const e = EVENTS[/** @type {keyof typeof EVENTS} */ (name)];
          return !e.when || e.when(f);
        });
        const name = can[Math.floor(next() * can.length)];
        path.push(name);
        await step(f, name, `sequence ${n + 1}: ${path.join(" → ")}`);
      }
      f.stop();
    }
  });
}
