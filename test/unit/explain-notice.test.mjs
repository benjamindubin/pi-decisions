// When an explained question's panel comes back. The rule: it comes back by itself when the explaining turn ends
// normally, as soon as no other panel is on screen; if you stop that turn, it stays on its line above the prompt until Option+D, a click on the line, or /question. And an Explain
// request that reaches the conversation after a stop is never announced as an answer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { STORAGE } from "../helpers/fixtures.mjs";
import { instance, session, settle } from "../helpers/pi-session.mjs";

const EXPLAIN = String(STORAGE.options.length + 2);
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

test("an Explain request read after a stop is not announced as an answer", async () => {
  const f = instance(session(), { idle: false });
  await explained(f);
  // The running turn never read the request; the person stops it.
  f.state.set("idle");
  f.emit("agent_settled", { aborted: true });
  await settle();
  assert.ok(
    f.notes.every((n) => !/your answer/i.test(n)),
    `no notice calls the request an answer: ${JSON.stringify(f.notes)}`,
  );
  assert.ok(
    f.notes.some((n) => /request to explain the question is in the conversation/.test(n)),
    "the notice says what is true: the request is there",
  );
});

test("an answer read after a stop is still announced", async () => {
  const f = instance(session(), { idle: false });
  await ask(f);
  await f.type(["\r"]);
  await settle();
  f.state.set("idle");
  f.emit("agent_settled", { aborted: true });
  await settle();
  assert.ok(f.notes.some((n) => /your answer is in the conversation/.test(n)));
});
