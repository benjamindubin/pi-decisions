// Busy-session steering signals: when an answer is queued to an active turn with deliverAs: "steer", pi-decisions
// emits `session-message-waiting` once after sendMessage succeeds, so another package in the same Pi process can yield
// the foreground without losing or duplicating the answer.
import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { STORAGE, until } from "../helpers/fixtures.mjs";
import { ENTER, instance, session, settle } from "../helpers/pi-session.mjs";

let calls = 0;
const execute = (/** @type {any} */ f, /** @type {any} */ params) =>
  f.tools.get("decision_ask").execute(`wait-${++calls}`, params, undefined, undefined, f.ctx);
const answers = (/** @type {any} */ f) =>
  /** @type {any[]} */ (f.messages).filter((m) => m.message.customType === "pi-decisions-answer");
const waitingEvents = (/** @type {any} */ f) =>
  /** @type {any[]} */ (f.events.seen).filter((e) => e.channel === "session-message-waiting");

test("busy answer emits session-message-waiting once after sendMessage(steer), with the exact payload", async () => {
  const f = instance(session(), { idle: false });
  /** @type {{ data: any, answersAtEmit: number, optionsAtEmit: any }[]} */
  const observed = [];
  f.events.on("session-message-waiting", (/** @type {any} */ data) => {
    observed.push({
      data,
      answersAtEmit: answers(f).length,
      optionsAtEmit: answers(f)[0]?.options,
    });
  });

  await execute(f, { questions: [STORAGE] });
  await f.type([ENTER]);
  await settle();

  assert.deepEqual(
    answers(f).map((m) => m.options),
    [{ deliverAs: "steer" }],
  );
  assert.equal(observed.length, 1, "emitted once when the answer was steered");
  assert.deepEqual(observed[0].data, {
    schema: "session-message-waiting.v1",
    sessionId: f.ctx.sessionManager.getSessionId(),
  });
  assert.equal(observed[0].answersAtEmit, 1, "sendMessage succeeded before the event was emitted");
  assert.deepEqual(observed[0].optionsAtEmit, { deliverAs: "steer" });

  f.consume();
  f.state.set("idle");
  f.emit("agent_settled", { aborted: false });
  await settle();
  assert.equal(answers(f).length, 1);
  assert.equal(waitingEvents(f).length, 1, "no second signal after the turn consumes and settles");
});

test("idle answer wakes the agent with triggerTurn and emits no session-message-waiting", async () => {
  const f = instance(session(), { idle: true });
  await execute(f, { questions: [STORAGE] });
  await f.type([ENTER]);
  await settle();

  assert.deepEqual(
    answers(f).map((m) => m.options),
    [{ triggerTurn: true }],
  );
  assert.equal(waitingEvents(f).length, 0);
});

test("compaction hold emits nothing while held or when released into an idle session", async () => {
  const f = instance(session(), { idle: true });
  await execute(f, { questions: [STORAGE] });
  f.state.set("compacting");
  f.emit("session_before_compact", {});
  await f.type([ENTER]);
  await settle();

  assert.equal(answers(f).length, 0, "held during compaction");
  assert.equal(waitingEvents(f).length, 0, "no signal while held");

  f.emit("session_compact", {});
  f.state.set("idle");
  await until(() => answers(f).length === 1, "the held answer to flush into the idle session");
  assert.deepEqual(
    answers(f).map((m) => m.options),
    [{ triggerTurn: true }],
  );
  assert.equal(waitingEvents(f).length, 0, "idle flush after compaction emits no busy signal");
});

test("stopped turn quiet append does not emit a second session-message-waiting", async () => {
  const f = instance(session(), { idle: false });
  await execute(f, { questions: [STORAGE] });
  await f.type([ENTER]);
  await settle();
  assert.equal(waitingEvents(f).length, 1);

  f.messages.length = 0;
  f.state.set("idle");
  f.emit("agent_settled", { aborted: true });
  await settle();

  assert.deepEqual(
    answers(f).map((m) => m.options),
    [{}],
  );
  assert.equal(waitingEvents(f).length, 1, "quiet append after stop emits nothing");
});

test("nextTurn file-failure notice does not emit session-message-waiting", async (t) => {
  const previousRetry = process.env.PI_DECISIONS_RETRY_DELAYS_MS;
  t.after(() => {
    if (previousRetry === undefined) delete process.env.PI_DECISIONS_RETRY_DELAYS_MS;
    else process.env.PI_DECISIONS_RETRY_DELAYS_MS = previousRetry;
  });
  process.env.PI_DECISIONS_RETRY_DELAYS_MS = "1";

  const s = session();
  const failing = join(s.cwd, "fail.sh");
  writeFileSync(failing, "#!/bin/sh\nexit 1\n");
  chmodSync(failing, 0o755);
  const config = join(s.cwd, "fail.json");
  writeFileSync(config, JSON.stringify({ backend: { kind: "script", command: [failing], timeoutMs: 2000 } }));
  process.env.PI_DECISIONS_CONFIG = config;

  const f = instance(s, { idle: false });
  await execute(f, { questions: [STORAGE] });
  await f.type([ENTER]);
  await until(() => answers(f).length === 1, "the busy answer to be steered");
  assert.equal(waitingEvents(f).length, 1, "one signal for the steered answer");

  await until(
    () => f.messages.some((m) => m.message.customType === "pi-decisions-not-filed"),
    "the not-filed notice to be queued for nextTurn",
  );
  const notice = f.messages.find((m) => m.message.customType === "pi-decisions-not-filed");
  assert.deepEqual(notice.options, { deliverAs: "nextTurn" });
  assert.equal(waitingEvents(f).length, 1, "the nextTurn notice emits no session-message-waiting");
});

test("failed sendMessage emits nothing and retrying on the next busy flush emits once", async () => {
  const f = instance(session(), { idle: false });
  f.faults.messages = 1;

  await execute(f, { questions: [STORAGE] });
  await f.type([ENTER]);
  await settle();

  assert.equal(answers(f).length, 0, "sendMessage failed, so nothing was queued");
  assert.equal(waitingEvents(f).length, 0, "no signal on a failed send");

  f.emit("turn_start", {});
  await settle();

  assert.deepEqual(
    answers(f).map((m) => m.options),
    [{ deliverAs: "steer" }],
  );
  assert.equal(waitingEvents(f).length, 1, "retry succeeded and emitted once");
  assert.deepEqual(waitingEvents(f)[0].data, {
    schema: "session-message-waiting.v1",
    sessionId: f.ctx.sessionManager.getSessionId(),
  });

  f.consume();
  f.state.set("idle");
  f.emit("agent_settled", { aborted: false });
  await settle();
  assert.equal(answers(f).length, 1);
  assert.equal(waitingEvents(f).length, 1);
});

test("a throwing listener does not lose or duplicate the queued answer", async () => {
  const f = instance(session(), { idle: false });
  f.events.on("session-message-waiting", () => {
    throw new Error("listener failed");
  });

  await execute(f, { questions: [STORAGE] });
  await f.type([ENTER]);
  await settle();

  assert.deepEqual(
    answers(f).map((m) => m.options),
    [{ deliverAs: "steer" }],
  );
  assert.equal(waitingEvents(f).length, 1);

  // Another flush while still streaming must see item.sent === true and send nothing again.
  f.emit("turn_start", {});
  await settle();
  assert.equal(answers(f).length, 1, "not duplicated after listener failure");
  assert.equal(waitingEvents(f).length, 1);

  f.consume();
  f.state.set("idle");
  f.emit("agent_settled", { aborted: false });
  await settle();
  assert.equal(answers(f).length, 1, "still delivered once");
});
