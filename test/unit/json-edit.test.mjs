// The settings editor changes only the keys and items it is told to, and leaves every other byte alone.
import assert from "node:assert/strict";
import { test } from "node:test";
import { appendItem, nodeAt, parseSpans, removeAt, removeKey, setKey } from "../../lib/json-edit.mjs";

const ORIGINAL = '{\n    "model": "x",\n    "perm": {"allow": ["a",  "b"]},\n    "esc": "\\u00e9"\n}\n';

test("adding keys and items, then taking them out, gives back the exact text", () => {
  let text = setKey(ORIGINAL, [], "otherKey", "/m");
  text = setKey(text, [], "hooks", {});
  text = setKey(text, ["hooks"], "Stop", []);
  text = appendItem(text, ["hooks", "Stop"], { hooks: [{ type: "command", command: "c" }] });
  assert.ok(
    text.startsWith('{\n    "model": "x",\n    "perm": {"allow": ["a",  "b"]},\n    "esc": "\\u00e9",\n    "otherKey"'),
  );
  assert.deepEqual(JSON.parse(text).hooks.Stop[0].hooks[0].command, "c");
  text = removeAt(text, /** @type {any} */ (nodeAt(parseSpans(text), ["hooks", "Stop"])), 0);
  text = removeKey(text, ["hooks"], "Stop");
  text = removeKey(text, [], "hooks");
  text = removeKey(text, [], "otherKey");
  assert.equal(text, ORIGINAL);
});

test("a one-line file stays on one line", () => {
  const text = setKey('{"a":1}', [], "b", [1]);
  assert.equal(text, '{"a":1,"b":[1]}');
  assert.equal(removeKey(text, [], "b"), '{"a":1}');
});

test("an edit of text whose root is something else says so", () => {
  assert.throws(() => setKey("[]", [], "a", 1), { message: "the root is not an object" });
  assert.throws(() => appendItem("{}", [], 1), { message: "the root is not an array" });
});
