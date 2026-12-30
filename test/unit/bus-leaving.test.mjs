// What another package hears on the event bus for each way the person leaves its question. Escape,
// Explain, a reload and quitting Pi emit nothing: the question stays open and set aside. Writing to the agent in the
// prompt emits nothing either, and the panel stays. The answer the person gives later, in its panel or with /answer, arrives as decision-answer under the original request id.
// "Chat about this instead" emits decision-answer of kind "chat" with a null answer and no decision-filed, and the
// question is then closed: no command can answer it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { STORAGE } from "../helpers/fixtures.mjs";
import { chatOn, instance, records, session, settle } from "../helpers/pi-session.mjs";

const OPTION_D = "\x1b[100;3u";
const ESC = "\x1b";
const EXPLAIN = String(STORAGE.options.length + 2);

/** Asks the storage question over the bus, as another package does, and waits for its panel. */
async function asked(s = session()) {
  const f = instance(s);
  f.events.emit("decision-request", { schema: "decision-request.v1", requestId: "r-1", from: "example", ...STORAGE });
  await f.type([]);
  return f;
}
/** What the package heard on these channels, in order. */
const heard = (/** @type {any} */ f, /** @type {string[]} */ ...channels) =>
  f.events.seen.filter((/** @type {any} */ e) => channels.includes(e.channel)).map((/** @type {any} */ e) => e.data);
const setAside = (/** @type {any} */ f) => /DECISION: Which storage.*to answer/.test(f.screen());

for (const [how, keys] of /** @type {[string, string[]][]} */ ([
  ["Escape", [ESC]],
  ["Explain", [EXPLAIN, "\r"]],
])) {
  test(`${how}: nothing is emitted, the question stays set aside, and /answer still answers it`, async () => {
    const f = await asked();
    for (const key of keys) await f.type([key]);
    await settle();
    assert.ok(setAside(f), f.screen());
    assert.deepEqual(heard(f, "decision-answer", "decision-filed"), [], "the package hears nothing");
    await f.run("answer", "Disk, for now");
    await settle();
    const [answer] = heard(f, "decision-answer");
    assert.deepEqual(
      { requestId: answer?.requestId, kind: answer?.kind, answer: answer?.answer },
      { requestId: "r-1", kind: "typed", answer: "Disk, for now" },
    );
    const [filed] = heard(f, "decision-filed");
    assert.equal(filed?.ok, true);
    f.stop();
  });
}

test("a message typed and sent in the prompt: nothing is emitted, the panel stays, and /answer still answers it", async () => {
  const f = await asked();
  await f.type([..."why?", "\r"]);
  await settle();
  assert.match(f.screen(), /1\. Memory/, "the panel is still open");
  assert.deepEqual(heard(f, "decision-answer", "decision-filed"), [], "the package hears nothing");
  assert.deepEqual(records(f.s), [], "nothing is filed");
  await f.run("answer", "Disk, for now");
  await settle();
  const [answer] = heard(f, "decision-answer");
  assert.deepEqual(
    { requestId: answer?.requestId, kind: answer?.kind, answer: answer?.answer },
    { requestId: "r-1", kind: "typed", answer: "Disk, for now" },
  );
  assert.equal(heard(f, "decision-filed")[0]?.ok, true);
  f.stop();
});

test("Escape, then Option+D: the panel's answer arrives as decision-answer", async () => {
  const f = await asked();
  await f.type([ESC]);
  await settle();
  f.send(OPTION_D);
  await settle();
  await f.type(["2", "\r"]);
  await settle();
  const [answer] = heard(f, "decision-answer");
  assert.deepEqual({ kind: answer?.kind, answer: answer?.answer }, { kind: "option", answer: "Disk" });
  f.stop();
});

test('"Chat about this instead": decision-answer of kind "chat" with a null answer, no decision-filed, and closed', async () => {
  const f = await asked();
  await f.type(chatOn(STORAGE));
  await settle();
  assert.deepEqual(
    heard(f, "decision-answer").map((/** @type {any} */ a) => ({
      requestId: a.requestId,
      kind: a.kind,
      answer: a.answer,
    })),
    [{ requestId: "r-1", kind: "chat", answer: null }],
  );
  assert.deepEqual(heard(f, "decision-filed"), []);
  await f.run("answer", "Disk");
  assert.match(f.notes.at(-1) ?? "", /No question/, "no command can answer it");
  assert.deepEqual(records(f.s), []);
  f.stop();
});

for (const [state, keys] of /** @type {[string, string[]][]} */ ([
  ["set aside with Esc", [ESC]],
  ["still on screen", []],
])) {
  test(`quitting Pi with the question ${state} emits nothing, and it comes back set aside in that session`, async () => {
    const s = session();
    const f = await asked(s);
    for (const key of keys) await f.type([key]);
    await settle();
    assert.equal(/╭─DECISION/.test(f.screen()), keys.length === 0, `the panel is ${state}:\n${f.screen()}`);
    f.stop();
    assert.deepEqual(heard(f, "decision-answer", "decision-filed"), []);
    const next = instance(s);
    await settle();
    assert.ok(setAside(next), next.screen());
    assert.deepEqual(heard(next, "decision-answer", "decision-filed"), []);
    next.stop();
  });
}

test("a request that arrives while Pi has no terminal is refused, saying so", () => {
  const f = instance(session(), { mode: "print" });
  f.events.emit("decision-request", {
    schema: "decision-request.v1",
    requestId: "r-print",
    from: "example",
    ...STORAGE,
  });
  const [refused] = heard(f, "decision-request-refused");
  assert.equal(refused?.reason, "no terminal to show the question in");
  f.stop();
});
