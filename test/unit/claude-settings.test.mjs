// The change setup makes to Claude Code's settings file, as text: it adds exactly two hook groups, leaves every other
// byte alone, and records what a revert needs. These tests compare whole files; the table in
// setup-claude-revert.test.mjs runs every state through setup itself.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  changeOf,
  HOOK_MARK,
  hookCommand,
  hookProblems,
  plannedChange,
  revertText,
} from "../../lib/claude-settings.mjs";

const NODE = "/usr/local/bin/node";
const SCRIPT = "/opt/pi decisions/lib/claude-hook.mjs";
const ORIGINAL =
  '{\n  "model": "example",\n  "hooks": {\n    "Stop": [\n      { "hooks": [{ "type": "command", "command": "say done" }] }\n    ]\n  },\n  "env": {"A": "\\u00e9"}\n}\n';

test("the hook command quotes its paths and ends with the package's name for a person to read", () => {
  assert.equal(
    hookCommand(NODE, SCRIPT, "stop"),
    `'/usr/local/bin/node' '/opt/pi decisions/lib/claude-hook.mjs' stop ${HOOK_MARK}`,
  );
});

test("the planned change adds exactly the two recorded groups and changes no other key", () => {
  const change = plannedChange("/x/settings.json", ORIGINAL, NODE, SCRIPT);
  const before = JSON.parse(ORIGINAL);
  const after = JSON.parse(/** @type {string} */ (change.written));
  const { hooks: _a, ...restAfter } = after;
  const { hooks: _b, ...restBefore } = before;
  assert.deepEqual(restAfter, restBefore);
  assert.deepEqual(after.hooks.Stop[0], before.hooks.Stop[0], "the person's own hook stays first and unchanged");
  assert.deepEqual(after.hooks.Stop[1], change.entries[1].group);
  assert.deepEqual(after.hooks.UserPromptSubmit, [change.entries[0].group]);
  assert.ok(String(change.written).startsWith('{\n  "model": "example",'), "earlier bytes kept");
  assert.equal(change.before, ORIGINAL);
  assert.deepEqual(change.hadEvents, ["Stop"]);
  assert.equal(change.hadHooks, true);
});

test("a revert of the untouched file gives back the earlier bytes; of a file that had none, removes it", () => {
  const change = plannedChange("/x/settings.json", ORIGINAL, NODE, SCRIPT);
  assert.deepEqual(revertText(String(change.written), change), { text: ORIGINAL, left: [], gone: [] });
  const fresh = plannedChange("/x/settings.json", undefined, NODE, SCRIPT);
  assert.equal(revertText(String(fresh.written), fresh).text, null);
});

test("a revert after another edit removes only the recorded groups, by text edits, keeping the person's bytes", () => {
  const change = plannedChange("/x/settings.json", ORIGINAL, NODE, SCRIPT);
  const edited = String(change.written).replace('"model": "example"', '"model":   "other"');
  const result = revertText(edited, change);
  assert.equal(result.text, ORIGINAL.replace('"model": "example"', '"model":   "other"'));
});

test("a recorded group not present exactly stays and is reported while something may be it; one deleted is reported as gone", () => {
  const change = plannedChange("/x/settings.json", ORIGINAL, NODE, SCRIPT);
  const noComment = String(change.written).replace(` user-prompt-submit ${HOOK_MARK}`, " user-prompt-submit");
  const result = revertText(noComment, change);
  assert.equal(result.left.length, 1);
  assert.equal(result.left[0].entry.event, "UserPromptSubmit");
  assert.match(String(result.text), /user-prompt-submit"/);
  assert.doesNotMatch(String(result.text), / stop # pi-decisions/);
  const settings = JSON.parse(String(change.written));
  settings.hooks.Stop.pop();
  const deleted = revertText(JSON.stringify(settings), change);
  assert.deepEqual(
    deleted.gone.map((e) => e.event),
    ["Stop"],
  );
  assert.deepEqual(deleted.left, []);
});

test("the check names each recorded group that is missing or changed", () => {
  const change = plannedChange("/x/settings.json", ORIGINAL, NODE, SCRIPT);
  assert.deepEqual(hookProblems(JSON.parse(String(change.written)), change), []);
  const problems = hookProblems(JSON.parse(ORIGINAL), change);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /no UserPromptSubmit hook/);
});

test("a settings file setup creates is indented by two spaces", () => {
  const written = String(plannedChange("/x/settings.json", undefined, NODE, SCRIPT).written);
  assert.equal(written, `${JSON.stringify(JSON.parse(written), null, 2)}\n`);
});

test("a settings file that is not an object is refused by name", () => {
  for (const [text, kind] of [
    ["null", "null"],
    ["[]", "a list"],
    ['"x"', "a string"],
    ["7", "a number"],
  ])
    assert.throws(() => plannedChange("/x/settings.json", text, NODE, SCRIPT), {
      name: "Error",
      message: `Claude Code's settings file /x/settings.json holds ${kind}, not a JSON object, so setup cannot add its hooks. It was left as it was`,
    });
});

test("a revert leaves alone a file setup created that now holds something other than an object", () => {
  const change = plannedChange("/x/settings.json", undefined, NODE, SCRIPT);
  for (const text of ["null\n", "[]\n"]) assert.equal(revertText(text, change).text, text);
});

test("a byte order mark at the start of the file is kept, and none stands unseen in the source", () => {
  const change = plannedChange("/x/settings.json", `\uFEFF${ORIGINAL}`, NODE, SCRIPT);
  assert.ok(change.written?.startsWith('\uFEFF{\n  "model"'));
  const source = readFileSync(new URL("../../lib/claude-settings.mjs", import.meta.url), "utf8");
  assert.equal(source.includes("\uFEFF"), false);
});

test("a recorded change is accepted whole, and refused when one of its parts is missing or of another kind", () => {
  const written = plannedChange("/s.json", '{"model":"mine"}', NODE, "/hook.mjs");
  const made = plannedChange("/s.json", undefined, NODE, "/hook.mjs");
  // As it stays recorded after a revert that left an edited hook.
  const left = { ...written, written: null, entries: written.entries.slice(1) };
  for (const whole of [written, made, left]) assert.equal(changeOf(whole), whole);
  for (const key of Object.keys(written)) {
    assert.equal(changeOf({ ...written, [key]: undefined }), null, `without ${key}`);
    assert.equal(changeOf({ ...written, [key]: 7 }), null, `${key} is a number`);
  }
  assert.equal(changeOf({ ...written, hadFile: false }), null, "earlier text of a file that was not there");
  assert.equal(changeOf({ ...made, hadFile: true }), null, "no earlier text of a file that was there");
  assert.equal(
    changeOf({ ...written, entries: [{ group: written.entries[0].group }] }),
    null,
    "an entry without its event",
  );
  assert.equal(changeOf({ ...written, path: "" }), null, "no path");
  assert.equal(changeOf({ ...written, entries: [] }), null, "no entries");
  assert.equal(changeOf({ ...written, hadEvents: [7] }), null, "an event that is a number");
  for (const before of ["{not json", "[]", "null"]) assert.equal(changeOf({ ...written, before }), null, before);
  const marked = plannedChange("/s.json", '\uFEFF{"model":"mine"}', NODE, "/hook.mjs");
  assert.equal(changeOf(marked), marked, "earlier text with a byte order mark");
});
