// A question is matched by the call that asked it, never by its text: a genuine later re-ask of the same words is
// shown again as a new revision, and only a repeat of the same call returns the open form or the recorded answer.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import load from "../../extensions/decisions.ts";
import { Desk } from "../../lib/desk.mjs";
import { checkForm } from "../../lib/question.mjs";
import { bus, STORAGE, tempDir } from "../helpers/fixtures.mjs";

const ENTER = "\r";

/** @param {string | undefined} callId */
function storage(callId) {
  const checked = checkForm({ questions: [STORAGE], project: "example", ...(callId ? { callId } : {}) });
  if (!checked.ok) throw new Error(checked.reason);
  return checked.form;
}

function desk() {
  const cwd = tempDir();
  /** @type {{ form: any, release: (r: any) => void }[]} */
  const shown = [];
  const d = new Desk({
    version: "1.0.0",
    append: () => {},
    backend: () => ({ kind: "cwd" }),
    cwd: () => cwd,
    source: () => ({ harness: "pi", session: "s-1" }),
    show: (f) => new Promise((release) => shown.push({ form: f, release })),
  });
  return { d, shown };
}

/** @param {any} f */
const pickFirst = (f) => ({
  kind: "submitted",
  answers: f.questions.map((/** @type {any} */ q) => ({ kind: "option", answer: q.options[0].label, note: "" })),
});
const tick = () => new Promise((r) => setImmediate(r));

test("the same words asked by two calls are two forms; the same call is one", () => {
  assert.notEqual(storage("call-a").id, storage("call-b").id, "a re-ask by a new call is a new form");
  assert.equal(storage("call-a").id, storage("call-a").id, "a repeat of the same call is the same form");
  assert.notEqual(storage(undefined).id, storage(undefined).id, "with no call identity, equal text never matches");
  assert.equal(storage("call-a").questions[0].id, storage("call-b").questions[0].id, "the question's content id holds");
});

test("a question answered once and asked again by a new call is shown again, as revision 2", async () => {
  const { d, shown } = desk();
  const first = d.ask(storage("call-a"));
  await tick();
  shown[0].release(pickFirst(shown[0].form));
  assert.equal(first.status, "open", "the first ask is new");
  await first.done;
  const again = d.ask(storage("call-b"));
  assert.equal(again.status, "open", "a genuine re-ask is shown, not answered from the earlier answer");
  await tick();
  assert.equal(shown.length, 2);
  assert.equal(shown[0].form.questions[0].revision, 1);
  assert.equal(shown[1].form.questions[0].revision, 2, "the re-ask is the question's next revision");
  assert.equal(d.ask(storage("call-a")).status, "answered-before", "the same call still returns its answer");
});

test("while a question is open, the same words from a new call wait their turn instead of joining it", async () => {
  const { d, shown } = desk();
  const first = d.ask(storage("call-a"));
  const second = d.ask(storage("call-b"));
  assert.equal(second.status, "open", "not a duplicate of the open form");
  assert.equal(d.ask(storage("call-a")).status, "duplicate", "a repeat of the open call joins it");
  await tick();
  assert.equal(shown.length, 1);
  assert.equal(d.waiting, 1);
  shown[0].release(pickFirst(shown[0].form));
  assert.equal(first.status, "open");
  await first.done;
  await tick();
  assert.equal(shown.length, 2, "the re-ask shows after the first is answered");
});

test("in Pi, decision_ask matches by tool call: a new call with the same words opens the panel again", async () => {
  const cwd = tempDir();
  process.env.PI_DECISIONS_CONFIG = join(cwd, "no-settings.json");
  const tools = new Map();
  const handlers = new Map();
  const widgets = new Map();
  /** @type {((data: string) => any)[]} */
  const listeners = [];
  let opened = 0;
  /** @type {any[]} */
  const entries = [];
  const ctx = {
    mode: "tui",
    cwd,
    isIdle: () => true,
    model: { provider: "example", id: "model-1" },
    ui: {
      notify: () => {},
      setStatus: () => {},
      setWidget: (/** @type {string} */ key, /** @type {any} */ content) => {
        if (key === "pi-decisions" && content) opened += 1;
        return content ? widgets.set(key, content) : widgets.delete(key);
      },
      onTerminalInput: (/** @type {any} */ handler) => {
        listeners.push(handler);
        return () => listeners.splice(listeners.indexOf(handler), 1);
      },
      custom: () => new Promise(() => {}),
    },
    sessionManager: {
      getEntries: () => entries,
      getBranch: () => entries,
      getSessionId: () => "s-1",
      getSessionFile: () => null,
      getLeafId: () => null,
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
    appendEntry: (/** @type {string} */ customType, /** @type {any} */ data) =>
      entries.push({ type: "custom", id: `e${entries.length}`, customType, data }),
    sendMessage: (/** @type {any} */ message) => sent.push(message),
  };
  /** @type {any[]} */
  const sent = [];
  load(/** @type {any} */ (pi));
  handlers.get("session_start")?.({}, ctx);
  /** The answer the model got for a form, as a message, or "(still waiting)" after half a second. */
  const answerFor = async (/** @type {string} */ formId) => {
    const until = Date.now() + 500;
    for (;;) {
      const m = sent.find((x) => x.details?.formId === formId);
      if (m) return m.content;
      if (Date.now() > until) return "(still waiting)";
      await tick();
    }
  };
  const ask = (/** @type {string} */ id) =>
    tools.get("decision_ask").execute(id, { questions: [STORAGE] }, undefined, undefined, ctx);
  const answer = async (/** @type {number} */ count) => {
    const until = Date.now() + 2000;
    while (opened < count || listeners.length === 0) {
      if (Date.now() > until) return false;
      await tick();
    }
    for (const l of [...listeners]) if (l(ENTER)?.consume) break;
    return true;
  };
  const one = await ask("call-1");
  await answer(1);
  assert.match(await answerFor(one.details.formId), /^The person picked: "Memory"/);
  const two = await ask("call-2");
  const shownAgain = await answer(2);
  const result = await answerFor(two.details.formId);
  assert.ok(shownAgain, "the panel opened again for the second call");
  assert.match(result, /^The person picked: "Memory"/, "the re-ask was shown and answered again");
  assert.doesNotMatch(two.content[0].text, /Already answered/);
  assert.equal(opened, 2, "the panel opened for each call");
});

test("over the event bus, the same words in two requests are two questions, not a duplicate", () => {
  const cwd = tempDir();
  process.env.PI_DECISIONS_CONFIG = join(cwd, "no-settings.json");
  const handlers = new Map();
  const events = bus();
  const ctx = {
    mode: "tui",
    cwd,
    isIdle: () => true,
    ui: {
      notify: () => {},
      setStatus: () => {},
      setWidget: () => {},
      onTerminalInput: () => () => {},
      custom: () => new Promise(() => {}),
    },
    sessionManager: {
      getEntries: () => [],
      getBranch: () => [],
      getSessionId: () => "s-1",
      getSessionFile: () => null,
      getLeafId: () => null,
    },
  };
  const pi = {
    events,
    on: (/** @type {string} */ name, /** @type {any} */ handler) => handlers.set(name, handler),
    registerTool: () => {},
    getAllTools: () => [],
    getActiveTools: () => [],
    registerEntryRenderer: () => {},
    registerCommand: () => {},
    appendEntry: () => {},
    sendMessage: () => {},
  };
  load(/** @type {any} */ (pi));
  handlers.get("session_start")?.({}, ctx);
  /** @type {any[]} */
  const replies = [];
  events.on("decision-request-accepted", (/** @type {any} */ e) => replies.push(e));
  events.on("decision-request-refused", (/** @type {any} */ e) => replies.push(e));
  for (const requestId of ["r-1", "r-2"])
    events.emit("decision-request", { schema: "decision-request.v1", requestId, ...STORAGE });
  assert.deepEqual(
    replies.map((r) => r.schema),
    ["decision-request-accepted.v1", "decision-request-accepted.v1"],
    "both requests are accepted",
  );
  assert.notEqual(replies[0].questionId, replies[1].questionId);
});
