// A form whose question has no `question` field is refused with a reason, never an exception: the check says the
// question is empty, and decision_ask returns that refusal as text and shows nothing.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import load from "../../extensions/decisions.ts";
import { checkForm } from "../../lib/question.mjs";
import { bus, REGION, STORAGE, tempDir } from "../helpers/fixtures.mjs";

/** STORAGE with its `question` field removed, not set to undefined. */
function withoutQuestion() {
  const { question: _dropped, ...rest } = STORAGE;
  return rest;
}

test("checkForm refuses a question with no question field, alone, in a list, or as null", () => {
  for (const input of [withoutQuestion(), { questions: [withoutQuestion()] }]) {
    const r = checkForm(input);
    assert.equal(r.ok, false);
    assert.match(r.ok ? "" : r.reason, /the question is empty/);
  }
  const listed = checkForm({ questions: [REGION, withoutQuestion()] });
  assert.match(listed.ok ? "" : listed.reason, /^question 2: the question is empty/);
  const nulled = checkForm({ questions: [null] });
  assert.match(nulled.ok ? "" : nulled.reason, /the question is not an object/);
});

test("decision_ask returns the refusal as text for a question with no question field, and opens no panel", async () => {
  const cwd = tempDir();
  process.env.PI_DECISIONS_CONFIG = join(cwd, "no-settings.json");
  const tools = new Map();
  const handlers = new Map();
  let widgets = 0;
  const ui = {
    notify: () => {},
    setStatus: () => {},
    setWidget: (/** @type {any} */ _key, /** @type {any} */ content) => {
      if (content) widgets += 1;
    },
    onTerminalInput: () => () => {},
  };
  const ctx = {
    mode: "tui",
    cwd,
    ui,
    isIdle: () => true,
    model: { provider: "example", id: "model-1" },
    sessionManager: {
      getEntries: () => [],
      getBranch: () => [],
      getSessionId: () => "s-1",
      getSessionFile: () => null,
    },
  };
  const pi = {
    events: bus(),
    on: (/** @type {string} */ name, /** @type {any} */ handler) => handlers.set(name, handler),
    registerTool: (/** @type {any} */ tool) => tools.set(tool.name, tool),
    getAllTools: () => [],
    getActiveTools: () => [],
    registerEntryRenderer: () => {},
    registerCommand: () => {},
    appendEntry: () => {},
    sendMessage: () => {},
  };
  load(/** @type {any} */ (pi));
  handlers.get("session_start")?.({}, ctx);
  const result = await tools
    .get("decision_ask")
    .execute("call-1", { questions: [withoutQuestion()] }, undefined, undefined, ctx);
  assert.match(result.content[0].text, /the question is empty/);
  assert.equal(widgets, 0);
});
