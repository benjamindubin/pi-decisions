// A stand-in for Pi's terminal interface holding one session that reload and restart keep, for the tests of answering
// a question after its panel went away.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import load from "../../extensions/decisions.ts";
import { ANSWER_ENTRY } from "../../lib/desk.mjs";
import { INFO_ENTRY } from "../../lib/info-strip.mjs";
import { askAndAnswer, bus, tempDir, WAIT_LIMIT_MS, watch, within } from "./fixtures.mjs";
import { freshExtension } from "./fresh-extension.mjs";

export const DOWN = "\x1b[B";
export const RIGHT = "\x1b[C";
export const ENTER = "\r";
export const ESC = "\x1b";
/** Sets the open panel aside as a person does, from any row of any page. */
export const SET_ASIDE = [ESC];
/**
 * Ends the open panel with no answer by "Chat about this instead", the row after a question's options, the typed answer
 * and Explain: the way a panel closes with its question left answerable, now that Escape sets the panel aside.
 */
export const chatOn = (/** @type {{ options: unknown[] }} */ question) => [String(question.options.length + 3), ENTER];
const PLAIN = {
  fg: (/** @type {any} */ _c, /** @type {any} */ t) => t,
  bold: (/** @type {any} */ t) => t,
  style: (/** @type {any} */ t) => t,
};
export const settle = () => new Promise((r) => setTimeout(r, 80));

/** One Pi session's entries and folder, shared by every instance loaded into it, as a reload or restart keeps them. */
export function session() {
  const cwd = tempDir();
  process.env.PI_DECISIONS_CONFIG = join(cwd, "no-settings.json");
  return { cwd, entries: /** @type {any[]} */ ([]) };
}

/**
 * One extension instance in a stand-in for Pi's terminal interface. `state` says what the session is doing: "idle", a
 * turn "streaming", or "compacting" (busy with no turn running, as in /compact). `state.set()` changes it. A message
 * sent while idle is written into the session at once, as Pi does when the turn it starts reads it; `consume()` plays
 * the running turn's part for steering messages, writing each one not yet read into the session.
 */
export function instance(
  s = session(),
  {
    idle = true,
    mode = "tui",
    skills = /** @type {string[]} */ ([]),
    fullscreen = true,
    starts = /** @type {string | undefined} */ (undefined),
    reason = /** @type {string} */ ("startup"),
    fresh = /** @type {boolean | undefined} */ (undefined),
    refuse = /** @type {((customType: string, data: any) => boolean) | undefined} */ (undefined),
  } = {},
) {
  // A reload, or a start in a new Pi process (`fresh`), loads the extension again (fresh-extension.mjs).
  const again = fresh ?? reason === "reload";
  // `starts` names the state the session is in when the instance starts, such as "compacting".
  const state = { now: starts ?? (idle ? "idle" : "streaming"), set: (/** @type {string} */ now) => (state.now = now) };
  /**
   * How many more calls to throw, as a replaced session's `pi` does: prompts sent, custom messages sent, and entries
   * appended. `refuse`, when set, says which appended entry to throw on, by its type and data, until it is cleared.
   * @type {{ prompts: number, messages: number, appends: number, refuse?: (customType: string, data: any) => boolean }}
   */
  const faults = { prompts: 0, messages: 0, appends: 0, refuse };
  const events = bus();
  const tools = new Map();
  const handlers = new Map();
  const commands = new Map();
  const widgets = new Map();
  /** @type {any[]} */
  const messages = [];
  /** @type {any[]} */
  const userMessages = [];
  /** @type {string[]} */
  const notes = [];
  /** @type {{ text: string, type?: string }[]} */
  const uiNotices = [];
  /** @type {((data: string) => any)[]} */
  const listeners = [];
  let opened = 0;
  // What the tests wait on: a panel drawn, a message sent.
  const changes = watch();
  /** Pi's prompt: it has Pi's focus at the start, and takes it back on a left click, as Pi's editor does. */
  const editor = {
    focused: false,
    input: /** @type {string[]} */ ([]),
    handleInput: (/** @type {string} */ d) => editor.input.push(d),
    getText: () => "",
    setText: () => {},
  };
  /**
   * Pi's terminal interface as a widget sees it: its focus, set the way Pi sets it (the old component loses it, then the
   * new one gains it, even when they are the same), and in fullscreen mode the mark Pi's viewport interface carries.
   */
  const tui = {
    requestRender: () => {},
    /** @type {any} */
    focus: null,
    getFocusedComponent: () => tui.focus,
    setFocus: (/** @type {any} */ component) => {
      if (tui.focus && "focused" in tui.focus) tui.focus.focused = false;
      tui.focus = component;
      if (component && "focused" in component) component.focused = true;
    },
    /**
     * Whether a component is in Pi's tree: Pi's prompt, unless a dialog is shown in its place, that dialog, and the
     * package's current widget. An overlay is drawn over the tree and is not in it, as in Pi.
     */
    isComponentMounted: (/** @type {any} */ c) =>
      c !== undefined && c !== null && tree().some((/** @type {any} */ child) => child === c),
    /** Pi's tree as containers hold it: the widgets above the editor, then the editor's container. */
    getMountedRoots: () => [{ children: [{ children: mounted ? [mounted] : [] }, { children: [prompt()] }] }],
    ...(fullscreen ? { [Symbol.for("@earendil-works/pi-tui/viewport")]: true } : {}),
  };
  /**
   * Another package's dialog. An overlay takes Pi's focus and gives it back, when it closes, to what had it when it
   * opened, if the overlay had it then, as Pi's showOverlay and hide do; a dialog shown in the prompt's place gives
   * Pi's focus to Pi's prompt when it closes, whoever had it, as Pi's showTopExtensionDialog does.
   */
  const dialog = {
    open: false,
    kind: "overlay",
    /** @type {any} */
    before: null,
    component: { focused: false, handleInput: () => {} },
    show: (/** @type {"overlay" | "editor"} */ kind) => {
      dialog.open = true;
      dialog.kind = kind;
      dialog.before = tui.focus;
      tui.setFocus(dialog.component);
    },
    /** A left press on the dialog, which takes Pi's focus as Pi's input components do. */
    press: () => tui.setFocus(dialog.component),
    close: () => {
      dialog.open = false;
      if (dialog.kind === "editor") tui.setFocus(editor);
      else if (tui.focus === dialog.component) tui.setFocus(dialog.before);
    },
  };
  /** What Pi shows in the prompt's place: its editor, or a dialog shown there. */
  const prompt = () => (dialog.open && dialog.kind === "editor" ? dialog.component : editor);
  const tree = () => [mounted, prompt()].filter(Boolean);
  /** Every widget the package's factory made, oldest first. */
  /** @type {any[]} */
  const made = [];
  tui.setFocus(editor);
  /** The component Pi mounted for the package's widget, made once per setWidget, as Pi makes it. */
  /** @type {any} */
  let mounted;
  /** @type {any} */
  let factory;
  const ui = {
    notify: (/** @type {string} */ text, /** @type {string} */ type) => {
      notes.push(text);
      uiNotices.push({ text, type });
    },
    setStatus: () => {},
    setWidget: (/** @type {string} */ key, /** @type {any} */ content) => {
      if (key === "pi-decisions" && content) opened += 1;
      if (key === "pi-decisions") {
        mounted = content ? content(tui, PLAIN) : undefined;
        if (mounted) made.push(mounted);
        factory = content;
      }
      const done = content ? widgets.set(key, content) : widgets.delete(key);
      changes.changed();
      return done;
    },
    onTerminalInput: (/** @type {any} */ handler) => {
      listeners.push(handler);
      return () => listeners.includes(handler) && listeners.splice(listeners.indexOf(handler), 1);
    },
  };
  const ctx = {
    mode,
    cwd: s.cwd,
    ui,
    isIdle: () => state.now === "idle",
    get signal() {
      return state.now === "streaming" ? new AbortController().signal : undefined;
    },
    model: { provider: "example", id: "model-1" },
    sessionManager: {
      getEntries: () => s.entries,
      getBranch: () => s.entries,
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
    registerCommand: (/** @type {string} */ name, /** @type {any} */ command) => commands.set(name, command),
    appendEntry: (/** @type {any} */ customType, /** @type {any} */ data) => {
      if (faults.appends > 0 && faults.appends--) throw new Error("this session was replaced");
      if (faults.refuse?.(customType, data)) throw new Error("this session was replaced");
      s.entries.push({ type: "custom", id: `e${s.entries.length}`, customType, data });
      if (customType === INFO_ENTRY && typeof data?.text === "string") notes.push(data.text);
    },
    // A prompt sent while idle starts a turn that reads it at once; a steered one waits for `consume()`.
    sendUserMessage: (/** @type {any} */ content, /** @type {any} */ options) => {
      if (faults.prompts > 0 && faults.prompts--) throw new Error("this session was replaced");
      userMessages.push({ content, options });
      if (!options?.deliverAs) s.entries.push(userEntry(content));
      changes.changed();
    },
    // The skills Pi found, as its command list names them.
    getCommands: () => skills.map((name) => ({ name: `skill:${name}`, source: "skill" })),
    sendMessage: (/** @type {any} */ message, /** @type {any} */ options) => {
      if (faults.messages > 0 && faults.messages--) throw new Error("this session was replaced");
      messages.push({ message, options });
      if (!options?.deliverAs) s.entries.push({ type: "custom_message", id: `m${s.entries.length}`, ...message });
      changes.changed();
    },
    getSettings: () => ({}),
  };
  const renderers = new Map();
  (again ? freshExtension() : load)(/** @type {any} */ (pi));
  // Pi names why the session started: "startup", "reload", "resume" and others.
  handlers.get("session_start")?.({ reason }, ctx);
  const send = (/** @type {string} */ data) => {
    for (const listener of [...listeners]) {
      const result = listener(data);
      if (result?.consume) return result;
    }
    return undefined;
  };
  /** Waits until the panel has opened `count` times, then sends the keys; fails after `ms`. */
  const type = async (/** @type {string[]} */ keys, count = 1, ms = WAIT_LIMIT_MS) => {
    if (opened < count) {
      const times = (/** @type {number} */ n) => `${n} time${n === 1 ? "" : "s"}`;
      await changes.until(
        () => opened >= count,
        () => `the panel to open ${times(count)} (it opened ${times(opened)})`,
        ms,
      );
    }
    return keys.map(send);
  };
  /** The panel or the set-aside line, as Pi would draw it. */
  const screen = (width = 100) => mounted?.render(width).join("\n") ?? "";
  /**
   * A left click on Pi's prompt, as Pi handles it: its editor takes Pi's focus, or the dialog shown in its place does.
   * The click reaches only Pi.
   */
  const clickPrompt = () => tui.setFocus(dialog.open && dialog.kind === "editor" ? dialog.component : editor);
  /** A left click on the conversation above: Pi selects text there, and no component takes its focus. */
  const clickConversation = () => {};
  /** A left click on row `y` of the package's widget, as Pi routes it: the widget's handleMouse, then the focus it asks for. */
  const clickPanel = (/** @type {number} */ y) => {
    const result = mounted?.handleMouse?.({ type: "click", button: "left", x: 2, y });
    if (result?.focus) tui.setFocus(mounted);
    return result;
  };
  /** Runs a slash command as Pi does, with the text after its name; fails if it has not returned after `ms`. */
  const run = async (/** @type {string} */ name, args = "", ms = WAIT_LIMIT_MS) => {
    await within(Promise.resolve(commands.get(name).handler(args, ctx)), `/${name} to return`, ms);
    await settle();
  };
  /** The card Pi draws for the last answer entry, expanded. */
  const card = (width = 80) => {
    const entry = s.entries.filter((e) => e.type === "custom" && e.customType === ANSWER_ENTRY).at(-1);
    return renderers.get(ANSWER_ENTRY)(entry, { expanded: true }, PLAIN).render(width).join("\n");
  };
  const stop = (/** @type {string | undefined} */ reason = undefined) =>
    handlers.get("session_shutdown")?.(reason ? { reason } : {}, ctx);
  /** Emits one of Pi's events to the instance, as Pi does. */
  const emit = (/** @type {string} */ name, event = {}) => handlers.get(name)?.(event, ctx);
  /** The running turn reads its steering messages: each one not yet in the session is written into it. */
  const consume = () => {
    for (const item of userMessages) {
      if (item.options?.deliverAs && !item.read) s.entries.push(userEntry(item.content));
      item.read = true;
    }
    for (const { message, options } of messages) {
      const read = s.entries.some(
        (e) => e.type === "custom_message" && e.details?.deliveryId === message.details?.deliveryId,
      );
      if (options?.deliverAs && !read)
        s.entries.push({ type: "custom_message", id: `m${s.entries.length}`, ...message });
    }
  };
  return {
    s,
    events,
    ctx,
    tools,
    commands,
    messages,
    userMessages,
    notes,
    uiNotices,
    widgets,
    type,
    send,
    screen,
    run,
    card,
    stop,
    emit,
    consume,
    state,
    faults,
    tui,
    editor,
    clickPrompt,
    clickConversation,
    clickPanel,
    widget: () => mounted,
    dialog,
    widgetsMade: () => [...made],
    /** Pi makes the package's widget again from the same factory, as on a theme change. */
    remount: () => {
      if (!factory) return;
      mounted = factory(tui, PLAIN);
      made.push(mounted);
    },
    renderers,
    opened: () => opened,
    until: changes.until,
  };
}

/** A person's or an extension's prompt as Pi writes it into the session when a turn reads it. */
let prompts = 0;
const userEntry = (/** @type {string} */ text) => ({
  type: "message",
  id: `u${++prompts}`,
  message: { role: "user", content: [{ type: "text", text }] },
});

let calls = 0;
/** Asks, and resolves with the answer the model gets as a message (`askAndAnswer`), failing after `ms`. */
export const ask = (/** @type {any} */ f, /** @type {any} */ params, ms = WAIT_LIMIT_MS) =>
  askAndAnswer(f, `call-${++calls}`, params, ms);

/** The records filed in the session's folder, as text. */
export const records = (/** @type {any} */ s) => {
  const dir = join(s.cwd, "decisions");
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => name.endsWith(".md"))
        .map((name) => readFileSync(join(dir, name), "utf8"))
    : [];
};
