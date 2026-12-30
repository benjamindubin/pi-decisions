// Answering later, continued: one panel on screen at a time, a brought-back form submitted with only some answers, the
// reminder line for forms set aside, the /decisions hint, delivery while the model works, and answers rebuilt from the
// session after a reload.
import assert from "node:assert/strict";
import { test } from "node:test";
import { quote } from "../../lib/record.mjs";
import { REGION, STORAGE } from "../helpers/fixtures.mjs";
import {
  ask,
  chatOn,
  DOWN,
  ENTER,
  ESC,
  instance,
  RIGHT,
  records,
  SET_ASIDE,
  session,
  settle,
} from "../helpers/pi-session.mjs";

const ALT_D = "\x1bd";
const storage = /Which storage should the cache use\?/;
const region = /Which region should serve it\?/;

/** Waits until the screen matches. @param {any} f @param {RegExp} pattern */
async function until(f, pattern) {
  for (let i = 0; i < 400 && !pattern.test(f.screen()); i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.match(f.screen(), pattern);
}

/** Waits for the panel of a question, then sends the keys. @param {any} f @param {RegExp} question @param {string[]} keys */
async function answer(f, question, keys) {
  await until(f, question);
  await until(f, /\b1\. /);
  for (const key of keys) f.send(key);
  await settle();
}

/**
 * Asks a question and closes it with "Chat about this instead". The model is told the person chose to talk; the
 * messages these tests count start after that one.
 * @param {any} f @param {any[]} questions
 */
async function askAndClose(f, questions) {
  const running = ask(f, { questions });
  await answer(f, questions[0] === STORAGE ? storage : region, chatOn(questions[0]));
  assert.match((await running).content[0].text, /talk about/);
  f.messages.length = 0;
}

test("a question asked while a /question panel is open waits; each is answered in turn and filed once", async () => {
  const f = instance();
  await askAndClose(f, [STORAGE]);
  await f.run("question");
  await until(f, storage);
  const second = ask(f, { questions: [REGION] });
  await settle();
  assert.match(f.screen(), storage, "the open panel stays on screen");
  assert.doesNotMatch(f.screen(), region);
  await answer(f, storage, [ENTER]);
  await answer(f, region, [DOWN, ENTER]);
  assert.match((await second).content[0].text, /picked: "West"/);
  const filed = records(f.s);
  assert.equal(filed.length, 2);
  assert.ok(filed.find((r) => storage.test(r))?.includes("\n> Memory\n"));
  assert.ok(filed.find((r) => region.test(r))?.includes("\n> West\n"));
});

test("a brought-back form submitted with nothing answered files nothing, tells nothing, and stays answerable", async () => {
  const f = instance();
  await askAndClose(f, [STORAGE, REGION]);
  await f.run("question");
  await answer(f, storage, [RIGHT, RIGHT, ENTER]);
  assert.equal(records(f.s).length, 0);
  assert.equal(f.messages.length, 0);
  await f.run("decisions");
  assert.match(f.notes.at(-1) ?? "", /1\. waiting: Which storage should the cache use\? \| Which region/);
});

test("a brought-back form submitted with some answers files and tells only those", async () => {
  const f = instance();
  await askAndClose(f, [STORAGE, REGION]);
  await f.run("question");
  await answer(f, storage, [ENTER, RIGHT, ENTER]);
  assert.equal(records(f.s).length, 1);
  assert.equal(f.messages.length, 1);
  assert.match(f.messages[0].message.content, storage);
  assert.doesNotMatch(f.messages[0].message.content, region);
  assert.doesNotMatch(f.card(), /No answer/);
  await f.run("answer", "West");
  assert.equal(records(f.s).length, 2, "the question left is still answerable");
});

test("an older question set aside after the last one is answered: the line, Alt+D and a click bring it back", async () => {
  const f = instance();
  await askAndClose(f, [STORAGE]);
  const newer = ask(f, { questions: [REGION] });
  await answer(f, region, [ENTER]);
  await newer;
  await f.run("question", "1");
  await answer(f, storage, SET_ASIDE);
  assert.match(f.screen(), storage, "the line names the question set aside");
  assert.deepEqual(f.send(ALT_D), { consume: true });
  await answer(f, storage, SET_ASIDE);
  const line = f.widgets.get("pi-decisions")(
    {},
    {
      fg: (/** @type {any} */ _c, /** @type {any} */ t) => t,
      bold: (/** @type {any} */ t) => t,
      style: (/** @type {any} */ t) => t,
    },
  );
  assert.deepEqual(line.handleMouse({ type: "click", button: "left", x: 3, y: 0 }), { handled: true });
  await answer(f, storage, ["2", ENTER]);
  assert.ok(records(f.s).some((r) => storage.test(r) && r.includes("\n> Disk\n")));
});

test("answering the newest with /answer while an older one is set aside leaves the older one reachable", async () => {
  const f = instance();
  await askAndClose(f, [STORAGE]);
  await f.run("question");
  await answer(f, storage, SET_ASIDE);
  const newer = ask(f, { questions: [REGION] });
  await answer(f, region, chatOn(REGION));
  await newer;
  await f.run("answer", "West");
  assert.ok(records(f.s).some((r) => region.test(r) && r.includes("\n> West\n")));
  assert.match(f.screen(), storage);
  assert.deepEqual(f.send(ALT_D), { consume: true });
  await answer(f, storage, ["1", ENTER]);
  assert.ok(records(f.s).some((r) => storage.test(r) && r.includes("\n> Memory\n")));
});

test("with two forms set aside, answering one keeps the reminder line for the other", async () => {
  const f = instance();
  await askAndClose(f, [STORAGE]);
  await f.run("question");
  await answer(f, storage, SET_ASIDE);
  const second = ask(f, { questions: [REGION] });
  await answer(f, region, SET_ASIDE);
  assert.match(f.screen(), region, "the line names the most recent set aside");
  f.send(ALT_D);
  await answer(f, region, [ENTER]);
  await second;
  assert.match(f.screen(), storage, "the other form keeps its line");
  assert.match(f.screen(), /to answer/);
});

test("the /decisions hint names /answer only when /answer would answer question 1", async () => {
  const one = instance();
  await askAndClose(one, [STORAGE]);
  await one.run("decisions");
  assert.match(one.notes.at(-1) ?? "", /\/answer YOUR WORDS answers question 1\./);
  const answered = instance();
  await askAndClose(answered, [STORAGE]);
  const newer = ask(answered, { questions: [REGION] });
  await answer(answered, region, [ENTER]);
  await newer;
  await answered.run("decisions");
  assert.doesNotMatch(answered.notes.at(-1) ?? "", /\/answer/);
  assert.match(answered.notes.at(-1) ?? "", /\/question 1 brings its panel back\./);
  const several = instance();
  await askAndClose(several, [STORAGE, REGION]);
  await several.run("decisions");
  assert.doesNotMatch(several.notes.at(-1) ?? "", /\/answer/);
  assert.match(several.notes.at(-1) ?? "", /\/question 1 brings its panel back\./);
});

test("while the model works, /answer, /question and /decide reach it as steering messages", async () => {
  // The /question answer is checked first, since askAndClose starts the count again.
  const f = instance(session(), { idle: false });
  await askAndClose(f, [REGION]);
  await f.run("question");
  await answer(f, region, [ENTER]);
  assert.deepEqual(
    f.messages.map((m) => m.options),
    [{ deliverAs: "steer" }],
  );
  await askAndClose(f, [STORAGE]);
  await f.run("answer", "Disk");
  await f.run("decide", "Use one region.");
  assert.equal(f.messages.length, 2, "the /answer and the /decide since the last panel closed");
  for (const m of f.messages) assert.deepEqual(m.options, { deliverAs: "steer" });
});

/** A session whose question was answered, then a new instance in it. @param {(f: any) => Promise<void>} answerIt */
async function reloadedAfter(answerIt) {
  const s = session();
  const first = instance(s);
  await answerIt(first);
  await settle();
  first.stop();
  const second = instance(s);
  await settle();
  await second.run("answer", "Disk after the reload");
  assert.match(second.notes.at(-1) ?? "", /already answered/);
  await second.run("question");
  assert.match(second.notes.at(-1) ?? "", /already answered/);
  assert.equal(records(s).length, 1, "nothing filed again");
  assert.equal(second.messages.length, 0);
}

test("after a reload, a question answered in the panel is already answered", async () => {
  await reloadedAfter(async (f) => {
    const running = ask(f, { questions: [STORAGE] });
    await answer(f, storage, [ENTER]);
    await running;
  });
});

test("after a reload, a question answered with /answer is already answered", async () => {
  await reloadedAfter(async (f) => {
    await askAndClose(f, [STORAGE]);
    await f.run("answer", "Memory");
  });
});

test("the words after /answer and /decide are kept exactly, apart from line breaks at the end", async () => {
  const f = instance();
  await askAndClose(f, [STORAGE]);
  await f.run("answer", " \tDisk, then memory  \n");
  assert.ok(records(f.s)[0].includes(`\n${quote(" \tDisk, then memory  ")}\n`));
  await f.run("decide", "Keep it.\t\r\n");
  assert.ok(records(f.s).some((r) => r.includes(`\n${quote("Keep it.\t")}\n`)));
});

test("/question N accepts spaces around the number", async () => {
  const f = instance();
  await askAndClose(f, [STORAGE]);
  await f.run("question", " 1 ");
  await answer(f, storage, [ESC]);
  await f.run("question", "  1");
  await answer(f, storage, [ENTER]);
  assert.equal(records(f.s).length, 1);
});

test("a repeat of the tool call returns its first outcome, before and after a reload, though answered later", async () => {
  const s = session();
  const first = instance(s);
  const call = (/** @type {any} */ f) =>
    f.tools.get("decision_ask").execute("call-repeat", { questions: [STORAGE] }, undefined, undefined, f.ctx);
  assert.match((await call(first)).content[0].text, /^Asked\. /);
  await answer(first, storage, chatOn(STORAGE));
  const closed = first.messages.find((/** @type {any} */ m) => /talk about/.test(m.message.content)).message.content;
  await first.run("answer", "Disk");
  const again = (await call(first)).content[0].text;
  assert.equal(again, `Already answered in this session.\n${closed}`);
  first.stop();
  const second = instance(s);
  await settle();
  assert.equal((await call(second)).content[0].text, again);
  assert.equal(records(s).length, 1);
});
