// A question whose panel went away without an answer stays answerable: /answer YOUR WORDS answers the last question in
// the person's words, /question brings its panel back, and /decide YOUR WORDS files a decision that answers no question.
// Each is filed once, against the right question, delivered to the model once, and survives a reload or a restart.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { quote } from "../../lib/record.mjs";
import { CHECKS, REGION, STORAGE, tempDir } from "../helpers/fixtures.mjs";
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

// Every way a panel ends with no answer: set aside with Esc, "Chat about this instead".
const ENDINGS = /** @type {const} */ ({ escape: [ESC], chat: [DOWN, DOWN, DOWN, DOWN, ENTER] });

for (const [ending, keys] of Object.entries(ENDINGS)) {
  test(`a question ${ending} without an answer is answered by /answer in the person's exact words, once`, async () => {
    const f = instance();
    const running = ask(f, { questions: [STORAGE] });
    await f.type([...keys]);
    await settle();
    const words = "Disk, but only\tfor pages over 1 MB";
    await f.run("answer", words);
    const [record] = records(f.s);
    assert.equal(records(f.s).length, 1, "filed once");
    assert.ok(record.includes(`\n${quote(words)}\n`), "the words byte for byte");
    assert.match(record, /^question_id: "q-/m);
    assert.match(record, /^# Which storage should the cache use\?$/m);
    assert.match(record, /^answer_kind: "typed"$/m);
    const said = JSON.stringify(words);
    if (ending !== "chat") {
      // A question set aside is still open: the answer reaches the model as its answer, once.
      assert.match((await running).content[0].text, new RegExp(`typed: ${literal(said)}`));
      assert.equal(f.messages.length, 1);
    } else {
      // The model heard that the person chose to talk instead, then hears the answer given later, once.
      assert.match((await running).content[0].text, /talk about/);
      assert.equal(f.messages.length, 2, "delivered to the model once");
      const message = f.messages[1];
      assert.match(message.message.content, /Which storage should the cache use\?/);
      assert.ok(message.message.content.includes(`typed: ${said}`));
      assert.match(message.message.content, /You do not need to file it/);
      assert.deepEqual(message.options, { triggerTurn: true });
    }
    // The card names the question and shows the words.
    const card = f.card();
    assert.match(card, /Which storage should the cache use\?/);
    assert.match(card, /Disk, but only for pages over 1 MB/);
    // A second /answer files nothing and shows the filed answer.
    await f.run("answer", "Memory after all");
    assert.equal(records(f.s).length, 1);
    assert.match(f.notes.at(-1) ?? "", /already answered/i);
    assert.match(f.notes.at(-1) ?? "", /Disk, but only/);
  });
}

/** @param {string} text */
function literal(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("/question brings back a question left for the chat, with its options; it is answered in the panel once", async () => {
  const f = instance();
  const running = ask(f, { questions: [STORAGE] });
  await f.type(chatOn(STORAGE));
  await running;
  await f.run("question");
  assert.match(f.screen(), /1\. Memory/);
  assert.match(f.screen(), /2\. Disk/);
  await f.type([DOWN, ENTER], 2);
  await settle();
  assert.equal(records(f.s).length, 1);
  assert.ok(records(f.s)[0].includes("\n> Disk\n"));
  assert.equal(f.messages.length, 2, "the chat, then the answer");
  assert.ok(f.messages[1].message.content.includes('picked: "Disk"'));
  await f.run("question");
  assert.match(f.notes.at(-1) ?? "", /already answered/i);
});

test("Alt+D, while a question is set aside, does what /question does", async () => {
  const f = instance();
  const running = ask(f, { questions: [STORAGE] });
  await f.type(SET_ASIDE);
  await settle();
  assert.match(f.screen(), /Which storage should the cache use\?/);
  assert.deepEqual(f.send("\x1bd"), { consume: true });
  // Opened once as a panel, once as the set-aside line, and again as the panel.
  await f.type(["1", ENTER], 3);
  assert.match((await running).content[0].text, /picked: "Memory"/);
});

test("words with line breaks, tabs and control characters are filed exactly and drawn safely", async () => {
  const f = instance();
  const running = ask(f, { questions: [STORAGE] });
  await f.type(chatOn(STORAGE));
  await running;
  const words = "Disk.\nKeep a copy\tin memory.\u0007 \u001b[31mred\u001b[0m\r\nend";
  await f.run("answer", words);
  assert.ok(records(f.s)[0].includes(`\n${quote(words)}\n`));
  const card = f.card(80);
  assert.ok(!card.includes("\u001b"), "no escape reaches the screen");
  for (const line of card.split("\n")) assert.ok([...line].length <= 80, line);
  assert.ok(f.messages.at(-1).message.content.includes(JSON.stringify(words)));
});

test("in a form of several questions, /answer answers the one question left, and otherwise opens the panel", async () => {
  const f = instance();
  const running = ask(f, { questions: [STORAGE, REGION] });
  await f.type(chatOn(STORAGE));
  await running;
  await f.run("answer", "West");
  assert.equal(records(f.s).length, 0, "two questions are left: nothing is filed");
  assert.match(f.notes.at(-1) ?? "", /2 questions/);
  assert.match(f.screen(), /Which storage should the cache use\?/, "the panel is open");
  // Answer the first in the panel and submit from the review page with the second unanswered.
  await f.type([ENTER, RIGHT, ENTER], 2);
  await settle();
  assert.equal(records(f.s).length, 1);
  await f.run("answer", "West, near the users");
  const filed = records(f.s);
  assert.equal(filed.length, 2);
  const region = filed.find((r) => r.includes("# Which region should serve it?")) ?? "";
  assert.ok(region.includes("\n> West, near the users\n"));
  assert.match(region, /^position: "2 of 2"$/m);
  assert.ok(f.messages.at(-1)?.message.content.includes("Which region should serve it?"));
});

test("with no question waiting, /answer and /question say so and file nothing", async () => {
  const f = instance();
  await f.run("answer", "Disk");
  assert.match(f.notes.at(-1) ?? "", /No question/);
  assert.match(f.notes.at(-1) ?? "", /\/decide/);
  await f.run("question");
  assert.match(f.notes.at(-1) ?? "", /No question/);
  await f.run("answer", "");
  assert.match(f.notes.at(-1) ?? "", /\/answer YOUR WORDS/);
  assert.match(f.notes.at(-1) ?? "", /\/question/);
  assert.equal(records(f.s).length, 0);
});

test("a question answered in the panel is already answered: /answer files nothing and shows the answer", async () => {
  const f = instance();
  const running = ask(f, { questions: [STORAGE] });
  await f.type([ENTER]);
  await running;
  await settle();
  await f.run("answer", "Disk");
  assert.equal(records(f.s).length, 1);
  assert.match(f.notes.at(-1) ?? "", /already answered/i);
  assert.match(f.notes.at(-1) ?? "", /Memory/);
});

test("/decide files the person's words as a decision that answers no question, and tells the model once", async () => {
  const f = instance();
  const words = "Ship on Fridays only after the review.\nNo exceptions for hotfixes.";
  await f.run("decide", words);
  const [record] = records(f.s);
  assert.ok(record.includes(`\n${quote(words)}\n`));
  assert.match(record, /^answer_kind: "volunteered"$/m);
  assert.match(record, /^question_id: null$/m);
  assert.match(record, /^# Ship on Fridays only after the review\.$/m, "the title is the first line");
  assert.match(record, /No question was asked/);
  assert.equal(f.messages.length, 1);
  assert.ok(f.messages.at(-1).message.content.includes(JSON.stringify(words)));
  assert.match(f.card(), /Ship on Fridays only after the review\./);
  await f.run("decide", "   ");
  assert.equal(records(f.s).length, 1);
  assert.match(f.notes.at(-1) ?? "", /\/decide YOUR WORDS/);
});

test("a /decide or /answer whose save fails is filed by /decisions retry with the same words", async () => {
  process.env.PI_DECISIONS_RETRY_DELAYS_MS = "0,0";
  try {
    const f = instance();
    const running = ask(f, { questions: [STORAGE] });
    await f.type(chatOn(STORAGE));
    await running;
    // A file where the records folder should be makes every save fail.
    writeFileSync(join(f.s.cwd, "decisions"), "");
    await f.run("decide", "Use one region.");
    await f.run("answer", "Disk");
    await settle();
    assert.match(f.notes.join("\n"), /not filed/);
    rmSync(join(f.s.cwd, "decisions"));
    await f.run("decisions", "retry");
    const filed = records(f.s);
    assert.equal(filed.length, 2);
    assert.ok(filed.some((r) => r.includes("\n> Use one region.\n")));
    assert.ok(filed.some((r) => r.includes("\n> Disk\n")));
  } finally {
    delete process.env.PI_DECISIONS_RETRY_DELAYS_MS;
  }
});

for (const [ending, keys] of Object.entries({ escape: [ESC], chat: chatOn(STORAGE) })) {
  test(`a question ${ending}, then a reload or restart, is still answered by /answer`, async () => {
    const s = session();
    const first = instance(s);
    const running = ask(first, { questions: [STORAGE] });
    await first.type([...keys]);
    await settle();
    first.stop();
    void running;
    const second = instance(s);
    await settle();
    await second.run("answer", "Disk after the restart");
    await settle();
    assert.equal(records(s).length, 1);
    assert.ok(records(s)[0].includes("\n> Disk after the restart\n"));
    assert.equal(second.messages.length, 1, "the new instance tells the model once");
    assert.ok(second.messages[0].message.content.includes('typed: "Disk after the restart"'));
  });
}

test("/decisions numbers the questions waiting, and /question N brings back an older one", async () => {
  const f = instance();
  const one = ask(f, { questions: [STORAGE] });
  await f.type(chatOn(STORAGE));
  await one;
  const two = ask(f, { questions: [CHECKS] });
  await f.type(chatOn(CHECKS), 2);
  await two;
  await f.run("decisions");
  assert.match(f.notes.at(-1) ?? "", /1\. .*Which checks should run before a release\?/);
  assert.match(f.notes.at(-1) ?? "", /2\. .*Which storage should the cache use\?/);
  await f.run("question", "2");
  assert.match(f.screen(), /1\. Memory/);
  await f.type([ENTER], 3);
  await settle();
  assert.ok(records(f.s)[0].includes("\n> Memory\n"));
  await f.run("question", "9");
  assert.match(f.notes.at(-1) ?? "", /no question 9/i);
});

test("the last question is the most recent form not on screen, answered or not; a closed bus question is never one", async () => {
  const { Desk } = await import("../../lib/desk.mjs");
  const { form } = await import("../helpers/fixtures.mjs");
  const desk = new Desk({
    show: () => new Promise(() => {}),
    append: () => {},
    backend: () => ({ kind: "cwd" }),
    cwd: () => tempDir(),
    source: () => ({}),
    version: "test",
  });
  const none = () => false;
  assert.equal(desk.lastQuestion(none), null);
  const first = form({ callId: "call-a" });
  desk.submit(first, { kind: "closed", answers: [] });
  assert.equal(desk.lastQuestion(none)?.form.id, first.id);
  const bus = form({ questions: [REGION], callId: "bus:r-1" });
  desk.submit(bus, { kind: "closed", answers: [] });
  assert.equal(desk.lastQuestion(none)?.form.id, first.id, "a closed bus question is skipped");
  const open = form({ questions: [CHECKS], callId: "call-b" });
  desk.ask(open);
  assert.equal(desk.lastQuestion(none)?.form.id, first.id, "a panel on screen or waiting its turn is skipped");
  assert.equal(desk.lastQuestion((id) => id === open.id)?.form.id, open.id, "a panel set aside counts");
  const answered = form({ questions: [STORAGE, REGION], callId: "call-c" });
  desk.submit(answered, {
    kind: "submitted",
    answers: [
      { questionId: answered.questions[0].id, kind: "option", answer: "Memory", note: "" },
      { questionId: answered.questions[1].id, kind: "none", answer: null, note: "" },
    ],
  });
  assert.deepEqual(desk.lastQuestion(none)?.unanswered, [1], "the question left on the review page");
  desk.answerLate(answered, [1], [{ questionId: answered.questions[1].id, kind: "typed", answer: "West", note: "" }]);
  assert.deepEqual(desk.lastQuestion(none)?.unanswered, [], "answered, it stays the last question");
  assert.deepEqual(
    desk.waitingQuestions(none).map((c) => c.form.id),
    [first.id],
    "the older question still waits, for /question N",
  );
  // Filing the same question again is refused.
  const again = desk.answerLate(
    answered,
    [1],
    [{ questionId: answered.questions[1].id, kind: "typed", answer: "East", note: "" }],
  );
  assert.equal(again.decisions.length, 0);
});

for (const restart of [false, true]) {
  test(`/answer files and sends the note the set-aside panel holds${restart ? ", after a reload" : ""}`, async () => {
    const s = session();
    let f = instance(s);
    void f.tools.get("decision_ask").execute(`note-${restart}`, { questions: [STORAGE] }, undefined, undefined, f.ctx);
    // A note on the recommended option, then Esc: the question waits set aside with the note.
    await f.type(["\t", ..."my note", ESC]);
    await settle();
    if (restart) {
      f.stop();
      f = instance(s);
      await settle();
    }
    await f.run("answer", "Disk");
    await settle();
    const [record] = records(s);
    assert.ok(record?.includes("\n> Disk\n\nNote: my note\n"), record);
    const sent = f.messages.map((/** @type {any} */ m) => m.message.content).join("\n");
    assert.match(sent, /typed: "Disk" \(note: "my note"\)/, sent);
  });
}

test("/answer TEXT replaces a draft typed answer the set-aside panel holds, and keeps its note", async () => {
  const f = instance();
  void f.tools.get("decision_ask").execute("note-draft", { questions: [STORAGE] }, undefined, undefined, f.ctx);
  await f.type([DOWN, DOWN, "d", "b", "\t", "n", ESC]);
  await settle();
  await f.run("answer", "Disk");
  await settle();
  const [record] = records(f.s);
  assert.ok(record?.includes("\n> Disk\n\nNote: n\n"), record);
  assert.ok(!record?.includes("> db"), "the draft is replaced");
});

test("/answer on the one question left of a form keeps that question's note, and the answered question keeps its own", async () => {
  const f = instance();
  void f.tools.get("decision_ask").execute("note-form", { questions: [STORAGE, REGION] }, undefined, undefined, f.ctx);
  // Memory with a note, then submit from the review page with the region question unanswered.
  await f.type(["\t", ..."first", "\t", "\r", RIGHT, "\r"]);
  await settle();
  assert.equal(records(f.s).length, 1);
  // The region question alone comes back; a note there, then Esc.
  await f.run("question");
  await f.type(["\t", ..."second", ESC]);
  await settle();
  await f.run("answer", "West");
  await settle();
  const filed = records(f.s);
  const storage = filed.find((r) => r.includes("# Which storage")) ?? "";
  const region = filed.find((r) => r.includes("# Which region")) ?? "";
  assert.ok(storage.includes("\n> Memory\n\nNote: first\n"), storage);
  assert.ok(region.includes("\n> West\n\nNote: second\n"), region);
});
