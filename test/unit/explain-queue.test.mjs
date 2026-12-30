// When an explained question's panel comes back. The rule: it comes back by itself when the explaining turn ends
// normally, as soon as no other panel is on screen; if you stop that turn, it stays on its line above the prompt until Option+D, a click on the line, or /question. And an Explain
// request that reaches the conversation after a stop is never announced as an answer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { REGION, STORAGE } from "../helpers/fixtures.mjs";
import { instance, settle } from "../helpers/pi-session.mjs";

const EXPLAIN = String(STORAGE.options.length + 2);
const ESC_PRESS = "\x1b[27u";
let calls = 0;
const ask = (/** @type {any} */ f, /** @type {any} */ question = STORAGE) =>
  f.tools.get("decision_ask").execute(`er-${++calls}`, { questions: [question] }, undefined, undefined, f.ctx);

/** Asks the storage question and chooses Explain on it; it is then set aside, waiting for the turn to end. */
async function explained(/** @type {any} */ f) {
  await ask(f);
  await f.type([EXPLAIN, "\r"]);
  await settle();
  assert.match(f.screen(), /Which storage.*to answer/, "set aside while the agent explains");
}

test("the explaining turn ends while another panel is open: the explained panel comes back when that one closes", async () => {
  const f = instance();
  await explained(f);
  // The agent asks another question during the explaining turn.
  void ask(f, REGION);
  await settle();
  assert.match(f.screen(), /Which region/, "the new question's panel is on screen");
  f.emit("agent_settled", { aborted: false });
  await settle();
  assert.match(f.screen(), /Which region/, "it waits while the other panel is open");
  await f.type(["\r"]);
  await settle();
  assert.match(f.screen(), /Which storage[\s\S]*1\. Memory/, "back once the other panel closed");
});

test("the other panel is closed with Escape: the explained panel comes back", async () => {
  const f = instance();
  await explained(f);
  void ask(f, REGION);
  await settle();
  f.emit("agent_settled", { aborted: false });
  await f.type([ESC_PRESS]);
  await settle();
  assert.match(f.screen(), /Which storage[\s\S]*1\. Memory/);
});

test("the explaining turn ends before the other question opens: the explained panel comes back first, the other waits", async () => {
  const f = instance();
  await explained(f);
  f.emit("agent_settled", { aborted: false });
  await settle();
  assert.match(f.screen(), /Which storage[\s\S]*1\. Memory/);
  void ask(f, REGION);
  await settle();
  assert.match(f.screen(), /Which storage[\s\S]*1 more waiting/, "the new question waits its turn");
});

/** Asks the storage and region questions and chooses Explain on both; both wait on the line. */
async function twoExplained(/** @type {any} */ f) {
  await explained(f);
  void ask(f, REGION);
  await f.type([String(REGION.options.length + 2), "\r"], 3);
  await settle();
  assert.match(f.screen(), /DECISION:.*to answer · 1 more/, "both wait on the line");
}

test("two explained questions: the first explained comes back when the turn ends, the other keeps its line", async () => {
  const f = instance();
  await twoExplained(f);
  f.emit("agent_settled", { aborted: false });
  await settle();
  assert.match(f.screen(), /Which storage[\s\S]*1\. Memory/, "the question explained first is back");
  assert.doesNotMatch(f.screen(), /waiting/, "the other is not queued behind it");
});

test("two explained questions: the first is answered, then the second comes back", async () => {
  const f = instance();
  await twoExplained(f);
  f.emit("agent_settled", { aborted: false });
  await settle();
  await f.type(["1", "\r"]);
  await settle();
  assert.match(f.screen(), /Which region[\s\S]*1\. East/, "the second is back once the first closed");
});
