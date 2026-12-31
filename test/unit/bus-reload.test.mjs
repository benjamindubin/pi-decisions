// A question another package asked over the event bus survives a reload or restart while it is still open: the next
// instance shows it again, set aside, and sends the answer on the bus under the original request id, where the asking
// package's new instance, subscribed again at its own start, can match it.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import load from "../../extensions/decisions.ts";
import { bus, STORAGE, tempDir } from "../helpers/fixtures.mjs";

const tick = () => new Promise((r) => setImmediate(r));

/**
 * One instance of the extension on a shared session and event bus.
 * @param {any[]} entries
 * @param {any} events
 * @param {string} cwd
 */
function instance(entries, events, cwd) {
  const handlers = new Map();
  /** @type {((data: string) => any)[]} */
  const listeners = [];
  const widgets = new Map();
  const ctx = {
    mode: "tui",
    cwd,
    isIdle: () => true,
    model: { provider: "example", id: "model-1" },
    ui: {
      notify: () => {},
      setStatus: () => {},
      setWidget: (/** @type {string} */ key, /** @type {any} */ content) =>
        content ? widgets.set(key, content) : widgets.delete(key),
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
    events,
    on: (/** @type {string} */ name, /** @type {any} */ handler) => handlers.set(name, handler),
    registerTool: () => {},
    getAllTools: () => [],
    getActiveTools: () => [],
    registerEntryRenderer: () => {},
    registerCommand: () => {},
    appendEntry: (/** @type {string} */ customType, /** @type {any} */ data) =>
      entries.push({ type: "custom", id: `e${entries.length}`, customType, data: structuredClone(data) }),
    sendMessage: () => {},
  };
  load(/** @type {any} */ (pi));
  handlers.get("session_start")?.({}, ctx);
  const send = (/** @type {string} */ data) => {
    for (const l of [...listeners]) if (l(data)?.consume) return true;
    return false;
  };
  const shown = () => {
    const w = widgets.get("pi-decisions");
    return w
      ? w(
          { requestRender: () => {} },
          {
            fg: (/** @type {any} */ _c, /** @type {any} */ t) => t,
            bold: (/** @type {any} */ t) => t,
            style: (/** @type {any} */ t) => t,
          },
        )
          .render(100)
          .join("\n")
      : "";
  };
  return { handlers, ctx, send, shown, stop: () => handlers.get("session_shutdown")?.({}, ctx) };
}

for (const how of ["reload", "restart"]) {
  test(`an unanswered event-bus question survives a ${how}, and its answer goes out under the original request id`, async () => {
    const cwd = tempDir();
    process.env.PI_DECISIONS_CONFIG = join(cwd, "no-settings.json");
    /** @type {any[]} */
    const entries = [];
    const events = bus();
    const one = instance(entries, events, cwd);
    events.emit("decision-request", { schema: "decision-request.v1", requestId: "r-9", ...STORAGE });
    assert.ok(
      events.seen.some((e) => e.channel === "decision-request-accepted"),
      "the first instance accepted it",
    );
    one.stop();
    // A restart starts a fresh event bus; a reload keeps Pi's.
    const after = how === "restart" ? bus() : events;
    /** @type {any[]} */
    const answers = [];
    after.on("decision-answer", (/** @type {any} */ e) => answers.push(e));
    const two = instance(entries, after, cwd);
    await tick();
    assert.match(two.shown(), /Which storage should the cache use\?/, "the question is shown again, set aside");
    assert.ok(two.send("\u001bd"), "alt+d brings it back");
    const end = Date.now() + 2000;
    while (!/Type your own answer/.test(two.shown()) && Date.now() < end) await tick();
    two.send("\r");
    while (answers.length === 0 && Date.now() < end) await tick();
    assert.equal(answers.length, 1, "the answer is sent on the bus");
    assert.equal(answers[0].requestId, "r-9", "under the original request id");
    assert.equal(answers[0].answer, "Memory");
    two.stop();
  });
}
