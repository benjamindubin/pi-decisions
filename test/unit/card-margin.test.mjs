// Every frame this package draws keeps Pi's card margin (its outputPad setting) on each side, the same as Pi's own tool
// cards, whatever was drawn before it: an answer card from a typed decision before any decision_ask card, a card after
// a reload, a question from another package, and the line of a decision set aside. Pi gives entry renderers and widgets
// no outputPad, so the package reads Pi's setting itself.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import load from "../../extensions/decisions.ts";
import { ANSWER_ENTRY } from "../../lib/desk.mjs";
import { bus, tempDir, until } from "../helpers/fixtures.mjs";
import { SET_ASIDE } from "../helpers/pi-session.mjs";

const WIDTHS = [80, 120, 160];
const theme = {
  fg: (/** @type {any} */ _c, /** @type {any} */ t) => t,
  bold: (/** @type {any} */ t) => t,
  style: (/** @type {any} */ t) => t,
};

/**
 * A stand-in for Pi's extension API and terminal context.
 * @param {{ settings?: () => any }} [options]
 */
function fakePi({ settings = () => ({}) } = {}) {
  const cwd = tempDir();
  process.env.PI_DECISIONS_CONFIG = join(cwd, "no-settings.json");
  const tools = new Map();
  const handlers = new Map();
  const renderers = new Map();
  const widgets = new Map();
  const events = bus();
  /** @type {((data: string) => any)[]} */
  const listeners = [];
  const ctx = {
    mode: "tui",
    cwd,
    ui: {
      notify: () => {},
      setStatus: () => {},
      setWidget: (/** @type {string} */ key, /** @type {any} */ content) =>
        content ? widgets.set(key, content) : widgets.delete(key),
      onTerminalInput: (/** @type {any} */ handler) => {
        listeners.push(handler);
        return () => listeners.splice(listeners.indexOf(handler), 1);
      },
    },
    isIdle: () => true,
    model: { provider: "example", id: "model-1" },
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
    registerTool: (/** @type {any} */ tool) => tools.set(tool.name, tool),
    getAllTools: () => [],
    getActiveTools: () => [],
    registerEntryRenderer: (/** @type {string} */ type, /** @type {any} */ render) => renderers.set(type, render),
    registerCommand: () => {},
    appendEntry: () => {},
    sendMessage: () => {},
    getSettings: () => settings(),
  };
  load(/** @type {any} */ (pi));
  handlers.get("session_start")?.({}, ctx);
  /** The answer card of a decision typed at the prompt, as Pi draws the session entry. */
  const typedCard = (/** @type {number} */ width) =>
    renderers
      .get(ANSWER_ENTRY)(
        {
          type: "custom",
          customType: ANSWER_ENTRY,
          data: { form: null, result: { kind: "submitted", answers: [] }, typed: "Use disk", decisions: [] },
        },
        { expanded: false },
        theme,
      )
      .render(width);
  const widget = (/** @type {number} */ width) =>
    widgets
      .get("pi-decisions")?.({ requestRender: () => {} }, theme)
      .render(width) ?? [];
  const send = (/** @type {string} */ data) => {
    for (const listener of [...listeners]) if (listener(data)?.consume) return;
  };
  return { tools, handlers, events, typedCard, widget, send };
}

/** The columns of the top-left and top-right corners of the first frame in the lines. */
function corners(/** @type {string[]} */ lines) {
  const top = lines.map((l) => Array.from(l)).find((cells) => cells.includes("╭"));
  assert.ok(top, lines.join("\n"));
  return [top.indexOf("╭"), top.indexOf("╮")];
}

/** Pi draws its own cards with this margin, from the same setting. */
const expected = (/** @type {number} */ width, pad = 1) => [pad, width - 1 - pad];

test("a typed decision's card drawn before any question card keeps Pi's margin at 80, 120 and 160 columns", () => {
  const f = fakePi();
  for (const width of WIDTHS) assert.deepEqual(corners(f.typedCard(width)), expected(width), `width ${width}`);
});

test("the typed decision's card keeps the same margin after a question card has been drawn", () => {
  const f = fakePi();
  f.tools.get("decision_ask").renderCall({}, theme, { outputPad: 1 });
  for (const width of WIDTHS) assert.deepEqual(corners(f.typedCard(width)), expected(width), `width ${width}`);
});

test("after a reload, the new instance's card keeps the margin, and the old one keeps it once its API is stale", () => {
  let stale = false;
  const old = fakePi({
    settings: () => {
      if (stale) throw new Error("This extension instance is stale after session replacement or reload.");
      return {};
    },
  });
  old.typedCard(80);
  stale = true;
  old.handlers.get("session_shutdown")?.({ reason: "reload" }, {});
  const fresh = fakePi();
  for (const width of WIDTHS) {
    assert.deepEqual(corners(fresh.typedCard(width)), expected(width), `new instance, width ${width}`);
    assert.deepEqual(corners(old.typedCard(width)), expected(width), `stale instance, width ${width}`);
  }
});

test("with Pi's outputPad set to 0, the card has no margin, as Pi's own cards do", () => {
  const f = fakePi({ settings: () => ({ outputPad: 0 }) });
  for (const width of WIDTHS) assert.deepEqual(corners(f.typedCard(width)), expected(width, 0), `width ${width}`);
});

test("a question from another package opens a panel with Pi's margin, and its set-aside line starts at the margin", async () => {
  const f = fakePi();
  f.events.emit("decision-request", {
    schema: "decision-request.v1",
    requestId: "r-1",
    from: "example-package",
    question: "Which storage should the cache use?",
    options: [{ label: "Memory" }, { label: "Disk" }],
    recommended: "Memory",
  });
  await until(() => f.widget(80).length > 0, "the panel");
  for (const width of WIDTHS) assert.deepEqual(corners(f.widget(width)), expected(width), `panel, width ${width}`);
  for (const key of SET_ASIDE) f.send(key);
  await until(() => f.widget(80).length === 1, "the set-aside line");
  for (const width of WIDTHS) {
    const [line] = f.widget(width);
    assert.match(line, /DECISION/);
    assert.equal(line.length - line.trimStart().length, 1, `set-aside line, width ${width}: ${JSON.stringify(line)}`);
  }
});
