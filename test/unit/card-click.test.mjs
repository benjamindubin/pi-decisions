// The answered DECISION card opens and closes on a left click, like every other card, and with Ctrl+O as before.
// Pi draws it through an entry renderer, whose host component toggles nothing on a click (Pi's tool cards do it in
// their own result region), so the card's component handles the click itself, and keeps what the click chose
// when Pi rebuilds it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ANSWER_ENTRY } from "../../lib/desk.mjs";
import { STORAGE } from "../helpers/fixtures.mjs";
import { ENTER, instance, settle } from "../helpers/pi-session.mjs";

const PLAIN = {
  fg: (/** @type {any} */ _c, /** @type {any} */ t) => t,
  bold: (/** @type {any} */ t) => t,
  style: (/** @type {any} */ t) => t,
};
const click = { type: "click", button: "left", x: 4, y: 1 };

test("a left click opens the answered card and a second click closes it; Ctrl+O still opens every card", async () => {
  const f = instance();
  await f.tools.get("decision_ask").execute("click-1", { questions: [STORAGE] }, undefined, undefined, f.ctx);
  await f.type([ENTER]);
  await settle();
  const entry = f.s.entries.find((e) => e.type === "custom" && e.customType === ANSWER_ENTRY);
  const draw = (/** @type {boolean} */ expanded) => f.renderers.get(ANSWER_ENTRY)(entry, { expanded }, PLAIN);
  const closed = draw(false);
  assert.match(closed.render(80).join("\n"), /▸/, "closed at first");
  assert.equal(closed.handleMouse({ ...click, type: "move" }), undefined, "only a click opens it");
  assert.deepEqual(closed.handleMouse(click), { handled: true });
  assert.match(closed.render(80).join("\n"), /▾[\s\S]*Saved to|▾[\s\S]*Filing/, "open after one click");
  assert.match(draw(false).render(80).join("\n"), /▾/, "still open when Pi rebuilds the card");
  const again = draw(false);
  again.handleMouse(click);
  assert.match(again.render(80).join("\n"), /▸/, "a second click closes it");
  // Ctrl+O opens every card, this one included, and a click then closes it.
  const all = draw(true);
  assert.match(all.render(80).join("\n"), /▾/);
  all.handleMouse(click);
  assert.match(all.render(80).join("\n"), /▸/);
});
