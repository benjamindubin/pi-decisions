// The agent never files a decision on its own: code files every record. This test reads every text the package gives a
// model, in Pi and in Claude Code, and fails on any instruction to file, save, record or capture a decision, or to use
// a tool that does. The texts: each tool's description, prompt guidelines and parameter descriptions as the extension
// registers them; the prompt files in prompts/, the note a Claude Code command file ends with among them; and every
// string in the files that build what a model reads (the extension, the agent texts, the Claude Code hook and its command
// files), since messages to a model are built from them.
//
// One tool is allowed by name: decision_interpret, which adds the agent's marked reading to a record already filed and
// never files one. The test fails if any other text asks for filing, or if the list names a tool that no longer exists.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import load from "../../extensions/decisions.ts";
import { bus, emptySession } from "../helpers/fixtures.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (/** @type {string} */ file) => readFileSync(join(repo, file), "utf8");

/** Tools whose own texts may ask the agent to file, with the reason they are kept. */
const KNOWN = new Map([["decision_interpret", "adds a marked reading to a record already filed and never files one"]]);

/** The files whose strings build text a model reads. */
const SOURCES = ["extensions/decisions.ts", "lib/agent-text.mjs", "lib/claude-hook.mjs", "lib/claude-commands.mjs"];

/**
 * Whether a text asks a model to file, save, record or capture a decision, or to use the tool that does.
 * @param {string} text
 */
export function asksToFile(text) {
  const sentences = text.split(/(?<=[.!?;:])\s+|\n+/);
  return sentences.some(
    (s) =>
      /^\s*(please\s+)?(file|save|record|capture|log|write down)\b(?!\s+nothing)[^.]*\b(decision|answer|person's words|owner's words|choice|ruling)/i.test(
        s,
      ) ||
      /\b(you|the agent|the model)\s+(should|must|can|may|need to|have to)\s+(file|save|record|capture|log)\b/i.test(
        s,
      ) ||
      /\b(use|call|run)\s+(the\s+)?decision_capture\b/i.test(s),
  );
}

/** Every string literal in a source file: double-quoted, and template text between its placeholders. @param {string} code */
function literals(code) {
  const out = [];
  for (const m of code.matchAll(/"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)) {
    const text = (m[1] ?? m[2] ?? "").replace(/\$\{[^}]*\}/g, " ");
    if (/[a-z]{3,}\s+[a-z]{2,}/i.test(text)) out.push(text.replace(/\\n/g, "\n"));
  }
  return out;
}

/** The tools as the extension registers them with a stand-in for Pi. */
function tools() {
  /** @type {any[]} */
  const registered = [];
  /** @type {any} */
  let startSession;
  const pi = new Proxy(
    {
      events: bus(),
      registerTool: (/** @type {any} */ tool) => registered.push(tool),
      getAllTools: () => [],
      getActiveTools: () => [],
      on: (/** @type {string} */ name, /** @type {any} */ handler) => {
        if (name === "session_start") startSession = handler;
      },
    },
    { get: (target, key) => (key in target ? target[/** @type {keyof typeof target} */ (key)] : () => {}) },
  );
  load(/** @type {any} */ (pi));
  startSession({}, emptySession());
  return registered;
}

test("the check finds an instruction to file, in each way it can be written, and passes plain statements", () => {
  for (const planted of [
    "File each decision the person makes.",
    "Record the person's words as a decision record.",
    "When the person decides something, call decision_capture with its entry id.",
    "You should save the answer.",
    "Note this. Please capture the owner's words.",
  ])
    assert.equal(asksToFile(planted), true, planted);
  for (const plain of [
    "Being filed as dec-abc. You do not need to file it.",
    "File nothing; act on the decision only when their answer arrives as a message.",
    "The person filed a decision with /decide, in their words.",
    "Each answer arrives later as a message, and is filed as a decision record.",
  ])
    assert.equal(asksToFile(plain), false, plain);
});

test("the agent's tools ask, close settled forms and add a reading to an existing record", () => {
  assert.deepEqual(
    tools()
      .map((t) => t.name)
      .sort(),
    ["decision_ask", "decision_close", "decision_interpret"],
  );
});

test("decision_ask asks the agent to name the project only when the question belongs to one", () => {
  const ask = tools().find((tool) => tool.name === "decision_ask");
  assert.match(ask.promptGuidelines.join("\n"), /when a question belongs to a project[^\n]*project\./i);
});

test("no tool asks the agent to file a decision, beyond the tools listed as known", () => {
  const registered = tools();
  const names = registered.map((t) => t.name);
  for (const name of KNOWN.keys()) assert.ok(names.includes(name), `${name}, listed as known, is still registered`);
  for (const tool of registered) {
    if (KNOWN.has(tool.name)) continue;
    const texts = [
      tool.description,
      ...(tool.promptGuidelines ?? []),
      tool.promptSnippet,
      JSON.stringify(tool.parameters),
    ];
    for (const text of texts.filter(Boolean)) assert.equal(asksToFile(String(text)), false, `${tool.name}: ${text}`);
  }
});

test("no prompt file and no string a model message is built from asks the agent to file a decision", () => {
  const known = registeredKnownTexts();
  const prompts = readdirSync(join(repo, "prompts"));
  assert.ok(prompts.includes("claude-command-note.txt"));
  for (const name of prompts) {
    const text = read(join("prompts", name));
    assert.equal(asksToFile(text), false, `prompts/${name}`);
  }
  for (const file of SOURCES)
    for (const text of literals(read(file))) {
      if (known.has(text)) continue;
      assert.equal(asksToFile(text), false, `${file}: ${text}`);
    }
});

/** The texts of the tools listed as known, exactly as registered, which the source scan passes over. */
function registeredKnownTexts() {
  const texts = new Set();
  for (const tool of tools().filter((t) => KNOWN.has(t.name))) {
    texts.add(tool.description);
    texts.add(tool.label);
    for (const g of tool.promptGuidelines ?? []) texts.add(g);
  }
  return texts;
}
