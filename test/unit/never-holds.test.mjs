// An extension never holds the session. decision_ask returns at once in the terminal, whatever the caller sends; the
// answer reaches the model later as a message, in every state the session can be in, exactly once; every tool honors
// Pi's abort signal; and a question from another package over the event bus holds nothing either.
import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { REGION, STORAGE } from "../helpers/fixtures.mjs";
import { DOWN, ENTER, instance, SET_ASIDE, session, settle } from "../helpers/pi-session.mjs";

let calls = 0;
const execute = (/** @type {any} */ f, /** @type {any} */ params, /** @type {any} */ signal = undefined) =>
  f.tools.get("decision_ask").execute(`hold-${++calls}`, params, signal, undefined, f.ctx);
const answers = (/** @type {any} */ f) =>
  /** @type {any[]} */ (f.messages).filter((m) => m.message.customType === "pi-decisions-answer");

test("the ask tool returns at once in the terminal, before any key, and tells the model how the answer comes", async () => {
  const f = instance();
  const result = await execute(f, { questions: [STORAGE] });
  assert.equal(f.opened(), 0, "the tool returned before the panel was even drawn");
  const text = result.content[0].text;
  assert.match(text, /^Asked\. /);
  assert.match(text, /arrives as a message/);
  assert.match(text, /does not depend on the answer/);
  assert.match(text, /end your turn/);
  assert.equal(result.details.asked, true);
  await f.type([ENTER]);
  await settle();
  assert.equal(answers(f).length, 1, "the answer came as a message");
});

test("the model has no way to make the tool wait: blocking is not offered, and is dropped when sent", async () => {
  const f = instance();
  const tool = f.tools.get("decision_ask");
  assert.equal("blocking" in tool.parameters.properties, false, "not in the schema the model reads");
  assert.deepEqual(tool.prepareArguments({ questions: [STORAGE], blocking: true }), { questions: [STORAGE] });
  const result = await execute(f, { questions: [STORAGE], blocking: true });
  assert.match(result.content[0].text, /^Asked\. /, "returns at once all the same");
  assert.equal(f.opened(), 0);
  assert.match(tool.description, /returns at once/);
  assert.ok(tool.promptGuidelines?.some((/** @type {string} */ g) => /end your turn/.test(g)));
});

test("idle: the answer starts a turn", async () => {
  const f = instance();
  await execute(f, { questions: [STORAGE] });
  await f.type([DOWN, ENTER]);
  await settle();
  assert.deepEqual(
    answers(f).map((m) => m.options),
    [{ triggerTurn: true }],
  );
  assert.match(answers(f)[0].message.content, /picked: "Disk"/);
});

test("busy: the answer is a steering message for the running turn", async () => {
  const f = instance(session(), { idle: false });
  await execute(f, { questions: [STORAGE] });
  await f.type([ENTER]);
  await settle();
  assert.deepEqual(
    answers(f).map((m) => m.options),
    [{ deliverAs: "steer" }],
  );
  f.consume();
  f.state.set("idle");
  f.emit("agent_settled", { aborted: false });
  await settle();
  assert.equal(answers(f).length, 1, "taken by the turn, so not sent again");
});

test("compacting: the answer is held, then starts a turn when the compaction ends", async () => {
  const f = instance();
  await execute(f, { questions: [STORAGE] });
  f.state.set("compacting");
  await f.type([ENTER]);
  await settle();
  assert.equal(answers(f).length, 0, "nothing is sent while Pi compacts: it would be appended with no turn");
  f.emit("session_compact", {});
  f.state.set("idle");
  await settle();
  assert.deepEqual(
    answers(f).map((m) => m.options),
    [{ triggerTurn: true }],
  );
  f.consume();
  f.emit("agent_settled", { aborted: false });
  await settle();
  assert.equal(answers(f).length, 1, "exactly once");
});

test("a failed compaction also lets a held answer through", async () => {
  const f = instance();
  await execute(f, { questions: [STORAGE] });
  f.state.set("compacting");
  await f.type([ENTER]);
  await settle();
  f.emit("session_compact_failed", {});
  f.state.set("idle");
  await settle();
  assert.equal(answers(f).length, 1);
});

for (const when of ["reload", "restart"]) {
  test(`after a ${when}, an answer the model never read is sent once to the resumed session`, async () => {
    const s = session();
    const one = instance(s, { idle: false });
    await execute(one, { questions: [STORAGE] });
    await one.type([ENTER]);
    await settle();
    assert.equal(answers(one).length, 1, "sent as a steering message");
    // The turn never read it: Pi stopped first.
    one.stop();
    const two = instance(s);
    await settle();
    assert.deepEqual(
      answers(two).map((m) => m.options),
      [{ triggerTurn: true }],
    );
    assert.match(answers(two)[0].message.content, /picked: "Memory"/);
    two.consume();
    two.stop();
    const three = instance(s);
    await settle();
    assert.equal(answers(three).length, 0, "read once, never sent again");
  });
}

test("setting the question aside frees nothing more: the call had already returned, and /answer starts a turn", async () => {
  const f = instance();
  const result = await execute(f, { questions: [STORAGE] });
  assert.equal(result.details.asked, true);
  await f.type(SET_ASIDE);
  await settle();
  assert.match(f.screen(), /DECISION: Which storage/);
  await f.run("answer", "Memory");
  assert.deepEqual(
    answers(f).map((m) => m.options),
    [{ triggerTurn: true }],
  );
});

test("ask, set aside, Escape, /answer: the agent takes a turn on the answer", async () => {
  const f = instance(session(), { idle: false });
  await execute(f, { questions: [STORAGE] });
  await f.type(SET_ASIDE);
  await settle();
  // Escape stops the turn; the question stays set aside.
  f.state.set("idle");
  f.emit("agent_settled", { aborted: true });
  await settle();
  assert.match(f.screen(), /DECISION: Which storage/, "still set aside");
  assert.equal(answers(f).length, 0);
  await f.run("answer", "Memory");
  assert.deepEqual(
    answers(f).map((m) => m.options),
    [{ triggerTurn: true }],
  );
  assert.match(answers(f)[0].message.content, /typed: "Memory"/);
});

test("an answer queued for a turn that Escape then stops is kept in the conversation, and starts nothing", async () => {
  const f = instance(session(), { idle: false });
  await execute(f, { questions: [STORAGE] });
  await f.type([ENTER]);
  await settle();
  assert.deepEqual(answers(f)[0].options, { deliverAs: "steer" });
  // Pi clears its queues on Escape, so the steering message is never read.
  f.messages.length = 0;
  f.state.set("idle");
  f.emit("agent_settled", { aborted: true });
  await settle();
  assert.deepEqual(
    answers(f).map((m) => m.options),
    [{}],
    "appended to the conversation without a turn: the person stopped the agent",
  );
  assert.ok(
    f.notes.some((n) => /next turn/.test(n)),
    "the person is told where the answer went",
  );
});

test("every tool honors an abort signal that has already fired", async () => {
  const f = instance();
  const stopped = new AbortController();
  stopped.abort();
  const asked = await execute(f, { questions: [STORAGE] }, stopped.signal);
  assert.match(asked.content[0].text, /^Not asked: the turn was stopped/);
  assert.equal(f.opened(), 0);
  const interpreted = await f.tools
    .get("decision_interpret")
    .execute("i-1", { decisionId: "dec-abcdefabcdef", text: "x" }, stopped.signal, undefined, f.ctx);
  assert.match(interpreted.content[0].text, /^Not saved: the turn was stopped/);
});

test("decision_interpret ends at once on an abort while its save is still running", async () => {
  const s = session();
  const script = join(s.cwd, "slow.sh");
  writeFileSync(script, "#!/bin/sh\nsleep 5\n");
  chmodSync(script, 0o755);
  const f = instance(s);
  await execute(f, { questions: [STORAGE] });
  await f.type([ENTER]);
  await settle();
  const [decisionId] = answers(f)[0].message.details.decisionIds;
  const config = join(s.cwd, "slow.json");
  writeFileSync(config, JSON.stringify({ backend: { kind: "script", command: [script], timeoutMs: 10000 } }));
  process.env.PI_DECISIONS_CONFIG = config;
  const stop = new AbortController();
  const started = Date.now();
  const running = f.tools
    .get("decision_interpret")
    .execute("i-1", { decisionId, text: "Speed first." }, stop.signal, undefined, f.ctx);
  setTimeout(() => stop.abort(), 50);
  const result = await running;
  assert.ok(Date.now() - started < 2000, "returned on the abort, not after the save");
  assert.match(result.content[0].text, /^Stopped before the save finished/);
  process.env.PI_DECISIONS_CONFIG = join(s.cwd, "no-settings.json");
});

test("a question over the event bus holds nothing: accepted at once, and its answer goes to the bus, not the model", async () => {
  const f = instance(session(), { idle: false });
  f.events.emit("decision-request", {
    schema: "decision-request.v1",
    requestId: "r-hold",
    from: "example",
    ...REGION,
    blocking: true,
  });
  assert.ok(
    f.events.seen.some((e) => e.channel === "decision-request-accepted"),
    "accepted before emit returned",
  );
  await f.type(SET_ASIDE);
  await settle();
  f.state.set("idle");
  f.emit("agent_settled", { aborted: true });
  await f.run("answer", "West");
  const answer = f.events.seen.find((e) => e.channel === "decision-answer")?.data;
  assert.equal(answer.answer, "West");
  assert.equal(answers(f).length, 0, "the asking package hears the answer; the model gets no message for it");
});

test("with no terminal the tool asks nothing and returns at once", async () => {
  const f = instance(session(), { mode: "print" });
  const result = await execute(f, { questions: [STORAGE] });
  assert.match(result.content[0].text, /^Not asked: questions need Pi's terminal interface/);
});
