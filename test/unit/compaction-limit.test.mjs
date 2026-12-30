// The gate's wait for Pi to go idle has a ceiling. While shut it asks Pi every few moments whether it is idle, and stops
// asking at the ceiling. The messages it holds are never dropped: they stay held, go at the next turn end or the next
// session start, and the person sees one notice saying an answer is waiting and why. An isIdle that throws means the
// instance is stale, and its watcher stops.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CompactionGate } from "../../lib/compaction-gate.mjs";
import { STORAGE } from "../helpers/fixtures.mjs";
import { instance, session, settle } from "../helpers/pi-session.mjs";

const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

test("the watcher stops asking at the ceiling, says so once, and opens at the next turn end", async () => {
  let asked = 0;
  let idle = false;
  let released = 0;
  let limits = 0;
  const gate = new CompactionGate({
    isIdle: () => {
      asked += 1;
      return idle;
    },
    release: () => {
      released += 1;
    },
    onLimit: () => {
      limits += 1;
    },
    everyMs: 10,
    limitMs: 100,
  });
  gate.busy();
  await wait(250);
  assert.equal(limits, 1, "one notice at the ceiling");
  assert.equal(released, 0, "nothing released while Pi is busy");
  assert.ok(gate.shut, "still held");
  const atLimit = asked;
  await wait(100);
  assert.equal(asked, atLimit, "no more checks after the ceiling");
  // A turn ends: Pi is idle, and the held messages go.
  idle = true;
  gate.check();
  assert.equal(released, 1);
  assert.ok(!gate.shut);
  gate.stop();
});

test("past the ceiling, a message typed during the compaction no longer holds the rest at the next turn end", async () => {
  let released = 0;
  let idle = false;
  const gate = new CompactionGate({
    isIdle: () => idle,
    release: () => {
      released += 1;
    },
    everyMs: 10,
    limitMs: 60,
  });
  gate.started();
  gate.ended();
  gate.input("a message that never enters");
  await wait(200);
  assert.equal(released, 0);
  idle = true;
  gate.check();
  assert.equal(released, 1, "the turn end carries the held messages");
  gate.stop();
});

test("a turn start past the ceiling opens the gate though the typed message never entered", async () => {
  let released = 0;
  const gate = new CompactionGate({
    isIdle: () => false,
    release: () => {
      released += 1;
    },
    everyMs: 10,
    limitMs: 50,
  });
  gate.started();
  gate.ended();
  gate.input("a message that never enters");
  await wait(150);
  gate.runStarted();
  assert.equal(released, 1);
  gate.stop();
});

test("an isIdle that throws stops the watcher of that stale instance", async () => {
  let asked = 0;
  let released = 0;
  const gate = new CompactionGate({
    isIdle: () => {
      asked += 1;
      throw new Error("this instance is stale");
    },
    release: () => {
      released += 1;
    },
    everyMs: 10,
    limitMs: 10_000,
  });
  gate.busy();
  await wait(120);
  assert.equal(asked, 1, "one check, then the watcher stopped");
  assert.equal(released, 0);
});

test("an answer held past the ceiling: one notice, then it goes at the next turn end", async () => {
  process.env.PI_DECISIONS_IDLE_LIMIT_MS = "150";
  try {
    const f = instance(session(), { starts: "compacting" });
    void f.tools.get("decision_ask").execute("limit-1", { questions: [STORAGE] }, undefined, undefined, f.ctx);
    await f.type(["\r"]);
    await wait(500);
    const answers = () => f.messages.filter((/** @type {any} */ m) => m.message.customType === "pi-decisions-answer");
    assert.equal(answers().length, 0, "held while Pi stays busy");
    const notices = f.notes.filter((n) => /answer is waiting/.test(n));
    assert.equal(notices.length, 1, f.notes.join("\n"));
    assert.match(notices[0], /busy/);
    f.state.set("idle");
    f.emit("agent_settled", { aborted: false });
    await settle();
    assert.equal(answers().length, 1, "the turn end carried it");
    f.stop();
  } finally {
    delete process.env.PI_DECISIONS_IDLE_LIMIT_MS;
  }
});

test("an answer held past the ceiling goes at the next session start", async () => {
  process.env.PI_DECISIONS_IDLE_LIMIT_MS = "150";
  try {
    const s = session();
    const f = instance(s, { starts: "compacting" });
    void f.tools.get("decision_ask").execute("limit-2", { questions: [STORAGE] }, undefined, undefined, f.ctx);
    await f.type(["\r"]);
    await wait(400);
    f.stop();
    const next = instance(s);
    await settle();
    const answers = next.messages.filter((/** @type {any} */ m) => m.message.customType === "pi-decisions-answer");
    assert.equal(answers.length, 1);
    next.stop();
  } finally {
    delete process.env.PI_DECISIONS_IDLE_LIMIT_MS;
  }
});
