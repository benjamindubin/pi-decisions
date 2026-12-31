// The extension in a stand-in for Pi: the docked panel, the tools, set-aside and reopen, and the event contract.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import load, { answerText, REOPEN_KEY } from "../../extensions/decisions.ts";
import { ANSWER_ENTRY, FILED_ENTRY, OPEN_ENTRY, OUTBOX_ENTRY } from "../../lib/desk.mjs";
import { askAndAnswer, bus, CHECKS, form, REGION, STORAGE, tempDir, watch } from "../helpers/fixtures.mjs";
import { SET_ASIDE } from "../helpers/pi-session.mjs";

const DOWN = "\x1b[B";
const ENTER = "\r";

/** A stand-in for Pi's extension API and context, in its terminal interface. */
function fakePi({ mode = "tui" } = {}) {
  const cwd = tempDir();
  process.env.PI_DECISIONS_CONFIG = join(cwd, "no-settings.json");
  const tools = new Map();
  const handlers = new Map();
  const commands = new Map();
  const widgets = new Map();
  /** @type {any[]} */
  const entries = [];
  /** @type {any[]} */
  const messages = [];
  // What the tests wait on: a message sent.
  const changes = watch();
  const events = bus();
  /** @type {((data: string) => any)[]} */
  const listeners = [];
  let opened = 0;
  let customCalls = 0;
  const theme = {
    fg: (/** @type {any} */ _c, /** @type {any} */ t) => t,
    bold: (/** @type {any} */ t) => t,
    style: (/** @type {any} */ t) => t,
  };
  const ui = {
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
    custom: () => {
      customCalls += 1;
      return new Promise(() => {});
    },
  };
  const ctx = {
    mode,
    cwd,
    ui,
    isIdle: () => true,
    model: { provider: "example", id: "model-1" },
    sessionManager: {
      getEntries: () => entries,
      getBranch: () => entries,
      getSessionId: () => "s-1",
      getSessionFile: () => null,
    },
  };
  const pi = {
    events,
    on: (/** @type {string} */ name, /** @type {any} */ handler) => handlers.set(name, handler),
    registerTool: (/** @type {any} */ tool) => tools.set(tool.name, tool),
    getAllTools: () => [],
    getActiveTools: () => [],
    registerEntryRenderer: () => {},
    registerCommand: (/** @type {string} */ name, /** @type {string} */ command) => commands.set(name, command),
    appendEntry: (/** @type {any} */ customType, /** @type {any} */ data) =>
      entries.push({ type: "custom", id: `e${entries.length}`, customType, data }),
    sendMessage: (/** @type {any} */ message, /** @type {any} */ options) => {
      messages.push({ message, options });
      changes.changed();
    },
  };
  load(/** @type {any} */ (pi));
  handlers.get("session_start")?.({}, ctx);
  /** Waits until the panel has opened the given number of times. */
  const panel = async (count = 1) => {
    while (opened < count || listeners.length === 0) await new Promise((r) => setImmediate(r));
  };
  /** The panel's current lines, as Pi would draw them. */
  const screen = (width = 100) =>
    widgets
      .get("pi-decisions")?.({ requestRender: () => {} }, theme)
      .render(width) ?? [];
  /** Offers one piece of input to the listeners in order, as Pi does: the first that consumes it stops it. */
  const send = (/** @type {any} */ data) => {
    for (const listener of [...listeners]) {
      const result = listener(data);
      if (result?.consume) return result;
    }
    return undefined;
  };
  /** Sends terminal input once the panel is open; returns what the listeners said for each piece. */
  const type = async (/** @type {string[]} */ keys, count = opened || 1) => {
    await panel(count);
    return keys.map(send);
  };
  return {
    until: changes.until,
    ctx,
    tools,
    handlers,
    commands,
    send,
    widgets,
    entries,
    messages,
    events,
    cwd,
    type,
    panel,
    screen,
    listeners,
    customCalls: () => customCalls,
  };
}

let calls = 0;
/** Each ask is its own tool call, as in Pi. */
const ask = (/** @type {any} */ f, /** @type {any} */ params, callId = `call-${++calls}`) =>
  askAndAnswer(f, callId, params);
const settle = () => new Promise((r) => setTimeout(r, 60));

test("a question is a panel above the editor that takes the keys, and returns exactly the option picked", async () => {
  const f = fakePi();
  const running = ask(f, { questions: [STORAGE] });
  await f.panel();
  assert.match(f.screen().join("\n"), /╭─DECISION: ─/);
  const said = await f.type([DOWN, ENTER]);
  assert.deepEqual(said, [{ consume: true }, { consume: true }], "the editor gets none of the panel's keys");
  const result = await running;
  assert.match(result.content[0].text, /^The person picked: "Disk"/);
  assert.equal(f.customCalls(), 0, "the editor is never replaced, so whatever a theme draws with it stays");
  assert.equal(f.widgets.has("pi-decisions"), false, "the panel closes with the answer");
  await settle();
  const files = readdirSync(join(f.cwd, "decisions")).filter((n) => n.endsWith(".md"));
  assert.equal(files.length, 1);
  assert.match(readFileSync(join(f.cwd, "decisions", files[0]), "utf8"), /> Disk\n/);
  assert.deepEqual(
    f.entries.map((e) => e.customType),
    [OPEN_ENTRY, ANSWER_ENTRY, OUTBOX_ENTRY, FILED_ENTRY],
    "the open question is kept in the session until it is answered, and the answer until the model reads it",
  );
});

test("the tool draws no frame of its own: Pi's frame is off and both renderers draw nothing", () => {
  const f = fakePi();
  const tool = f.tools.get("decision_ask");
  assert.equal(tool.renderShell, "self");
  assert.deepEqual(tool.renderCall({}, {}, { outputPad: 1 }).render(80), []);
  assert.deepEqual(tool.renderResult({}, {}, {}, { outputPad: 1 }).render(80), []);
});

test("a form of three questions is answered page by page, reviewed, and filed as three records", async () => {
  const f = fakePi();
  const running = ask(f, { questions: [STORAGE, REGION, CHECKS] });
  await f.type([ENTER, DOWN, ENTER, " ", ENTER, ENTER]);
  const result = await running;
  assert.match(result.content[0].text, /^1\. Which storage should the cache use\? The person picked: "Memory"/m);
  assert.match(
    result.content[0].text,
    /^3\. Which checks should run before a release\? The person picked: \["Unit"\]/m,
  );
  await settle();
  assert.equal(readdirSync(join(f.cwd, "decisions")).filter((n) => n.endsWith(".md")).length, 3);
});

test("the tool refuses a bad form, and outside the terminal interface it asks nothing", async () => {
  const f = fakePi();
  const refused = await ask(f, { questions: [{ ...STORAGE, recommended: "Maybe" }] });
  assert.match(refused.content[0].text, /^Not asked: the recommended option/);
  const print = fakePi({ mode: "print" });
  const none = await ask(print, { questions: [STORAGE] });
  assert.match(none.content[0].text, /need Pi's terminal interface/);
  assert.equal(print.widgets.size, 0);
});

test("the tool returns at once; the answer arrives as a message that starts a turn when idle", async () => {
  const f = fakePi();
  const result = await f.tools
    .get("decision_ask")
    .execute("call-now", { questions: [STORAGE] }, undefined, undefined, f.ctx);
  assert.match(result.content[0].text, /open as f-/);
  await f.type([ENTER]);
  await settle();
  assert.equal(f.messages.length, 1);
  assert.match(f.messages[0].message.content, /^The person picked: "Memory"/);
  assert.deepEqual(f.messages[0].options, { triggerTurn: true });
});

test("Escape sets the panel aside as a one-line widget; alt+d, a click or /question brings it back with its state", async () => {
  const f = fakePi();
  const running = ask(f, { questions: [STORAGE] });
  // Words typed in the answer row before the panel is set aside are kept.
  await f.type([DOWN, DOWN, "\x1b[200~use disk\x1b[201~", ...SET_ASIDE]);
  await settle();
  assert.ok(f.widgets.has("pi-decisions"), "a reminder above the editor");
  const reminder = f.widgets
    .get("pi-decisions")(
      {},
      {
        fg: (/** @type {any} */ _c, /** @type {any} */ t) => t,
        bold: (/** @type {any} */ t) => t,
        style: (/** @type {any} */ t) => t,
      },
    )
    .render(100)[0];
  assert.match(reminder, /DECISION: Which storage should the cache use\? · .*(Option|Alt)\+D to answer/);
  assert.equal(REOPEN_KEY, "alt+d");
  assert.deepEqual(f.send("\x1bd"), { consume: true }, "alt+d brings the decision back");
  // Each opening counts: the panel, the set-aside line, then the panel again.
  await f.type([ENTER], 3);
  const result = await running;
  assert.match(result.content[0].text, /typed: "use disk"/, "the words typed before setting aside are kept");
  assert.equal(f.widgets.has("pi-decisions"), false);
  // /question does the same.
  const again = ask(f, { questions: [REGION] });
  await f.type(SET_ASIDE, 4);
  await settle();
  await f.commands.get("question").handler("", f.ctx);
  await f.type(["1", ENTER], 6);
  assert.match((await again).content[0].text, /picked: "East"/);
  // So does a click on the reminder line.
  const third = ask(f, { questions: [CHECKS] });
  await f.type(SET_ASIDE, 7);
  await settle();
  const reminderLine = f.widgets.get("pi-decisions")(
    {},
    {
      fg: (/** @type {any} */ _c, /** @type {any} */ t) => t,
      bold: (/** @type {any} */ t) => t,
      style: (/** @type {any} */ t) => t,
    },
  );
  assert.deepEqual(reminderLine.handleMouse({ type: "click", button: "left", x: 3, y: 0 }), { handled: true });
  await f.type(["1"], 9);
  await f.type([" ", ENTER], 9);
  assert.match((await third).content[0].text, /picked: \["Unit"\]/);
});

test("with no decision waiting, alt+d goes on to the editor, where it deletes a word", async () => {
  const f = fakePi();
  assert.equal(f.send("\x1bd"), undefined, "not consumed: the editor gets it");
});

test("a click on a row of the open panel selects that row", async () => {
  const f = fakePi();
  const running = ask(f, { questions: [STORAGE] });
  await f.panel();
  const panelWidget = f.widgets.get("pi-decisions")(
    { requestRender: () => {} },
    {
      fg: (/** @type {any} */ _c, /** @type {any} */ t) => t,
      bold: (/** @type {any} */ t) => t,
      style: (/** @type {any} */ t) => t,
    },
  );
  const lines = panelWidget.render(100);
  const diskLine = lines.findIndex((/** @type {string} */ line) => line.includes("2. Disk"));
  assert.ok(diskLine > 0);
  assert.deepEqual(panelWidget.handleMouse({ type: "click", button: "left", x: 6, y: diskLine }), {
    handled: true,
    focus: true,
  });
  assert.equal(
    panelWidget.handleMouse({ type: "move", button: "none", x: 6, y: diskLine }),
    undefined,
    "only a click selects",
  );
  await f.type([ENTER]);
  assert.match((await running).content[0].text, /picked: "Disk"/);
});

test("Ctrl+C, Ctrl+D and mouse input reach Pi while the panel is open; pasted text is typed into the answer", async () => {
  const f = fakePi();
  const running = ask(f, { questions: [STORAGE] });
  const said = await f.type(["\x03", "\x04", "\x1b[<0;10;5M"]);
  assert.deepEqual(said, [undefined, undefined, undefined]);
  await f.type([DOWN, DOWN, ENTER, "\x1b[200~use disk\x1b[201~", ENTER]);
  assert.match((await running).content[0].text, /typed: "use disk"/);
});

test("decision_interpret adds the agent's reading under its own heading and keeps the answer", async () => {
  const f = fakePi();
  const running = ask(f, { questions: [STORAGE] });
  await f.type([ENTER]);
  const answered = await running;
  await settle();
  const [decisionId] = answered.details.decisionIds;
  const done = await f.tools
    .get("decision_interpret")
    .execute("c", { decisionId, text: "Speed over durability." }, undefined, undefined, f.ctx);
  assert.match(done.content[0].text, /^Interpretation added/);
  const [file] = readdirSync(join(f.cwd, "decisions")).filter((n) => n.endsWith(".md"));
  const md = readFileSync(join(f.cwd, "decisions", file), "utf8");
  assert.match(md, /> Memory\n/);
  assert.match(md, /## Interpretation \(agent-written, not the owner's words\)\n\nWritten by model-1 at /);
});

test("another package asks over the event bus, gets accepted at once, then the answer and the filing", async () => {
  const f = fakePi();
  f.events.emit("decision-capabilities-request", { schema: "decision-capabilities-request.v1" });
  assert.deepEqual(f.events.seen.at(-1)?.data.accepts, ["decision-request.v1"]);
  f.events.emit("decision-request", {
    schema: "decision-request.v1",
    requestId: "r-1",
    from: "example",
    ...STORAGE,
    blocking: true,
  });
  const accepted = f.events.seen.find((e) => e.channel === "decision-request-accepted");
  assert.ok(accepted, "accepted before emit returned");
  await f.type([ENTER]);
  await new Promise((r) => setTimeout(r, 80));
  const answer = f.events.seen.find((e) => e.channel === "decision-answer")?.data;
  assert.deepEqual(
    { kind: answer.kind, answer: answer.answer, questionId: answer.questionId },
    { kind: "option", answer: "Memory", questionId: accepted.data.questionId },
  );
  const filed = f.events.seen.find((e) => e.channel === "decision-filed")?.data;
  assert.equal(filed.ok, true);
  assert.ok(existsSync(filed.location));
  // A repeat of the same request is a duplicate; the same words in a new request are a new question.
  f.events.emit("decision-request", { schema: "decision-request.v1", requestId: "r-1", from: "example", ...STORAGE });
  assert.equal(f.events.seen.at(-1)?.data.reason, "duplicate");
});

test("the model reads the person's words quoted, and is told not to file them again", () => {
  const one = form();
  assert.equal(
    answerText(
      one,
      { kind: "submitted", answers: [{ questionId: "q", kind: "typed", answer: 'say "yes"', note: "n" }] },
      ["dec-abcdef"],
    ),
    'The person typed: "say \\"yes\\"" (note: "n")\nBeing filed as dec-abcdef. You do not need to file it.',
  );
  assert.match(
    answerText(one, { kind: "closed", answers: [] }, []),
    /closed the question "Which storage should the cache use\?" without answering/,
  );
});
