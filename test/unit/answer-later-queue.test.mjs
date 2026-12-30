// One queue for the screen, in the Desk: a form set aside gives up its turn, so the next question shows and can be
// answered while the first waits set aside, whether it was set aside with Escape or came back set aside after a reload.
import assert from "node:assert/strict";
import { test } from "node:test";
import { REGION, STORAGE } from "../helpers/fixtures.mjs";
import { ask, chatOn, DOWN, ENTER, instance, records, SET_ASIDE, session, settle } from "../helpers/pi-session.mjs";

const ALT_D = "\x1bd";
const storage = /Which storage should the cache use\?/;
const region = /Which region should serve it\?/;

/** Waits until the screen matches. @param {any} f @param {RegExp} pattern */
async function until(f, pattern) {
  for (let i = 0; i < 400 && !pattern.test(f.screen()); i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.match(f.screen(), pattern);
}

/** Waits for a question's panel, then sends the keys. @param {any} f @param {RegExp} question @param {string[]} keys */
async function answer(f, question, keys) {
  await until(f, question);
  await until(f, /\b1\. /);
  for (const key of keys) f.send(key);
  await settle();
}

/** With A set aside, B is asked, shown and answered; then A is brought back and answered. @param {any} f */
async function bWhileASetAside(f) {
  assert.match(f.screen(), storage, "A's reminder line");
  const b = ask(f, { questions: [REGION] });
  await answer(f, region, [DOWN, ENTER]);
  assert.match((await b).content[0].text, /picked: "West"/, "B's answer reaches the model");
  assert.ok(records(f.s).some((r) => region.test(r) && r.includes("\n> West\n")));
  await until(f, storage);
  assert.deepEqual(f.send(ALT_D), { consume: true });
  // It comes back on the row it was left on, the last; 1 selects Memory.
  await answer(f, storage, ["1", ENTER]);
  assert.ok(records(f.s).some((r) => storage.test(r) && r.includes("\n> Memory\n")));
  assert.equal(records(f.s).length, 2);
}

test("a question asked while another is set aside with Escape shows and is answered; the first comes back after", async () => {
  const f = instance();
  const a = ask(f, { questions: [STORAGE] });
  await answer(f, storage, SET_ASIDE);
  await bWhileASetAside(f);
  assert.match((await a).content[0].text, /picked: "Memory"/);
});

test("after a reload brings a question back set aside, the next question shows and is answered", async () => {
  const s = session();
  const first = instance(s);
  void ask(first, { questions: [STORAGE] });
  await answer(first, storage, SET_ASIDE);
  first.stop();
  const second = instance(s);
  await settle();
  await bWhileASetAside(second);
});

test("after a reload brings another package's question back set aside, the next question shows", async () => {
  const s = session();
  const first = instance(s);
  first.events.emit("decision-request", {
    schema: "decision-request.v1",
    requestId: "r-1",
    from: "example",
    ...STORAGE,
  });
  await answer(first, storage, SET_ASIDE);
  first.stop();
  const second = instance(s);
  await settle();
  await bWhileASetAside(second);
});

test("a question asked while a /question panel is open waits, counted as waiting, then shows", async () => {
  const f = instance();
  const a = ask(f, { questions: [STORAGE] });
  await answer(f, storage, chatOn(STORAGE));
  await a;
  await f.run("question");
  await until(f, storage);
  assert.doesNotMatch(f.screen(), /more waiting/);
  const b = ask(f, { questions: [REGION] });
  await settle();
  assert.match(f.screen(), storage);
  assert.match(f.screen(), /1 more waiting/, "the open panel counts the question waiting");
  await answer(f, storage, [ENTER]);
  await until(f, region);
  assert.doesNotMatch(f.screen(), /more waiting/);
  await answer(f, region, [ENTER]);
  assert.match((await b).content[0].text, /picked: "East"/);
  assert.equal(records(f.s).length, 2);
});
