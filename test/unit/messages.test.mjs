// Every text shown to a person is in messages.json, and code asks for it with msg("group", "key"). These tests read the
// code, so a key that is asked for and missing, or kept and never asked for, fails here rather than on a rare path.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { msg } from "../../lib/messages.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const messages = JSON.parse(readFileSync(join(repo, "messages.json"), "utf8"));

/** Every source file that may ask for a message. */
const sources = ["bin", "extensions", "lib", "script"].flatMap((folder) =>
  readdirSync(join(repo, folder))
    .filter((name) => /\.(mjs|ts)$/.test(name) && !name.endsWith(".d.mts") && name !== "messages.mjs")
    .map((name) => join(folder, name)),
);

/** A call's group, then its key: one literal, or a choice between two. */
const CALL = /\bmsg\(\s*"(\w+)",\s*(?:"(\w+)"|[^,()]+\?\s*"(\w+)"\s*:\s*"(\w+)")\s*[,)]/g;

const asked = new Set();
for (const file of sources) {
  const text = readFileSync(join(repo, file), "utf8");
  const calls = [...text.matchAll(CALL)];
  test(`${file} asks for each message by a key written in the call`, () => {
    assert.equal(calls.length, [...text.matchAll(/\bmsg\(/g)].length);
  });
  for (const [, group, ...keys] of calls) for (const key of keys.filter(Boolean)) asked.add(`${group}.${key}`);
}
const kept = new Set(
  Object.entries(messages).flatMap(([group, keys]) => Object.keys(keys).map((k) => `${group}.${k}`)),
);

test("every key the code asks for is in messages.json", () => {
  assert.deepEqual([...asked].filter((key) => !kept.has(key)).sort(), []);
});

test("every key in messages.json is asked for somewhere", () => {
  assert.deepEqual([...kept].filter((key) => !asked.has(key)).sort(), []);
});

/** The text of a call, from its name to the parenthesis that closes it. @param {string} text @param {number} from */
function wholeCall(text, from) {
  let depth = 0;
  for (let i = text.indexOf("(", from); i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")" && --depth === 0) return text.slice(from, i + 1);
  }
  return text.slice(from);
}

/** The placeholders of a template that a call does not name. @param {string} call @param {string} template */
function unnamed(call, template) {
  const named = new Set([...call.matchAll(/[{,]\s*([A-Za-z][A-Za-z0-9]*)\s*(?=[:,}])/g)].map(([, name]) => name));
  return [...template.matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/g)]
    .map(([, name]) => String(name))
    .filter((name) => !named.has(name));
}

test("every call names each placeholder of its message", () => {
  assert.deepEqual(unnamed('msg("a", "b", { id, error: x })', "{id} {error} {path}"), ["path"]);
  const missing = sources.flatMap((file) => {
    const text = readFileSync(join(repo, file), "utf8");
    return [...text.matchAll(CALL)].flatMap(({ index, 1: group = "", 2: one, 3: first, 4: second }) =>
      [one, first, second]
        .filter((key) => key !== undefined)
        .flatMap((key) =>
          unnamed(wholeCall(text, index), messages[group]?.[key] ?? "").map(
            (name) => `${file} ${group}.${key} {${name}}`,
          ),
        ),
    );
  });
  assert.deepEqual(missing, []);
});

test("an unknown group or key is refused", () => {
  assert.throws(() => msg("cli", "nothing"), /no message cli\.nothing/);
  assert.throws(() => msg("nothing", "usage"), /no message nothing\.usage/);
  assert.throws(() => msg("cli", "constructor"), /no message cli\.constructor/);
});

test("a placeholder that the call does not name is refused, and an undefined value is shown", () => {
  assert.throws(() => msg("cli", "usage", { name: "x" }), /no value for \{options\} in cli\.usage/);
  // The panel draws saved entries, and a damaged one must not close it.
  assert.equal(msg("cli", "usage", { name: "x", options: undefined }), "usage: x undefined");
});

test("a value is shown as it is, never read as a placeholder", () => {
  assert.equal(msg("cli", "usage", { name: "{options}", options: "$& {x}" }), "usage: {options} $& {x}");
});

test("every agent text the code asks for is in prompts/agent.json, and every one kept is asked for", () => {
  const texts = Object.keys(JSON.parse(readFileSync(join(repo, "prompts", "agent.json"), "utf8")));
  const calls = sources.flatMap((file) => [
    ...readFileSync(join(repo, file), "utf8").matchAll(
      /(?<!function )\bagentText\(\s*(?:"(\w+)"|[^,()]+\?\s*"(\w+)"\s*:\s*"(\w+)")/g,
    ),
  ]);
  const used = new Set(calls.flatMap(([, ...keys]) => keys.filter(Boolean)));
  assert.deepEqual([...used].sort(), [...texts].sort());
});
