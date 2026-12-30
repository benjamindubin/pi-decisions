// While Pi compacts the session, whatever started the compaction, the package holds every message it would send to the
// model, and sends them in order once the compaction has ended and Pi takes messages again. A message the person typed
// during the compaction goes first: the held ones wait until it has entered the conversation, or until Pi was idle at
// two checks in a row. A failed compaction releases them too, and a reload during a compaction loses none. The events
// come in Pi's order: session_before_compact, then session_compact (Pi still reports the compaction), then Pi clears
// it and compaction_end submits the person's message (its input event), then the run starts and the message enters.
import assert from "node:assert/strict";
import { test } from "node:test";
import { REGION, STORAGE } from "../helpers/fixtures.mjs";
import { instance, session, settle } from "../helpers/pi-session.mjs";

const ENTER = "\r";
let calls = 0;
const ask = (/** @type {any} */ f, /** @type {any} */ question = STORAGE) =>
  f.tools.get("decision_ask").execute(`hold-${++calls}`, { questions: [question] }, undefined, undefined, f.ctx);
const answers = (/** @type {any} */ f) =>
  f.messages.filter((/** @type {any} */ m) => m.message.customType === "pi-decisions-answer");
/** Waits up to `ms` for `check`, a few times a tenth of a second. */
async function within(/** @type {() => boolean} */ check, ms = 1500) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  return check();
}

/** Answers the open panel with its recommended option. */
async function answer(/** @type {any} */ f, count = 1) {
  await f.type([ENTER], count);
  await settle();
}

test("an automatic compaction during a run: the answer is held, then goes in the run once the compaction ends", async () => {
  const f = instance(undefined, { idle: false });
  void ask(f);
  f.emit("session_before_compact", { reason: "threshold" });
  await answer(f);
  assert.equal(answers(f).length, 0, "nothing is steered into the run while it compacts");
  f.emit("session_compact", { reason: "threshold" });
  await settle();
  assert.equal(answers(f).length, 0, "Pi still reports the compaction");
  f.emit("turn_start", {});
  assert.deepEqual(
    answers(f).map((/** @type {any} */ m) => m.options),
    [{ deliverAs: "steer" }],
    "the run's next turn takes it",
  );
  f.stop();
});

test("a manual compaction: the answer waits for the message the person typed during it", async () => {
  const f = instance();
  void ask(f);
  f.state.set("compacting");
  f.emit("session_before_compact", { reason: "manual" });
  await answer(f);
  f.emit("session_compact", { reason: "manual" });
  // Pi clears its compaction state, then submits the person's message: its input handlers run while Pi is idle.
  f.state.set("idle");
  f.emit("input", { text: "Use the other file.", source: "interactive" });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(answers(f).length, 0, "no turn starts before the person's");
  f.state.set("streaming");
  f.emit("agent_start", {});
  f.emit("message_start", { message: { role: "user", content: [{ type: "text", text: "Use the other file." }] } });
  assert.ok(await within(() => answers(f).length === 1), "sent once the person's message is in");
  assert.deepEqual(answers(f)[0].options, { deliverAs: "steer" }, "into the person's run");
  f.stop();
});

test("a typed message that never starts a run lets the answer go once Pi was idle at two checks", async () => {
  const f = instance();
  void ask(f);
  f.state.set("compacting");
  f.emit("session_before_compact", { reason: "manual" });
  await answer(f);
  f.emit("session_compact", { reason: "manual" });
  f.state.set("idle");
  f.emit("input", { text: "hello", source: "interactive" });
  assert.ok(await within(() => answers(f).length === 1), "not held for ever");
  f.stop();
});

test("a compaction still reported after session_compact releases the answer as soon as Pi is idle, with no other event", async () => {
  const f = instance();
  void ask(f);
  f.state.set("compacting");
  f.emit("session_before_compact", { reason: "manual" });
  await answer(f);
  f.emit("session_compact", { reason: "manual" });
  await settle();
  assert.equal(answers(f).length, 0);
  f.state.set("idle");
  assert.ok(await within(() => answers(f).length === 1), "it does not wait for the next message");
  assert.deepEqual(answers(f)[0].options, { triggerTurn: true });
  f.stop();
});

test("a failed automatic compaction releases the answer", async () => {
  const f = instance(undefined, { idle: false });
  void ask(f);
  f.emit("session_before_compact", { reason: "overflow" });
  await answer(f);
  f.emit("session_compact_failed", { reason: "overflow" });
  f.state.set("idle");
  assert.ok(await within(() => answers(f).length === 1));
  f.stop();
});

test("two answers held during a compaction go out in the order they were given, each once", async () => {
  const f = instance();
  void ask(f);
  void ask(f, REGION);
  f.state.set("compacting");
  f.emit("session_before_compact", { reason: "manual" });
  await answer(f);
  await answer(f, 2);
  f.emit("session_compact", { reason: "manual" });
  f.state.set("idle");
  assert.ok(await within(() => answers(f).length >= 2));
  await new Promise((r) => setTimeout(r, 300));
  const sent = answers(f).map((/** @type {any} */ m) => m.message.content);
  assert.equal(sent.length, 2, "each once");
  assert.match(sent[0], /Memory/);
  assert.match(sent[1], /East/);
  f.stop();
});

test("a reload during a compaction loses no answer and sends it once, when Pi is idle again", async () => {
  const s = session();
  const one = instance(s);
  void ask(one);
  one.state.set("compacting");
  one.emit("session_before_compact", { reason: "manual" });
  await answer(one);
  one.stop();
  // The new instance starts while Pi still compacts: it saw no start event.
  const two = instance(s, { starts: "compacting" });
  await settle();
  assert.equal(answers(two).length, 0, "held while Pi compacts");
  two.state.set("idle");
  assert.ok(await within(() => answers(two).length === 1), "sent with no other event");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(answers(two).length, 1, "once");
  assert.equal(answers(one).length, 0, "the old instance sends nothing");
  two.stop();
});

test("a branch summary: the held answer goes on the tick after session_tree, not at the next idle check", async () => {
  // Pi summarizes a branch busy with no turn running, emits session_tree, then clears its summary state.
  const f = instance(undefined, { starts: "compacting" });
  void ask(f);
  await answer(f);
  assert.equal(answers(f).length, 0, "held while Pi summarizes");
  f.emit("session_tree", {});
  f.state.set("idle");
  // Well inside the gate's 250 ms between idle checks.
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(
    answers(f).map((/** @type {any} */ m) => m.options),
    [{ triggerTurn: true }],
    "sent on the next tick",
  );
  f.stop();
});
