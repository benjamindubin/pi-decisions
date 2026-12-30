import assert from "node:assert/strict";
import { test } from "node:test";
import { Container, ScrollView, Text, VStack } from "@earendil-works/pi-tui";
import { PLAIN, questionCard, startState } from "../../lib/card.mjs";
import { panelHeight } from "../../lib/panel-height.mjs";
import { form } from "../helpers/fixtures.mjs";

const block = (/** @type {number} */ rows) => new Text(Array(rows).fill("row").join("\n"), 0, 0);

test("the panel measures the live dock, not the full transcript, and responds to prompt and sibling height changes", () => {
  const panel = block(100);
  const widgets = new Container();
  const peer = block(2);
  widgets.addChild(peer);
  widgets.addChild(panel);
  const editor = block(3);
  const dock = new VStack([block(1), widgets, editor, block(2)]);
  const transcript = new ScrollView(block(200), { primary: true });
  const root = new VStack([transcript, dock]);
  const tui = { terminal: { rows: 24 }, getMountedRoots: () => [root] };
  assert.equal(panelHeight(tui, panel, 80), 15, "one transcript, one status, two peer, three editor, two footer rows");
  editor.setText(Array(6).fill("draft").join("\n"));
  assert.equal(panelHeight(tui, panel, 80), 12);
  peer.setText(Array(5).fill("peer").join("\n"));
  assert.equal(panelHeight(tui, panel, 80), 9);
  tui.terminal.rows = 40;
  assert.equal(panelHeight(tui, panel, 80), 25);
});

test("measurement never renders the panel itself, handles tree gaps, and has an older-interface fallback", () => {
  const panel = {
    render: () => {
      throw new Error("re-entered the panel");
    },
    invalidate() {},
  };
  const root = new VStack([block(2), panel, block(3)], { gap: 1 });
  assert.equal(panelHeight({ terminal: { rows: 20 }, children: [root] }, panel, 80), 13);
  assert.equal(panelHeight({ terminal: { rows: 20 } }, panel, 80), 13);
  assert.equal(panelHeight({}, panel, 80), undefined);
});

for (const mode of ["regular", "implicit fullscreen"]) {
  test(`${mode}: preceding scrollback never gets rendered or counted as dock space`, () => {
    let transcriptRenders = 0;
    const transcript = block(200);
    const render = transcript.render.bind(transcript);
    transcript.render = (width) => {
      transcriptRenders++;
      return render(width);
    };
    const panel = block(100);
    const widgets = new Container();
    widgets.addChild(block(1));
    widgets.addChild(panel);
    const editor = block(3);
    const roots = [transcript, block(1), widgets, editor, block(2)];
    const tui = {
      terminal: { rows: 24 },
      ...(mode === "regular" ? { getMountedRoots: () => roots } : { children: roots }),
    };
    assert.equal(panelHeight(tui, panel, 80), 18, "one top margin, three editor and two footer rows");
    assert.equal(transcriptRenders, 0, "history belongs to scrollback, not the visible dock");
    editor.setText(Array(6).fill("draft").join("\n"));
    assert.equal(panelHeight(tui, panel, 80), 15);
    widgets.addChild(block(4));
    assert.equal(panelHeight(tui, panel, 80), 11, "a widget after the panel remains visible below it");
    assert.equal(transcriptRenders, 0);
  });
}

test("tiny panels still respect their row budget and all content can be reached", () => {
  const f = form({ context: Array(10).fill("Detail").join("\n") });
  for (const width of [1, 8, 12, 40]) {
    for (const maxRows of [1, 2, 3, 4, 5, 8]) {
      const state = startState(f);
      let read = 0;
      for (let scroll = 0; ; scroll++) {
        const rows = questionCard(PLAIN, f, { ...state, scroll }, width, { maxRows });
        assert.ok(rows.length <= maxRows, `${width} columns by ${maxRows}: ${rows.length}`);
        read += rows.viewRows;
        if (rows.scroll === rows.maxScroll) break;
      }
      assert.ok(read > 0);
    }
  }
});
