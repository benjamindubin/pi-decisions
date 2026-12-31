// A reload or session switch in the middle of the package's work. After Pi shuts an extension instance down, every
// call on that instance's pi or context throws, as Pi's do. Work still running in the old instance (a filing, a timer,
// an answer on its way) must not touch them, nothing may be thrown into Pi, and the next instance picks up what was
// left: unfiled answers are filed, and a question the model asked without waiting is asked again.
import assert from "node:assert/strict";
import { chmodSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import load from "../../extensions/decisions.ts";
import { EVENTS, REQUEST_SCHEMA } from "../../lib/contract.mjs";
import { ANSWER_ENTRY, FILED_ENTRY } from "../../lib/desk.mjs";
import { SCRIPT_OK, STORAGE, tempDir } from "../helpers/fixtures.mjs";
import { freshExtension } from "../helpers/fresh-extension.mjs";

const DOWN = "\x1b[B";
const ENTER = "\r";
const STALE = "This extension ctx is stale after session replacement or reload.";

/** Errors thrown into the process by callbacks: Pi exits on these. */
/** @type {any[]} */
const thrown = [];
const onError = (/** @type {any} */ error) => thrown.push(error);
before(() => {
  process.on("uncaughtException", onError);
  process.on("unhandledRejection", onError);
});
after(() => {
  process.off("uncaughtException", onError);
  process.off("unhandledRejection", onError);
});

/** One session's entries, shared by every instance loaded into it, as a reload keeps the session. */
function session() {
  const cwd = tempDir();
  return { cwd, entries: /** @type {any[]} */ ([]), records: join(cwd, "records") };
}

/**
 * A gated backend script: it waits for the gate file, then saves the record into `records` (or fails).
 * @param {any} s
 */
function gatedBackend(s, { fail = false } = {}) {
  const gate = join(s.cwd, "gate");
  const script = join(s.cwd, "backend.sh");
  writeFileSync(join(s.cwd, "ok.js"), SCRIPT_OK.split("\n").slice(1).join("\n"));
  writeFileSync(
    script,
    `#!/bin/sh\nwhile [ ! -f "${gate}" ]; do sleep 0.02; done\n${fail ? "echo refused >&2; exit 3" : `TARGET="${s.records}" exec node "${join(s.cwd, "ok.js")}"`}\n`,
  );
  chmodSync(script, 0o755);
  const config = join(s.cwd, "settings.json");
  writeFileSync(config, JSON.stringify({ backend: { kind: "script", command: [script] } }));
  process.env.PI_DECISIONS_CONFIG = config;
  return { open: () => writeFileSync(gate, "") };
}

/**
 * One extension instance in a stand-in for Pi that, like Pi, makes the instance's pi and context throw once shut down.
 * @param {any} s
 */
function instance(s, { reason = "startup", idle = true } = {}) {
  let stale = false;
  const live = () => {
    if (stale) throw new Error(STALE);
  };
  const handlers = new Map();
  const tools = new Map();
  const widgets = new Map();
  /** @type {((data: string) => any)[]} */
  const listeners = [];
  /** @type {any[]} */
  const messages = [];
  /** @type {any[]} */
  const emitted = [];
  const busHandlers = new Map();
  const ui = {
    notify: () => live(),
    setStatus: () => live(),
    setWidget: (/** @type {string} */ key, /** @type {any} */ content) => {
      live();
      return content ? widgets.set(key, content) : widgets.delete(key);
    },
    onTerminalInput: (/** @type {any} */ handler) => {
      live();
      listeners.push(handler);
      return () => listeners.includes(handler) && listeners.splice(listeners.indexOf(handler), 1);
    },
  };
  const ctx = {
    get mode() {
      live();
      return "tui";
    },
    get cwd() {
      live();
      return s.cwd;
    },
    get ui() {
      live();
      return ui;
    },
    get model() {
      live();
      return { provider: "example", id: "model-1" };
    },
    get sessionManager() {
      live();
      return {
        getEntries: () => s.entries,
        getBranch: () => s.entries,
        getSessionId: () => "s-1",
        getSessionFile: () => null,
      };
    },
    isIdle: () => {
      live();
      return idle;
    },
    get signal() {
      live();
      return idle ? undefined : new AbortController().signal;
    },
  };
  const pi = {
    events: {
      on: (/** @type {string} */ channel, /** @type {any} */ handler) => {
        live();
        if (!busHandlers.has(channel)) busHandlers.set(channel, new Set());
        busHandlers.get(channel).add(handler);
        return () => busHandlers.get(channel)?.delete(handler);
      },
      emit: (/** @type {string} */ channel, /** @type {any} */ data) => {
        live();
        emitted.push({ channel, data });
        for (const handler of busHandlers.get(channel) ?? []) handler(data);
      },
    },
    on: (/** @type {string} */ name, /** @type {any} */ handler) => handlers.set(name, handler),
    registerTool: (/** @type {any} */ tool) => tools.set(tool.name, tool),
    getAllTools: () => [],
    getActiveTools: () => [],
    registerEntryRenderer: () => {},
    registerCommand: () => {},
    appendEntry: (/** @type {any} */ customType, /** @type {any} */ data) => {
      live();
      s.entries.push({ type: "custom", id: `e${s.entries.length}`, customType, data });
    },
    sendMessage: (/** @type {any} */ message, /** @type {any} */ options) => {
      live();
      messages.push({ message, options });
      // Idle, Pi writes the message into the session at once, as the turn it starts reads it; a steering message
      // waits for the running turn.
      if (!options?.deliverAs) s.entries.push({ type: "custom_message", id: `m${s.entries.length}`, ...message });
    },
  };
  // A reload evaluates the extension and every module of this package again (fresh-extension.mjs), stricter than Pi,
  // which evaluates the TypeScript entry again and shares the .mjs modules it imports.
  (reason === "reload" ? freshExtension() : load)(/** @type {any} */ (pi));
  handlers.get("session_start")?.({ reason }, ctx);
  return {
    ctx,
    bus: pi.events,
    tools,
    widgets,
    listeners,
    messages,
    emitted,
    /** Pi's reload: session_shutdown, then the instance goes stale, its widgets and key listeners are dropped and its bus handlers removed. */
    shutdown: async (reason = "reload") => {
      await handlers.get("session_shutdown")?.({ reason }, ctx);
      stale = true;
      widgets.clear();
      listeners.length = 0;
      busHandlers.clear();
    },
    panel: async () => {
      const until = Date.now() + 2000;
      while (listeners.length < 2 || !widgets.has("pi-decisions")) {
        if (Date.now() > until) throw new Error("the panel did not open");
        await new Promise((r) => setImmediate(r));
      }
    },
    type: (/** @type {string[]} */ keys) =>
      keys.map((/** @type {any} */ data) => {
        for (const listener of [...listeners]) {
          const result = listener(data);
          if (result?.consume) return result;
        }
        return undefined;
      }),
  };
}

const settle = async (ms = 150) => {
  for (let i = 0; i < ms / 10; i++) await new Promise((r) => setImmediate(r));
  await new Promise((r) => setTimeout(r, ms));
};
const filedEntries = (/** @type {any} */ s) => s.entries.filter((/** @type {any} */ e) => e.customType === FILED_ENTRY);
/** Waits until the check holds (the backend spawns a script and Node, slow under load), up to a limit. */
const until = async (/** @type {any} */ check, ms = 15000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
};

test("a filing that finishes after a reload touches nothing of the old instance, and the next one records it", async () => {
  thrown.length = 0;
  const s = session();
  const gate = gatedBackend(s);
  const one = instance(s);
  const running = one.tools
    .get("decision_ask")
    .execute("call-1", { questions: [STORAGE] }, undefined, undefined, one.ctx);
  await one.panel();
  one.type([DOWN, ENTER]);
  await running;
  await until(() => s.entries.some((e) => e.customType === ANSWER_ENTRY), 2000);
  assert.equal(
    s.entries.filter((e) => e.type === "custom" && e.customType === ANSWER_ENTRY).length,
    1,
    "the answer is in the session at once",
  );
  await one.shutdown();
  const two = instance(s);
  gate.open();
  await until(() => filedEntries(s).some((/** @type {any} */ e) => e.data.ok));
  // Time for a second receipt to appear, if a stale instance were still filing.
  await settle(400);
  assert.deepEqual(thrown.map(String), [], "nothing was thrown into Pi");
  const ok = filedEntries(s).filter((/** @type {any} */ e) => e.data.ok);
  assert.equal(ok.length, 1, "exactly one receipt, written by the instance that is current");
  assert.equal(readdirSync(s.records).length, 1, "one record on disk");
  assert.equal(two.messages.length, 0);
});

test("a filing that fails after a reload sends nothing on the old instance and throws nothing", async () => {
  thrown.length = 0;
  const s = session();
  const gate = gatedBackend(s, { fail: true });
  const one = instance(s);
  const running = one.tools
    .get("decision_ask")
    .execute("call-1", { questions: [STORAGE] }, undefined, undefined, one.ctx);
  await one.panel();
  one.type([ENTER]);
  await running;
  await until(() => s.entries.some((e) => e.customType === ANSWER_ENTRY), 2000);
  await one.shutdown();
  gate.open();
  instance(s);
  await until(() => filedEntries(s).length >= 1);
  await settle(400);
  assert.deepEqual(thrown.map(String), [], "nothing was thrown into Pi");
  assert.ok(filedEntries(s).length >= 1, "the current instance recorded the failed filing");
});

test("the status line's clearing timer never fires on a shut-down instance", async () => {
  thrown.length = 0;
  const s = session();
  process.env.PI_DECISIONS_CONFIG = join(s.cwd, "none.json");
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const one = instance(s);
    const running = one.tools
      .get("decision_ask")
      .execute("call-1", { questions: [STORAGE] }, undefined, undefined, one.ctx);
    await one.panel();
    one.type([ENTER]);
    await running;
    while (filedEntries(s).length === 0) await new Promise((r) => setImmediate(r));
    await one.shutdown();
    mock.timers.tick(10_000);
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  } finally {
    mock.timers.reset();
  }
  assert.deepEqual(thrown.map(String), [], "nothing was thrown into Pi");
});

test("a filed notice owed to another package after a reload is not sent on the old event bus", async () => {
  thrown.length = 0;
  const s = session();
  const gate = gatedBackend(s);
  const one = instance(s);
  one.bus.emit(EVENTS.request, {
    schema: REQUEST_SCHEMA,
    requestId: "r-1",
    from: "example",
    ...STORAGE,
    project: "example",
  });
  assert.ok(
    one.emitted.some((e) => e.channel === EVENTS.accepted),
    "the question was accepted",
  );
  await one.panel();
  one.type([ENTER]);
  await settle(50);
  assert.ok(
    one.emitted.some((e) => e.channel === EVENTS.answer),
    "the answer went out at once",
  );
  await one.shutdown();
  instance(s);
  gate.open();
  await settle(400);
  assert.deepEqual(thrown.map(String), [], "nothing was thrown into Pi");
  assert.equal(one.emitted.filter((e) => e.channel === EVENTS.filed).length, 0, "the old bus is not used");
});

for (const reason of ["reload", "quit", "resume"]) {
  const after = { reload: "a reload", quit: "a restart", resume: "a resume" }[reason];
  test(`a question still open at ${after} is shown again set aside, and its answer reaches the model`, async () => {
    thrown.length = 0;
    const s = session();
    process.env.PI_DECISIONS_CONFIG = join(s.cwd, "none.json");
    const one = instance(s);
    const call = one.tools
      .get("decision_ask")
      .execute("call-7", { questions: [STORAGE] }, undefined, undefined, one.ctx);
    assert.equal((await call).details.asked, true);
    await one.panel();
    await one.shutdown(reason);
    const two = instance(s, { reason: reason === "quit" ? "startup" : reason, idle: false });
    await settle(50);
    assert.ok(two.widgets.has("pi-decisions"), "the reminder line is shown");
    assert.equal(two.listeners.length, 1, "set aside: only the reopen key listens, the editor keeps the keyboard");
    two.type(["\x1bd"]);
    await two.panel();
    two.type([DOWN, ENTER]);
    await settle(100);
    const answer = two.messages.find((m) => m.message.customType === "pi-decisions-answer");
    assert.ok(answer, "the answer reaches the model as a message");
    assert.match(answer.message.content, /Disk/);
    assert.deepEqual(answer.options, { deliverAs: "steer" }, "a turn is running");
    assert.equal(one.messages.length, 0);
    assert.deepEqual(thrown.map(String), []);
    // The model read it: Pi wrote it into the session.
    s.entries.push({ type: "custom_message", id: "read", ...answer.message });
    await two.shutdown();
    const three = instance(s);
    await settle(50);
    assert.equal(three.widgets.has("pi-decisions"), false, "an answered question is not shown again");
    assert.equal(three.messages.length, 0, "an answer the model read is not sent again");
  });
}

test("a question reopened after a reload and left with Esc stays set aside after another reload, and starts no turn", async () => {
  thrown.length = 0;
  const s = session();
  process.env.PI_DECISIONS_CONFIG = join(s.cwd, "none.json");
  const one = instance(s);
  await one.tools.get("decision_ask").execute("call-8", { questions: [STORAGE] }, undefined, undefined, one.ctx);
  await one.panel();
  await one.shutdown();
  const two = instance(s);
  await settle(50);
  two.type(["\x1bd"]);
  await two.panel();
  two.type(["\x1b"]);
  await settle(100);
  assert.deepEqual(two.messages, [], "nothing reaches the agent, so no turn starts");
  await two.shutdown();
  const three = instance(s);
  await settle(50);
  assert.equal(three.widgets.has("pi-decisions"), true, "its line is back above the prompt");
  assert.deepEqual(three.messages, []);
  assert.deepEqual(thrown.map(String), []);
});
