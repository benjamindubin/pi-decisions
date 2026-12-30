// The reopen key's one collision is the documented one: Pi's editor binds alt+d to delete-word-forward, which also has
// alt+delete, and the panel passes alt+d on to the editor whenever no decision is waiting.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { REOPEN_KEY } from "../../extensions/decisions.ts";

// The exact Pi version in the development dependencies, read from its installed files.
const modules = resolve(dirname(new URL(import.meta.url).pathname), "../../node_modules/@earendil-works");
const piDist = join(modules, "pi-coding-agent", "dist");
const tuiDist = join(modules, "pi-tui", "dist");

test("the reopen key collides only with the editor's delete-word-forward, which keeps alt+delete", () => {
  assert.equal(REOPEN_KEY, "alt+d");
  const app = readFileSync(join(piDist, "core", "keybindings.js"), "utf8");
  const tui = readFileSync(join(tuiDist, "keybindings.js"), "utf8");
  assert.equal(app.includes(`"${REOPEN_KEY}"`), false, "no application binding uses it on any platform");
  const owners = [...tui.matchAll(/"([\w.]+)": \{\s*defaultKeys: (\[[^\]]*\]|"[^"]*")/g)]
    .filter((m) => m[2].includes(`"${REOPEN_KEY}"`))
    .map((m) => [m[1], m[2]]);
  assert.deepEqual(
    owners.map(([name]) => name),
    ["tui.editor.deleteWordForward"],
    "the one documented collision",
  );
  assert.match(owners[0][1], /"alt\+delete"/, "delete-word-forward stays on alt+delete");
});

test("the set-aside line names the reopen key as the keyboard shows it: Option+D on a Mac, Alt+D elsewhere", async () => {
  const { reopenKeyLabel } = await import("../../lib/commands.mjs");
  const { asideLine, PLAIN } = await import("../../lib/card.mjs");
  assert.equal(reopenKeyLabel("darwin"), "Option+D");
  assert.equal(reopenKeyLabel("linux"), "Alt+D");
  assert.equal(reopenKeyLabel("win32"), "Alt+D");
  const line = asideLine(PLAIN, "Which storage?", 80)[0];
  assert.ok(line.includes(`${reopenKeyLabel(process.platform)} to answer`), line);
  assert.doesNotMatch(line, /alt\+d/, "never Pi's internal name for the key");
});

test("the set-aside line names every way back: a click on it where clicks reach Pi, /question, and the reopen key", async () => {
  const { reopenKeyLabel } = await import("../../lib/commands.mjs");
  const { asideLine, PLAIN } = await import("../../lib/card.mjs");
  const { visibleWidth } = await import("@earendil-works/pi-tui");
  const key = reopenKeyLabel(process.platform);
  const withClicks = asideLine(PLAIN, "Which storage?", 80, { clicks: true });
  assert.equal(withClicks.length, 1, "one line");
  assert.ok(withClicks[0].includes(`click, /question or ${key} to answer`), withClicks[0]);
  const regular = asideLine(PLAIN, "Which storage?", 80, { clicks: false });
  assert.ok(regular[0].includes(`/question or ${key} to answer`), regular[0]);
  assert.doesNotMatch(regular[0], /click/, "no click where clicks do not reach Pi");
  const long = asideLine(PLAIN, "x".repeat(300), 80, { clicks: true, waiting: 3 });
  assert.equal(long.length, 1);
  assert.equal(visibleWidth(long[0]), 80, "a long question is cut to keep the line within 80 columns");
  assert.ok(long[0].includes(`click, /question or ${key} to answer · 3 more`), long[0]);
});

test("the panel's set-aside line says click in Pi's fullscreen mode and not in regular mode", async () => {
  const { instance, SET_ASIDE, settle } = await import("../helpers/pi-session.mjs");
  const { STORAGE } = await import("../helpers/fixtures.mjs");
  for (const fullscreen of [true, false]) {
    const f = instance(undefined, { fullscreen });
    void f.tools
      .get("decision_ask")
      .execute(`line-${fullscreen}`, { questions: [STORAGE] }, undefined, undefined, f.ctx);
    await f.type(SET_ASIDE);
    await settle();
    assert.equal(/· click, \/question or /.test(f.screen()), fullscreen, f.screen());
    assert.match(f.screen(), /\/question or (Option|Alt)\+D to answer/);
    f.stop();
  }
});
