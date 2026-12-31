// A record says where its answer came from: the tool call that asked, the session entry it was asked from or typed
// in, the question's revision, and the vault it belongs to when no project applies.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import load from "../../extensions/decisions.ts";
import { readFront, renderRecord } from "../../lib/record.mjs";
import { bus, question, STORAGE, tempDir } from "../helpers/fixtures.mjs";

const ENTER = "\r";
const tick = () => new Promise((r) => setImmediate(r));

test("the front matter carries the vault and the question's revision", () => {
  const q = { ...question(), revision: 2 };
  const front = readFront(
    renderRecord({
      id: "dec-abcdefabcdef",
      question: q,
      kind: "option",
      answer: "Disk",
      note: "",
      answeredAt: "2026-11-09T10:00:00.000Z",
      project: null,
      vault: "Example-Vault",
      source: { harness: "pi", tool_call_id: "call-7", entry_id: "e-3" },
      capturedBy: "pi-decisions test",
    }),
  );
  assert.equal(front.vault, "Example-Vault");
  assert.equal(front.question_revision, 2);
  assert.equal(front.source_tool_call_id, "call-7");
  assert.equal(front.source_entry_id, "e-3");
});

/** The extension in a stand-in for Pi whose session leaf is the entry holding the tool call. */
function fakePi() {
  const cwd = tempDir();
  process.env.PI_DECISIONS_CONFIG = join(cwd, "no-settings.json");
  const tools = new Map();
  const handlers = new Map();
  const events = bus();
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
      getLeafId: () => "e-assistant-9",
    },
  };
  const pi = {
    events,
    on: (/** @type {string} */ name, /** @type {any} */ handler) => handlers.set(name, handler),
    registerTool: (/** @type {any} */ tool) => tools.set(tool.name, tool),
    getAllTools: () => [],
    getActiveTools: () => [],
    registerEntryRenderer: () => {},
    registerCommand: () => {},
    appendEntry: (/** @type {string} */ customType, /** @type {any} */ data) =>
      entries.push({ type: "custom", id: `e${entries.length}`, customType, data }),
    sendMessage: () => {},
  };
  load(/** @type {any} */ (pi));
  handlers.get("session_start")?.({}, ctx);
  const enter = async () => {
    const until = Date.now() + 2000;
    while (opened < 1 || listeners.length === 0) {
      if (Date.now() > until) throw new Error("the panel did not open");
      await tick();
    }
    for (const l of [...listeners]) if (l(ENTER)?.consume) break;
  };
  const record = async () => {
    const until = Date.now() + 2000;
    for (;;) {
      const dir = join(cwd, "decisions");
      try {
        const [name] = readdirSync(dir).filter((n) => n.endsWith(".md"));
        if (name) return readFront(readFileSync(join(dir, name), "utf8"));
      } catch {}
      if (Date.now() > until) throw new Error("no record was filed");
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  return { tools, ctx, events, enter, record };
}

test("a record of a model's question names its tool call, the entry it was asked from, its revision and vault", async () => {
  const f = fakePi();
  const running = f.tools
    .get("decision_ask")
    .execute("call-7", { questions: [STORAGE], vault: "Example-Vault" }, undefined, undefined, f.ctx);
  await f.enter();
  await running;
  const front = await f.record();
  assert.equal(front.source_tool_call_id, "call-7");
  assert.equal(front.source_entry_id, "e-assistant-9");
  assert.equal(front.question_revision, 1);
  assert.equal(front.vault, "Example-Vault");
  assert.equal(front.project, null);
});

test("a record of another package's question names its request id", async () => {
  const f = fakePi();
  f.events.emit("decision-request", {
    schema: "decision-request.v1",
    requestId: "r-5",
    ...STORAGE,
    vault: "Example-Vault",
  });
  await f.enter();
  const front = await f.record();
  assert.equal(front.source_request_id, "r-5");
  assert.equal(front.vault, "Example-Vault");
});
