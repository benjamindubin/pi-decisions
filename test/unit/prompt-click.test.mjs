// The keys reach the prompt by a click as well as by ↓. In Pi's fullscreen mode a left click on the prompt gives the keys
// to the prompt, exactly as ↓ from the panel's last row does: the panel stays drawn, its mark goes quiet, its key row says how to come back, and it
// stays open while the person types there. The click reaches Pi unchanged. Pi's editor takes Pi's focus on a left
// click, and the panel, which holds Pi's focus while it has the keys, gives them to the prompt when it loses that focus.
// A click on the conversation takes no focus and changes nothing. In regular mode no click reaches Pi, and the panel
// never takes Pi's focus. The first half drives the extension in the stand-in; the second half sends real mouse reports
// through Pi's own fullscreen interface, at 80 and 120 columns.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Container, Editor, Text, TuiAltScreen } from "@earendil-works/pi-tui";
import { PLAIN } from "../../lib/card.mjs";
import { REGION, STORAGE } from "../helpers/fixtures.mjs";
import { instance, settle } from "../helpers/pi-session.mjs";

const DOWN = "\x1b[B";
const UP = "\x1b[A";
const CTRL_C = "\x03";
const TO_LAST = [DOWN, DOWN, DOWN, DOWN];
let calls = 0;
const ask = (/** @type {any} */ f, context = "") =>
  f.tools
    .get("decision_ask")
    .execute(`click-${++calls}`, { questions: [STORAGE], context }, undefined, undefined, f.ctx);
const aside = (/** @type {any} */ f) => /(Option|Alt)\+D to answer/.test(f.screen());
/** The panel shows that Pi's prompt has the keys: no selection mark, and the way back on its key row. */
const inPrompt = (/** @type {any} */ f) => !/→/.test(f.screen()) && /↑ back to the panel/.test(f.screen());

/** Asks the storage question and waits for its panel, which takes Pi's focus. */
async function opened(/** @type {any} */ f = instance(), context = "") {
  f.ctx.ui.getEditorText = () => "";
  f.ctx.ui.pasteToEditor = () => {};
  void ask(f, context);
  await f.type([]);
  await settle();
  return f;
}

test("the open panel holds Pi's focus; Ctrl+C, which the panel leaves to Pi, still reaches Pi's prompt", async () => {
  const f = await opened();
  assert.equal(f.tui.getFocusedComponent(), f.widget(), "the panel has Pi's focus");
  const [result] = await f.type([CTRL_C]);
  assert.equal(result, undefined, "the panel leaves Ctrl+C to Pi");
  // Pi gives what no listener took to the component with its focus.
  f.tui.getFocusedComponent().handleInput(CTRL_C);
  assert.deepEqual(f.editor.input, [CTRL_C], "the prompt got it");
});

test("a left click on the prompt gives it the keys: the panel stays drawn, its mark goes quiet", async () => {
  const f = await opened();
  await f.type([DOWN]);
  f.clickPrompt();
  await settle();
  assert.ok(inPrompt(f), f.screen());
  assert.match(f.screen(), /› 2\. Disk/, "the row it was on keeps its place");
  assert.ok(!aside(f), "nothing is set aside");
  const [key] = await f.type([DOWN]);
  assert.equal(key, undefined, "keys reach the editor");
  await settle();
  assert.ok(!aside(f), "a key that types nothing sets nothing aside");
  const [typed] = await f.type(["x"]);
  assert.equal(typed, undefined, "the character reaches the editor");
  await settle();
  assert.ok(inPrompt(f), "the panel stays open");
});

test("a left click on the conversation leaves the keys with the panel", async () => {
  const f = await opened();
  f.clickConversation();
  await settle();
  assert.ok(!inPrompt(f));
  assert.equal(f.tui.getFocusedComponent(), f.widget());
  const [key] = await f.type(["2"]);
  assert.deepEqual(key, { consume: true }, "the panel still has the keys");
});

test("a click on the panel after a click on the prompt gives it the keys and Pi's focus back, on the row clicked", async () => {
  const f = await opened();
  f.clickPrompt();
  await settle();
  const row = f
    .screen()
    .split("\n")
    .findIndex((/** @type {string} */ l) => l.includes("2. Disk"));
  assert.deepEqual(f.clickPanel(row), { handled: true, focus: true });
  await settle();
  assert.match(f.screen(), /→ 2\. Disk/);
  assert.equal(f.tui.getFocusedComponent(), f.widget());
  const [key] = await f.type(["1"]);
  assert.deepEqual(key, { consume: true });
});

test("while typing an answer in the panel, a click on the prompt gives it the keys and keeps the words", async () => {
  const f = await opened();
  // Row 3, "Type your own answer", takes typing at once.
  await f.type([DOWN, DOWN, "d", "b"]);
  await settle();
  f.clickPrompt();
  await settle();
  assert.ok(inPrompt(f), f.screen());
  assert.match(f.screen(), /db/, "the words typed in the answer stay");
  assert.ok(!aside(f));
});

test("↓ to the prompt, ↑ back, and the panel's end each leave Pi's focus where the keys are", async () => {
  const f = await opened();
  await f.type([...TO_LAST, DOWN]);
  assert.equal(f.tui.getFocusedComponent(), f.editor, "↓ gives the prompt Pi's focus too");
  await f.type([UP]);
  assert.equal(f.tui.getFocusedComponent(), f.widget(), "↑ takes it back");
  await f.type(["\x1b"]);
  await settle();
  assert.equal(f.tui.getFocusedComponent(), f.editor, "a closed panel gives it back to the prompt");
});

test("another component that takes Pi's focus, such as a package's dialog, takes the keys the same way", async () => {
  const f = await opened();
  const dialog = { focused: false, handleInput: () => {} };
  f.tui.setFocus(dialog);
  await settle();
  assert.ok(inPrompt(f), f.screen());
  const [key] = await f.type([DOWN]);
  assert.equal(key, undefined, "the key goes on to Pi, which gives it to the dialog");
});

test("in regular mode the panel never takes Pi's focus, so nothing about clicks changes", async () => {
  const f = await opened(instance(undefined, { fullscreen: false }));
  assert.equal(f.tui.getFocusedComponent(), f.editor);
  f.clickPrompt();
  await settle();
  assert.ok(!inPrompt(f));
  const [key] = await f.type(["2"]);
  assert.deepEqual(key, { consume: true }, "the panel keeps the keys");
});

test("a reload while the panel has the keys gives Pi's focus back to the prompt", async () => {
  const f = await opened();
  f.stop();
  assert.equal(f.tui.getFocusedComponent(), f.editor);
});

/** Pi's fullscreen interface on a stand-in terminal `columns` wide: the conversation, the panel, then Pi's editor. */
async function fullscreen(/** @type {number} */ columns, context = "") {
  const f = await opened(instance(), context);
  /** @type {(data: string) => void} */
  let input = () => {};
  const terminal = {
    start: (/** @type {any} */ onInput) => {
      input = onInput;
    },
    stop() {},
    drainInput: async () => {},
    write() {},
    columns,
    rows: 30,
    kittyProtocolActive: false,
    moveBy() {},
    hideCursor() {},
    showCursor() {},
    clearLine() {},
    clearFromCursor() {},
    clearScreen() {},
    setTitle() {},
    setProgress() {},
    setProgramStatus() {},
  };
  const tui = new TuiAltScreen(/** @type {any} */ (terminal), false, undefined, {});
  const plain = (/** @type {string} */ t) => t;
  const editor = new Editor(tui, {
    borderColor: plain,
    selectList: { selectedPrefix: plain, selectedText: plain, description: plain, scrollInfo: plain, noMatch: plain },
  });
  // Pi's prompt has Pi's focus; then the extension's own widget is made by its factory, as Pi makes it.
  tui.setFocus(editor);
  const panel = f.widgets.get("pi-decisions")(tui, PLAIN);
  tui.addChild(new Text("A line of the conversation"));
  tui.addChild(panel);
  tui.addChild(editor);
  tui.start();
  await settle();
  const lines = tui.render(columns);
  const top = lines.findIndex((l) => l.includes("DECISION"));
  const bottom = top + panel.render(columns).length;
  // SGR mouse reports count rows and columns from 1; the screen is the rendered lines from the top.
  const at = (/** @type {number} */ row) => row + 1;
  const report = (/** @type {number} */ button, /** @type {number} */ x, /** @type {number} */ row, release = false) =>
    `\x1b[<${button};${x};${at(row)}${release ? "m" : "M"}`;
  const s = {
    f,
    tui,
    panel,
    editor,
    /** The editor's first text row, below its top border. */
    promptRow: bottom + 1,
    panelRow: top + 2,
    conversationRow: lines.findIndex((l) => l.includes("A line of the conversation")),
    send: (/** @type {string[]} */ reports) => {
      for (const r of reports) input(r);
    },
    report,
    /** Pi makes the widget again from the extension's factory, in the same place, as on a theme change. */
    remount: () => {
      const again = f.widgets.get("pi-decisions")(tui, PLAIN);
      const at = tui.children.indexOf(s.panel);
      tui.children.splice(at, 1, again);
      s.panel = again;
      return again;
    },
    stop: () => tui.stop(),
  };
  return s;
}

test("fullscreen PageDown and PageUp scroll a tall panel through Pi's input routing, but leave a short panel to Pi", async () => {
  for (const context of ["", Array.from({ length: 60 }, (_, i) => `Context line ${i + 1}`).join("\n")]) {
    const s = await fullscreen(80, context);
    try {
      s.tui.addInputListener((data) => s.f.send(data));
      const before = s.panel.render(80).join("\n");
      const tall = Boolean(context);
      assert.equal(s.panel.capturesViewportInput, tall);
      let conversationScrolls = 0;
      s.tui.scrollBy = () => {
        conversationScrolls++;
      };
      s.send(["\x1b[6~"]);
      await settle();
      const after = s.panel.render(80).join("\n");
      if (tall) {
        assert.notEqual(after, before);
        assert.equal(conversationScrolls, 0);
        assert.match(after, /above/);
        s.send(["\x1b[5~"]);
        assert.equal(s.panel.render(80).join("\n"), before);
      } else {
        assert.equal(after, before);
        assert.equal(conversationScrolls, 1);
        assert.equal(s.f.send("\x1b[6~"), undefined, "regular-mode listener also leaves it to Pi");
      }
    } finally {
      s.stop();
      s.f.stop();
    }
  }
});

test("wheel reports scroll a tall panel without moving focus, and clicked rows still select what is visible", async () => {
  const s = await fullscreen(80, Array.from({ length: 60 }, (_, i) => `Context line ${i + 1}`).join("\n"));
  try {
    const before = s.panel.render(80).join("\n");
    s.tui.setFocus(s.editor);
    s.panel.render(80);
    const focused = s.tui.getFocusedComponent();
    s.send([s.report(65, 5, s.panelRow)]);
    await settle();
    assert.notEqual(s.panel.render(80).join("\n"), before);
    assert.equal(s.tui.getFocusedComponent(), focused, "wheel never takes focus");
    for (let i = 0; i < 30; i++) s.panel.handleMouse({ type: "wheel", button: "none", y: 2, wheelDelta: 5 });
    const rows = s.panel.render(80);
    const index = rows.findIndex((/** @type {string} */ row) => row.includes("2. Disk"));
    assert.ok(index >= 0, rows.join("\n"));
    // Pi applies the focus result returned by the component, just as it does for a real left press.
    const clicked = s.panel.handleMouse({ type: "press", button: "left", y: index });
    if (clicked?.focus) s.tui.setFocus(s.panel);
    assert.match(s.panel.render(80).join("\n"), /→ 2\. Disk/);
  } finally {
    s.stop();
    s.f.stop();
  }
});

/** Another package's dialog, shown as one of Pi's overlays. */
const dialogComponent = () => ({
  focused: false,
  render: () => ["A dialog"],
  invalidate() {},
  /** @type {string[]} */
  input: [],
  handleInput(/** @type {string} */ data) {
    this.input.push(data);
  },
});

test("an overlay dialog takes the keys, a character typed in it sets nothing aside, and closing it gives the panel the keys back", async () => {
  const s = await fullscreen(80);
  const dialog = dialogComponent();
  // Pi's showOverlay remembers what had the focus and gives the dialog the focus; hide gives it back.
  const handle = s.tui.showOverlay(dialog);
  await settle();
  assert.equal(s.tui.getFocusedComponent(), dialog);
  assert.ok(inPrompt(s.f), "the panel draws itself without the keys");
  const typed = await s.f.type(["q", UP]);
  assert.deepEqual(typed, [undefined, undefined], "both go on to Pi, which gives them to the dialog");
  await settle();
  assert.ok(!aside(s.f), "nothing typed in the prompt, nothing set aside");
  assert.equal(s.tui.getFocusedComponent(), dialog, "↑ does not take the focus from the dialog");
  handle.hide();
  await settle();
  assert.equal(s.tui.getFocusedComponent(), s.panel, "the dialog gave the focus back to the panel");
  assert.ok(!inPrompt(s.f));
  s.stop();
});

test("the widget made again on the same interface keeps the keys, and the old widget never keeps Pi's focus", async () => {
  const s = await fullscreen(80);
  // The person has used Pi's prompt and come back with a click on the panel.
  s.send([s.report(0, 5, s.promptRow), s.report(0, 5, s.promptRow, true)]);
  s.send([s.report(0, 5, s.panelRow), s.report(0, 5, s.panelRow, true)]);
  await settle();
  const old = s.panel;
  const dialog = dialogComponent();
  const handle = s.tui.showOverlay(dialog);
  await settle();
  const again = s.remount();
  await settle();
  assert.equal(s.tui.getFocusedComponent(), dialog, "the remount takes nothing from the dialog");
  // The overlay gives the focus back to what had it when it opened: the old widget, which passes it on.
  handle.hide();
  await settle();
  assert.equal(s.tui.getFocusedComponent(), again);
  assert.notEqual(s.tui.getFocusedComponent(), old);
  const before = s.f.screen();
  s.remount();
  await settle();
  assert.equal(s.tui.getFocusedComponent(), s.panel, "a remount with the keys moves them to the new widget");
  assert.equal(s.f.screen(), before, "and changes nothing else");
  s.f.send("\x1b");
  await settle();
  assert.equal(s.tui.getFocusedComponent(), s.editor, "a closed panel gives the focus to Pi's prompt");
  s.stop();
});

for (const columns of [80, 120]) {
  test(`${columns} columns: a drag that starts on the panel gives the panel the keys`, async () => {
    const s = await fullscreen(columns);
    s.send([s.report(0, 5, s.promptRow), s.report(0, 5, s.promptRow, true)]);
    await settle();
    assert.ok(inPrompt(s.f));
    s.send([s.report(0, 5, s.panelRow), s.report(32, 9, s.panelRow + 1), s.report(0, 9, s.promptRow, true)]);
    await settle();
    assert.equal(s.tui.getFocusedComponent(), s.panel, "the left press on the panel gave it the keys");
    s.stop();
  });
}

for (const columns of [80, 120]) {
  test(`${columns} columns: a left click (press and release) on the prompt's row gives the prompt the keys`, async () => {
    const s = await fullscreen(columns);
    assert.equal(s.tui.getFocusedComponent(), s.panel, "the panel took Pi's focus when it was drawn");
    s.send([s.report(0, 5, s.promptRow), s.report(0, 5, s.promptRow, true)]);
    await settle();
    assert.equal(s.tui.getFocusedComponent(), s.editor, "Pi gave its editor the focus");
    assert.ok(inPrompt(s.f), s.f.screen());
    assert.ok(!aside(s.f));
    s.stop();
  });

  test(`${columns} columns: a right click, a wheel turn, a drag on the prompt and a click on the conversation leave the keys`, async () => {
    const s = await fullscreen(columns);
    const p = s.promptRow;
    s.send([s.report(2, 5, p), s.report(2, 5, p, true)]);
    s.send([s.report(64, 5, p), s.report(65, 5, p)]);
    s.send([s.report(0, 5, p), s.report(32, 9, p), s.report(0, 9, p, true)]);
    s.send([s.report(0, 3, s.conversationRow), s.report(0, 3, s.conversationRow, true)]);
    await settle();
    assert.equal(s.tui.getFocusedComponent(), s.panel);
    assert.ok(!inPrompt(s.f), s.f.screen());
    s.stop();
  });

  test(`${columns} columns: a click on the panel after a click on the prompt gives the panel the keys back`, async () => {
    const s = await fullscreen(columns);
    s.send([s.report(0, 5, s.promptRow), s.report(0, 5, s.promptRow, true)]);
    await settle();
    assert.ok(inPrompt(s.f));
    s.send([s.report(0, 5, s.panelRow), s.report(0, 5, s.panelRow, true)]);
    await settle();
    assert.equal(s.tui.getFocusedComponent(), s.panel);
    assert.ok(!inPrompt(s.f), s.f.screen());
    s.stop();
  });
}

/**
 * Pi's fullscreen interface on a stand-in terminal, with the package's widgets in a container above Pi's editor, as Pi
 * holds them: every panel the extension opens is made in this interface from its first opening. `before` runs first,
 * with Pi's editor focused, so a dialog can hold Pi's focus when the panel opens.
 */
async function fromTheStart(/** @type {(tui: any) => void} */ before) {
  /** @type {any} */
  const f = instance();
  f.ctx.ui.getEditorText = () => "";
  f.ctx.ui.pasteToEditor = () => {};
  /** @type {(data: string) => void} */
  let input = () => {};
  const terminal = {
    start: (/** @type {any} */ onInput) => {
      input = onInput;
    },
    stop() {},
    drainInput: async () => {},
    write() {},
    columns: 80,
    rows: 30,
    kittyProtocolActive: false,
    moveBy() {},
    hideCursor() {},
    showCursor() {},
    clearLine() {},
    clearFromCursor() {},
    clearScreen() {},
    setTitle() {},
    setProgress() {},
    setProgramStatus() {},
  };
  const tui = new TuiAltScreen(/** @type {any} */ (terminal), false, undefined, {});
  const plain = (/** @type {string} */ t) => t;
  const editor = new Editor(tui, {
    borderColor: plain,
    selectList: { selectedPrefix: plain, selectedText: plain, description: plain, scrollInfo: plain, noMatch: plain },
  });
  const above = new Container();
  tui.addChild(new Text("A line of the conversation"));
  tui.addChild(above);
  tui.addChild(editor);
  tui.setFocus(editor);
  tui.start();
  /** @type {any} */
  let panel;
  // Pi makes the package's widget in its own interface, in the container above the editor.
  f.ctx.ui.setWidget = (/** @type {string} */ key, /** @type {any} */ content) => {
    if (key !== "pi-decisions") return;
    above.clear();
    panel = content ? content(tui, PLAIN) : undefined;
    if (panel) above.addChild(panel);
  };
  before(tui);
  void ask(f);
  await settle();
  const report = (/** @type {number} */ row, release = false) => `\x1b[<0;5;${row + 1}${release ? "m" : "M"}`;
  return {
    f,
    tui,
    editor,
    panel: () => panel,
    /** A left click, press and release, on the panel's row of `text`, through Pi's mouse routing. */
    clickOn: (/** @type {string} */ text) => {
      const row = tui.render(80).findIndex((l) => l.includes(text));
      assert.ok(row >= 0, `no row shows ${text}`);
      input(report(row));
      input(report(row, true));
    },
  };
}

test("a panel opened while an overlay dialog has Pi's focus, pressed, then the dialog closes: ↓ gives the prompt the keys", async () => {
  /** @type {any} */
  let handle;
  const dialog = dialogComponent();
  const s = await fromTheStart((tui) => {
    handle = tui.showOverlay(dialog, { anchor: "top-left", width: 12 });
  });
  assert.equal(s.tui.getFocusedComponent(), dialog, "the panel opened without taking the dialog's focus");
  s.clickOn("2. Disk");
  await settle();
  assert.equal(s.tui.getFocusedComponent(), s.panel(), "the press gave the panel the keys");
  handle.hide();
  await settle();
  assert.equal(s.tui.getFocusedComponent(), s.panel(), "the dialog closed without the focus");
  // From Disk, the second of five rows: three ↓ reach the last row, the fourth goes to the prompt.
  for (const key of [DOWN, DOWN, DOWN, DOWN]) s.f.send(key);
  await settle();
  assert.equal(s.tui.getFocusedComponent(), s.editor, "↓ from the last row gave Pi's prompt the focus");
  const tui = /** @type {any} */ (s.tui);
  assert.ok(tui.isComponentMounted(tui.getFocusedComponent()), "the focus is on a component on screen");
  s.tui.stop();
});

test("a panel opened under an overlay dialog that then closes: its end gives Pi's focus to the prompt", async () => {
  /** @type {any} */
  let handle;
  const dialog = dialogComponent();
  const s = await fromTheStart((tui) => {
    handle = tui.showOverlay(dialog, { anchor: "top-left", width: 12 });
  });
  s.clickOn("2. Disk");
  await settle();
  handle.hide();
  await settle();
  s.f.send("\r");
  await settle();
  assert.equal(s.tui.getFocusedComponent(), s.editor, "the answered panel gave the focus to Pi's prompt");
  s.tui.stop();
});

test("a panel opened under an overlay dialog and pressed passes Ctrl+C to Pi's prompt, not the dialog", async () => {
  const dialog = dialogComponent();
  const s = await fromTheStart((tui) => {
    tui.showOverlay(dialog, { anchor: "top-left", width: 12 });
  });
  s.clickOn("2. Disk");
  await settle();
  assert.equal(s.tui.getFocusedComponent(), s.panel());
  /** @type {string[]} */
  const before = [];
  const typed = s.editor.handleInput.bind(s.editor);
  s.editor.handleInput = (/** @type {string} */ data) => {
    before.push(data);
    typed(data);
  };
  assert.equal(s.f.send(CTRL_C), undefined, "the panel leaves Ctrl+C to Pi");
  /** @type {any} */ (s.tui.getFocusedComponent()).handleInput(CTRL_C);
  assert.deepEqual(before, [CTRL_C], "Pi's prompt got it");
  assert.deepEqual(dialog.input, [], "the dialog did not");
  s.tui.stop();
});

test("real mouse reports: a click on the set-aside line above another open panel does what Option+D does there", async () => {
  const s = await fromTheStart(() => {});
  // The storage question is set aside with Escape, then the region question opens below its line.
  s.f.send("\x1b");
  await settle();
  void s.f.tools.get("decision_ask").execute("click-region", { questions: [REGION] }, undefined, undefined, s.f.ctx);
  await settle();
  const screen = () => s.tui.render(80).join("\n");
  assert.match(screen(), /Which storage.*after this panel[\s\S]*1\. East/, screen());
  assert.doesNotMatch(screen(), /click, /, "the line offers no click there");
  // The person moves to the prompt, then clicks the line.
  for (const key of [DOWN, DOWN, DOWN, DOWN, DOWN, DOWN]) s.f.send(key);
  await settle();
  assert.equal(s.tui.getFocusedComponent(), s.editor, "the prompt has the keys");
  s.clickOn("after this panel");
  await settle();
  assert.equal(s.tui.getFocusedComponent(), s.panel(), "the open panel has the keys again, as with Option+D");
  assert.match(
    screen(),
    /Which storage.*after this panel[\s\S]*Which region[\s\S]*→ 5\. Chat/,
    "nothing was brought back",
  );
  s.tui.stop();
});
