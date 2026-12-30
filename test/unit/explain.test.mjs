// Every question has an "Explain" row, below "Type your own answer" and above "Chat about this instead". Choosing it
// files nothing, sets the question aside, and asks the agent to explain the question again in plain words: through
// the wait-what skill when Pi has one by that name, and otherwise with the built-in instruction. The panel comes back
// when that turn ends.
import assert from "node:assert/strict";
import { test } from "node:test";
import { explainText } from "../../extensions/decisions.ts";
import { CHAT_ROW, EXPLAIN_ROW, PLAIN, press, questionCard, rows, startState, TYPE_ROW } from "../../lib/card.mjs";
import { form, REGION, STORAGE } from "../helpers/fixtures.mjs";
import { instance, records, session, settle } from "../helpers/pi-session.mjs";

test("Explain carries complete background, option effects and recommendation for model and bus questions", () => {
  const context = "The local cache is full. Disk space was measured at 80 GB.";
  for (const from of ["model", "example-provider"]) {
    const f = form({ from, context, questions: [STORAGE] });
    const text = explainText(f, 0);
    assert.ok(text.includes(context));
    for (const option of STORAGE.options) {
      assert.ok(text.includes(option.label));
      assert.ok(text.includes(option.description));
    }
    assert.match(text, /Recommended: "Memory"/);
    assert.match(text, /why the answer is needed/);
    assert.match(text, /changes in practice/);
  }
});

const single = form();
const ask = (/** @type {any} */ f) =>
  f.tools.get("decision_ask").execute("explain-1", { questions: [STORAGE] }, undefined, undefined, f.ctx);
// The storage question's rows: 1 Memory, 2 Disk, 3 Type your own answer, 4 Explain, 5 Chat about this instead.
const EXPLAIN = String(STORAGE.options.length + 2);

test("the Explain row sits between the typed answer and the chat row, on every question", () => {
  assert.deepEqual(rows(single.questions[0]), ["Memory", "Disk", TYPE_ROW, EXPLAIN_ROW, CHAT_ROW]);
  assert.equal(EXPLAIN_ROW, "Explain");
  const panel = questionCard(PLAIN, single, startState(single), 80).join("\n");
  assert.match(panel, /3\. Type your own answer[\s\S]*4\. Explain[\s\S]*5\. Chat about this instead/);
  const next = press(single, startState(single), EXPLAIN);
  assert.equal(press(single, next.state, "enter").result?.kind, "explain");
});

test("without the wait-what skill, Explain files nothing, sets the question aside and sends the built-in instruction", async () => {
  const f = instance();
  await ask(f);
  await f.type([EXPLAIN, "\r"]);
  await settle();
  assert.equal(records(f.s).length, 0, "nothing filed");
  assert.match(f.screen(), /DECISION: Which storage should the cache use\? · .*(Option|Alt)\+D to answer/, "set aside");
  const sent = f.messages.filter((m) => m.message.customType === "pi-decisions-explain");
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].options, { triggerTurn: true });
  const text = sent[0].message.content;
  assert.match(text, /Which storage should the cache use\?/);
  assert.match(text, /plain words/);
  assert.match(text, /Memory[\s\S]*Disk/, "names each option");
  assert.match(text, /stays open/);
  assert.equal(f.userMessages.length, 0);
  // The question is still answerable.
  await f.run("answer", "Disk");
  assert.equal(records(f.s).length, 1);
});

test("with the wait-what skill, Explain loads it through Pi's skill command, with the instruction after it", async () => {
  const f = instance(session(), { skills: ["wait-what"] });
  await ask(f);
  await f.type([EXPLAIN, "\r"]);
  await settle();
  assert.equal(f.userMessages.length, 1);
  const [{ content, options }] = f.userMessages;
  assert.match(content, /^\/skill:wait-what /);
  assert.match(content, /Which storage should the cache use\?/);
  assert.deepEqual(options, { expandPromptTemplates: true });
  assert.equal(f.messages.filter((m) => m.message.customType === "pi-decisions-explain").length, 0);
});

test("the panel comes back when the explaining turn ends", async () => {
  const f = instance();
  await ask(f);
  await f.type([EXPLAIN, "\r"]);
  await settle();
  assert.match(f.screen(), /to answer/);
  f.emit("agent_settled", { aborted: false });
  await settle();
  assert.match(f.screen(), /1\. Memory/, "the panel is back");
});

test("with the wait-what skill, Explain chosen during a compaction loads the skill once the compaction ends", async () => {
  const f = instance(session(), { skills: ["wait-what"] });
  await ask(f);
  f.state.set("compacting");
  await f.type([EXPLAIN, "\r"]);
  await settle();
  assert.equal(f.userMessages.length, 0, "nothing is sent while Pi compacts");
  assert.equal(f.messages.filter((m) => m.message.customType === "pi-decisions-explain").length, 0);
  // Pi ends the compaction after session_compact returns, and only then takes a prompt.
  f.emit("session_compact");
  f.state.set("idle");
  await settle();
  assert.equal(f.userMessages.length, 1);
  const [{ content, options }] = f.userMessages;
  assert.match(content, /^\/skill:wait-what [\s\S]*Which storage should the cache use\?/);
  assert.deepEqual(options, { expandPromptTemplates: true });
  assert.equal(f.messages.filter((m) => m.message.customType === "pi-decisions-explain").length, 0);
});

/** Asks the storage question with the wait-what skill and chooses Explain while Pi compacts: the command is held. */
async function explainedWhileCompacting() {
  const f = instance(session(), { skills: ["wait-what"] });
  void ask(f);
  f.state.set("compacting");
  await f.type([EXPLAIN, "\r"]);
  await settle();
  assert.equal(f.userMessages.length, 0, "held while Pi compacts");
  return f;
}

test("a turn that ends while the skill command is still held is not the explaining turn", async () => {
  const f = await explainedWhileCompacting();
  // Auto-compaction ends a run: the run settles before the compaction's end sends the held command.
  f.state.set("idle");
  f.emit("agent_settled", { aborted: false });
  await settle();
  assert.doesNotMatch(f.screen(), /1\. Memory/, "still on its line: the request was never sent");
  f.emit("session_compact");
  await settle();
  assert.equal(f.userMessages.length, 1, "sent once the compaction ended");
  f.emit("agent_settled", { aborted: false });
  await settle();
  assert.match(f.screen(), /Which storage[\s\S]*1\. Memory/, "back when the explaining turn ends");
});

test("a question answered while its skill command is held drops the command", async () => {
  const f = await explainedWhileCompacting();
  await f.run("answer", "Disk");
  assert.equal(records(f.s).length, 1);
  f.emit("session_compact");
  f.state.set("idle");
  await settle();
  assert.equal(f.userMessages.length, 0, "no request to explain a question already answered");
});

test("a question brought back while its skill command is held drops the command", async () => {
  const f = await explainedWhileCompacting();
  f.send("\x1b[100;3u");
  await settle();
  assert.match(f.screen(), /1\. Memory/, "brought back with Option+D");
  f.emit("session_compact");
  f.state.set("idle");
  await settle();
  assert.equal(f.userMessages.length, 0, "the request said the question stays set aside, which is no longer so");
});

test("with the skill, a turn that ends before it read the steered command is not the explaining turn", async () => {
  const f = instance(session(), { skills: ["wait-what"] });
  void ask(f);
  f.state.set("streaming");
  await f.type([EXPLAIN, "\r"]);
  await settle();
  assert.equal(f.userMessages[0]?.options?.deliverAs, "steer");
  f.state.set("idle");
  f.emit("agent_settled", { aborted: false });
  await settle();
  assert.doesNotMatch(f.screen(), /1\. Memory/, "the turn ended without reading the request");
  f.state.set("streaming");
  f.consume();
  f.state.set("idle");
  f.emit("agent_settled", { aborted: false });
  await settle();
  assert.match(f.screen(), /Which storage[\s\S]*1\. Memory/, "back when the turn that read it ends");
});

const REGION_EXPLAIN = String(REGION.options.length + 2);
const explainRequests = (/** @type {any} */ f) =>
  f.messages.filter((/** @type {any} */ m) => m.message.customType === "pi-decisions-explain");

/** Both questions explained with the skill while Pi compacts: two skill commands held, storage's first. */
async function twoHeld() {
  const f = await explainedWhileCompacting();
  void f.tools.get("decision_ask").execute("explain-2", { questions: [REGION] }, undefined, undefined, f.ctx);
  await f.type([REGION_EXPLAIN, "\r"], 3);
  await settle();
  assert.equal(f.userMessages.length, 0, "both held");
  return f;
}

test("a skill command that cannot be sent falls back to the built-in request at once", async () => {
  const f = instance(session(), { skills: ["wait-what"] });
  void ask(f);
  f.faults.prompts = 1;
  await f.type([EXPLAIN, "\r"]);
  await settle();
  assert.equal(f.userMessages.length, 0);
  assert.equal(explainRequests(f).length, 1, "the built-in request went instead");
  assert.deepEqual(explainRequests(f)[0].options, { triggerTurn: true });
  f.emit("agent_settled", { aborted: false });
  await settle();
  assert.match(f.screen(), /Which storage[\s\S]*1\. Memory/, "back when the turn that read the request ends");
});

test("a held skill command that cannot be sent falls back, and the commands held behind it still go", async () => {
  const f = await twoHeld();
  f.faults.prompts = 1;
  f.emit("session_compact");
  f.state.set("idle");
  await settle();
  assert.equal(explainRequests(f).length, 1, "the storage question's request went as the built-in one");
  assert.match(explainRequests(f)[0].message.content, /Which storage/);
  assert.equal(f.userMessages.length, 1, "the region question's skill command still went");
  assert.match(f.userMessages[0].content, /Which region/);
  f.emit("turn_start");
  await settle();
  assert.equal(f.userMessages.length + explainRequests(f).length, 2, "nothing is sent twice");
  f.emit("agent_settled", { aborted: false });
  await settle();
  assert.match(f.screen(), /Which storage[\s\S]*1\. Memory/, "the storage question is back first");
});

test("when no skill command can be sent, every held Explain goes as the built-in request", async () => {
  const f = await twoHeld();
  f.faults.prompts = Number.POSITIVE_INFINITY;
  f.emit("session_compact");
  f.state.set("idle");
  await settle();
  assert.equal(f.userMessages.length, 0);
  assert.equal(explainRequests(f).length, 2, "both went as built-in requests");
  f.emit("turn_start");
  await settle();
  assert.equal(explainRequests(f).length, 2, "nothing is left held to send again");
});

test("when neither the skill command nor the built-in request can be sent, the person is told", async () => {
  const f = instance(session(), { skills: ["wait-what"] });
  void ask(f);
  await f.type([EXPLAIN]);
  // From Explain on, every prompt and every entry fails, as in a session being replaced.
  f.faults.prompts = Number.POSITIVE_INFINITY;
  f.faults.appends = Number.POSITIVE_INFINITY;
  f.send("\r");
  await settle();
  assert.ok(
    f.notes.some((/** @type {string} */ n) => /could not be sent/.test(n)),
    `told: ${JSON.stringify(f.notes)}`,
  );
  f.faults.appends = 0;
  f.emit("agent_settled", { aborted: false });
  await settle();
  assert.match(f.screen(), /Which storage.*to answer/, "it stays on its line until the person brings it back");
});

// A held command's stage cleared before it is sent: by a stop. The person asked for the
// explanation, so the request still goes when the compaction ends, by the skill or by the built-in request when Pi
// refuses the skill command; the question stays on its line, because the stop was the person's.
const CLEARS = {
  "a stopped turn": async (/** @type {any} */ f) => {
    f.emit("agent_settled", { aborted: true });
    await settle();
  },
};
for (const [clear, act] of Object.entries(CLEARS)) {
  for (const refused of [true, false]) {
    test(`a held skill command after ${clear}, ${refused ? "refused" : "accepted"}: the request goes, the question stays on its line`, async () => {
      const f = await explainedWhileCompacting();
      await act(f);
      f.faults.prompts = refused ? 1 : 0;
      f.emit("session_compact");
      f.state.set("idle");
      await settle();
      if (refused) {
        assert.equal(f.userMessages.length, 0);
        assert.equal(explainRequests(f).length, 1, "the built-in request went in place of the skill command");
      } else {
        assert.equal(f.userMessages.length, 1, "the skill command went");
        assert.equal(explainRequests(f).length, 0);
      }
      // The turn that read the request ends normally.
      f.emit("agent_settled", { aborted: false });
      await settle();
      assert.doesNotMatch(f.screen(), /1\. Memory/, "not back by itself");
      assert.match(f.screen(), /DECISION:.*to answer/, "on its line");
    });
  }
}
