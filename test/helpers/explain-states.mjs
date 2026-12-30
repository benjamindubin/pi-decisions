// Every state of one explained question against every event that can move it. The expected result of each pair comes
// from the table below, written from the rule, not from the code: an explained question comes back by itself only when
// its own explaining turn ends normally and no other panel is on screen or waiting; a stop, or the person typing in the
// prompt, leaves it on its line until they bring it back with Option+D, a click or /question. A request not yet in the
// conversation, a message unread or a skill command held during a compaction or steered and unread, makes no turn the
// explaining one.
//
// The test/unit/explain-states-*.test.mjs files share the table's rows, so the test runner runs them side by side:
// each file calls explainStateTests with its own number.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { REGION, STORAGE } from "./fixtures.mjs";
import { instance, records, SET_ASIDE, session, settle } from "./pi-session.mjs";

const EXPLAIN = String(STORAGE.options.length + 2);
const OPTION_D = "\x1b[100;3u";
let calls = 0;
const ask = (/** @type {any} */ f, /** @type {any} */ question) =>
  f.tools.get("decision_ask").execute(`es-${++calls}`, { questions: [question] }, undefined, undefined, f.ctx);
/**
 * A turn ends as Pi ends it: the session is idle first, then agent_settled. A message sent from its handler starts the
 * next turn.
 */
const turnEnds = (/** @type {any} */ f, aborted = false) => {
  f.state.set("idle");
  f.emit("agent_settled", { aborted });
};
/** When the storage question is on screen, it is on the row the person left it on: Explain. */
const onRowLeft = (/** @type {any} */ f) => {
  if (storageOnScreen(f)) assert.match(f.screen(), /→ 4\. Explain/, f.screen());
};
/** How many records answer the storage question with Memory. */
const memories = (/** @type {any} */ f) =>
  records(f.s).filter((/** @type {string} */ r) => /\n> Memory\b/.test(r)).length;
/** The event filed no Memory answer: no state left the question on Memory. */
const neverMemory = (/** @type {number} */ before) => (/** @type {any} */ f) => {
  assert.equal(memories(f), before, records(f.s).join("\n---\n"));
};
/** Whether the storage question's panel, with its options, is on screen. */
const storageOnScreen = (/** @type {any} */ f) => /Which storage[\s\S]*1\. Memory/.test(f.screen());

/**
 * Asks the storage question and picks Explain on it. The widget then opens as the panel, then as the set-aside line; a
 * panel brought back is its third opening.
 */
async function explain(/** @type {any} */ f) {
  void ask(f, STORAGE);
  await f.type([EXPLAIN, "\r"]);
  await settle();
}

/** Each state of the storage question, reached as a person and the agent reach it. `f.region` says another is open. */
const STATES = {
  // Explain picked while a turn runs; the turn has not read the request yet.
  "requested, unread": async () => {
    const f = instance(undefined, { idle: false });
    await explain(f);
    return f;
  },
  // The explaining turn is running and has read the request.
  "explaining turn running": async () => {
    const f = instance();
    await explain(f);
    f.state.set("streaming");
    return f;
  },
  // The explaining turn ended while another question's panel was on screen.
  "explained, waiting for the screen": async () => {
    const f = instance();
    await explain(f);
    void ask(f, REGION);
    await settle();
    turnEnds(f);
    await settle();
    return Object.assign(f, { region: true });
  },
  "back on screen": async () => {
    const f = instance();
    await explain(f);
    turnEnds(f);
    await settle();
    return f;
  },
  // Brought back early with Option+D while the explaining turn runs, then closed with Escape.
  "set aside by the person": async () => {
    const f = instance();
    await explain(f);
    f.state.set("streaming");
    f.send(OPTION_D);
    await f.type(SET_ASIDE, 3);
    await settle();
    return f;
  },
  answered: async () => {
    const f = instance();
    await explain(f);
    turnEnds(f);
    await f.type(["1", "\r"], 3);
    await settle();
    return f;
  },
  stopped: async () => {
    const f = instance();
    await explain(f);
    turnEnds(f, true);
    await settle();
    return f;
  },
  // With the wait-what skill, Explain picked while Pi compacts: the skill command waits, unsent.
  "skill command held": async () => {
    const f = instance(session(), { skills: ["wait-what"] });
    f.state.set("compacting");
    await explain(f);
    return f;
  },
  // A held skill command whose question's return a stop cleared: the command still goes when the compaction ends.
  "skill command held, then a turn stopped": async () => {
    const f = instance(session(), { skills: ["wait-what"] });
    f.state.set("compacting");
    await explain(f);
    f.emit("agent_settled", { aborted: true });
    await settle();
    return f;
  },
  // With the wait-what skill, Explain picked while a turn runs: the command is steered, and the turn has not read it.
  "skill command steered, unread": async () => {
    const f = instance(session(), { idle: false, skills: ["wait-what"] });
    await explain(f);
    return f;
  },
  // The running turn has read the steered skill command.
  "skill command read, turn running": async () => {
    const f = instance(session(), { idle: false, skills: ["wait-what"] });
    await explain(f);
    f.consume();
    return f;
  },
};

/**
 * Each event, as Pi or the person makes it. Where another question is already open, it acts on that one. A reload returns
 * the new instance.
 */
const EVENTS = {
  "a turn ends normally": async (/** @type {any} */ f) => {
    turnEnds(f);
  },
  "a turn is stopped": async (/** @type {any} */ f) => {
    turnEnds(f, true);
  },
  "another panel is answered": async (/** @type {any} */ f) => {
    if (!f.region) void ask(f, REGION);
    await settle();
    f.send("\r");
  },
  "Option+D": async (/** @type {any} */ f) => {
    f.send(OPTION_D);
  },
  "/question": async (/** @type {any} */ f) => {
    await f.run("question");
  },
  "a reload": async (/** @type {any} */ f) => {
    f.stop();
    return instance(f.s);
  },
  // The question comes back after a reload as it was left: on the row picked, Explain.
  "a reload, then Option+D": async (/** @type {any} */ f) => {
    f.stop();
    const next = instance(f.s);
    await settle();
    next.send(OPTION_D);
    return Object.assign(next, { check: onRowLeft });
  },
  // Enter there does what the row left does; it never files an answer the person did not pick.
  "a reload, then Option+D, then Enter": async (/** @type {any} */ f) => {
    const before = memories(f);
    f.stop();
    const next = instance(f.s);
    await settle();
    next.send(OPTION_D);
    await settle();
    next.send("\r");
    return Object.assign(next, { check: neverMemory(before) });
  },
  // Pi ends a compaction after session_compact returns, and then takes a prompt.
  "a compaction ends": async (/** @type {any} */ f) => {
    f.emit("session_compact");
    f.state.set("idle");
  },
  "a compaction ends, then a turn ends": async (/** @type {any} */ f) => {
    f.emit("session_compact");
    f.state.set("idle");
    await settle();
    turnEnds(f);
  },
  // Pi refuses the next skill command sent: the built-in request goes in its place.
  "a compaction ends with the skill command refused, then a turn ends": async (/** @type {any} */ f) => {
    f.faults.prompts = 1;
    f.emit("session_compact");
    f.state.set("idle");
    await settle();
    turnEnds(f);
  },
  "/answer": async (/** @type {any} */ f) => {
    await f.run("answer", "Disk");
  },
  // In Pi's fullscreen mode. A left click on the prompt gives it the keys, as ↓ from the panel's last row does.
  "a left click on the prompt": async (/** @type {any} */ f) => {
    f.clickPrompt();
  },
  "a left click on the prompt, then a character typed": async (/** @type {any} */ f) => {
    f.clickPrompt();
    await settle();
    f.send("x");
  },
  // A click on the conversation takes no focus, so the panel keeps the keys. A letter goes to the prompt, and the panel stays.
  "a left click on the conversation, then a character typed": async (/** @type {any} */ f) => {
    f.clickConversation();
    await settle();
    f.send("x");
  },
};

// Whether the storage question's panel is on screen after the event: P on screen, - not.
// Columns, in order: turn ends, turn stopped, other answered, Option+D, /question, reload, reload then Option+D, reload then Option+D then Enter, compaction ends, compaction ends then turn ends, compaction ends with the
// skill command refused then turn ends, /answer, a click on the prompt, a click on the prompt then a character, a click
// on the conversation then a character.
const EXPECTED = {
  "requested, unread": "-  -  -  P  P  -  P  -  -  -  -  -  -  -  -",
  "explaining turn running": "P  -  -  P  P  -  P  -  -  P  P  -  -  -  -",
  "explained, waiting for the screen": "-  -  P  -  -  -  -  -  -  -  -  P  -  -  -",
  // The keys are the storage panel's: Enter answers it, and so does /answer, which answers the panel on screen.
  "back on screen": "P  P  -  P  P  -  P  -  P  P  P  -  P  P  P",
  "set aside by the person": "-  -  -  P  P  -  P  -  -  -  -  -  -  -  -",
  answered: "-  -  -  -  -  -  -  -  -  -  -  -  -  -  -",
  stopped: "-  -  -  P  P  -  P  -  -  -  -  -  -  -  -",
  // A reload drops a held skill command: the question stays on its line.
  "skill command held": "-  -  -  P  P  -  P  -  -  P  P  -  -  -  -",
  "skill command held, then a turn stopped": "-  -  -  P  P  -  P  -  -  -  -  -  -  -  -",
  "skill command steered, unread": "-  -  -  P  P  -  P  -  -  -  -  -  -  -  -",
  "skill command read, turn running": "P  -  -  P  P  -  P  -  -  P  P  -  -  -  -",
};

/** How many files share the table's rows. */
export const SHARDS = 4;

/**
 * The tests of every SHARDS-th row of the table, from row `shard`, each state against every event. The first file also
 * runs the test of an unread request.
 * @param {number} shard from 1 to SHARDS
 */
export function explainStateTests(shard) {
  assert.ok(Number.isInteger(shard) && shard >= 1 && shard <= SHARDS, `shard ${shard} is not one of 1 to ${SHARDS}`);
  // A file left out would leave its rows untested.
  for (let n = 1; n <= SHARDS; n++) {
    const file = new URL(`../unit/explain-states-${n}.test.mjs`, import.meta.url);
    assert.ok(existsSync(file), `${fileURLToPath(file)} runs row ${n} of every ${SHARDS}`);
  }
  const events = Object.keys(EVENTS);
  Object.entries(EXPECTED).forEach(([state, row], place) => {
    const marks = row.split(/\s+/);
    assert.equal(marks.length, events.length, state);
    if (place % SHARDS !== shard - 1) return;
    events.forEach((event, i) => {
      test(`${state} × ${event}: ${marks[i] === "P" ? "on screen" : "not on screen"}`, async () => {
        let f = await STATES[/** @type {keyof typeof STATES} */ (state)]();
        f = (await EVENTS[/** @type {keyof typeof EVENTS} */ (event)](f)) ?? f;
        await settle();
        assert.equal(storageOnScreen(f), marks[i] === "P", f.screen());
        /** @type {any} */ (f).check?.(f);
      });
    });
  });
  if (shard !== 1) return;

  test("an unread request: the turn that ends starts the explaining turn, and that turn's end brings the panel back", async () => {
    const f = await STATES["requested, unread"]();
    turnEnds(f);
    await settle();
    assert.ok(!storageOnScreen(f), "the turn that ended had not read the request");
    const sent = f.messages.filter((/** @type {any} */ m) => m.message.customType === "pi-decisions-explain");
    assert.deepEqual(sent.at(-1)?.options, { triggerTurn: true }, "the request starts the explaining turn");
    f.state.set("streaming");
    turnEnds(f);
    await settle();
    assert.ok(storageOnScreen(f), f.screen());
  });
}
