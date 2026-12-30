// A display, such as a phone app, shows this session's open questions and sends back what the person chose there. It
// hears the whole list whenever the open questions change, and its answer ends a question wherever it stands: on
// screen, set aside, waiting its turn, or brought back with /question. The first answer wins, from either place.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHECKS, REGION, STORAGE } from "../helpers/fixtures.mjs";
import { ask, chatOn, ENTER, ESC, instance, RIGHT, records, session, settle } from "../helpers/pi-session.mjs";

const heard = (/** @type {any} */ f, /** @type {string} */ channel) =>
  f.events.seen.filter((/** @type {any} */ e) => e.channel === channel).map((/** @type {any} */ e) => e.data);
/** The forms in the newest list a display heard. */
const listed = (/** @type {any} */ f) => heard(f, "decision-forms").at(-1)?.forms ?? [];

const texts = (/** @type {any} */ f) =>
  listed(f).map((/** @type {any} */ form) => form.questions.map((/** @type {any} */ q) => q.text));

/** Sends a display's answer and returns the reply, which arrives before emit returns. */
function answer(/** @type {any} */ f, /** @type {any} */ form, /** @type {any[]} */ given, overrides = {}) {
  const before = heard(f, "decision-form-answer-result").length;
  f.events.emit("decision-form-answer", {
    schema: "decision-form-answer.v1",
    formId: form?.id,
    answeredOn: "example-phone",
    answers: given.map((one, i) => ({ questionId: form?.questions[i]?.id, selected: [], ...one })),
    ...overrides,
  });
  const replies = heard(f, "decision-form-answer-result").slice(before);
  assert.equal(replies.length, 1, "one reply, before emit returns");
  return replies[0];
}
const accepted = (/** @type {any} */ form) => ({
  schema: "decision-form-answer-result.v1",
  formId: form.id,
  ok: true,
});

test("a display that asks hears the open forms, with everything the panel shows", async () => {
  const f = instance();
  f.events.emit("decision-forms-request", { schema: "decision-forms-request.v1" });
  assert.deepEqual(heard(f, "decision-forms"), [{ schema: "decision-forms.v1", sessionId: "s-1", forms: [] }]);
  ask(f, { ...STORAGE, context: "The cache holds rendered pages.", project: "example" }).catch(() => {});
  await f.type([]);
  f.events.emit("decision-forms-request", { schema: "decision-forms-request.v1" });
  const [form] = listed(f);
  assert.match(form?.id, /^f-/);
  assert.match(form.questions[0].id, /^q-/);
  assert.deepEqual(form, {
    id: form.id,
    context: "The cache holds rendered pages.",
    project: "example",
    questions: [
      {
        id: form.questions[0].id,
        header: "Storage",
        text: STORAGE.question,
        options: [
          { label: "Memory", description: "fastest, lost on restart", preview: "" },
          { label: "Disk", description: "survives a restart", preview: "" },
        ],
        recommended: ["Memory"],
        multiSelect: false,
      },
    ],
  });
  f.stop();
});

test("an answer to the question on screen closes the panel, reaches the agent and is filed", async () => {
  const f = instance();
  const answered = ask(f, STORAGE);
  await f.type([]);
  const [form] = listed(f);
  assert.ok(form, "the list went out when the question opened");
  assert.deepEqual(answer(f, form, [{ selected: ["Disk"] }]), accepted(form));
  assert.match((await answered).content[0].text, /Disk/);
  await settle();
  assert.equal(f.screen(), "", "the panel is gone");
  assert.deepEqual(listed(f), [], "the display hears that nothing is open");
  const [record] = records(f.s);
  assert.match(record, /^answer_kind: "option"$/m);
  assert.match(record, /^source_answered_on: "example-phone"$/m);
  assert.match(record, /captured\)\n\n> Disk\n/);
  f.stop();
});

test("an answer to a question set aside ends it and takes its line away", async () => {
  const f = instance();
  const answered = ask(f, STORAGE);
  await f.type([ESC]);
  await settle();
  assert.match(f.screen(), /to answer/);
  const [form] = listed(f);
  assert.deepEqual(answer(f, form, [{ selected: ["Disk"] }]), accepted(form));
  assert.match((await answered).content[0].text, /Disk/);
  await settle();
  assert.equal(f.screen(), "");
  assert.equal(records(f.s).length, 1);
  f.stop();
});

test("an answer to a question waiting its turn files it and never opens its panel", async () => {
  const f = instance();
  const first = ask(f, STORAGE);
  await f.type([]);
  const second = ask(f, REGION);
  await settle();
  assert.deepEqual(texts(f), [[STORAGE.question], [REGION.question]], "in the order asked");
  const waiting = listed(f)[1];
  assert.deepEqual(answer(f, waiting, [{ selected: ["West"] }]), accepted(waiting));
  assert.match((await second).content[0].text, /West/);
  await settle();
  assert.match(f.screen(), /Which storage/, "the question on screen stays");
  assert.deepEqual(texts(f), [[STORAGE.question]]);
  await f.type([ENTER]);
  assert.match((await first).content[0].text, /Memory/);
  await settle();
  assert.equal(f.opened(), 1, "the answered question's panel never opened");
  f.stop();
});

test("a question brought back behind the one on screen can be answered while it waits", async () => {
  const f = instance();
  const first = ask(f, STORAGE);
  await f.type([ESC]);
  await settle();
  ask(f, REGION).catch(() => {});
  await settle();
  const [form] = listed(f);
  f.send(ESC);
  await settle();
  // Both are set aside. Brought back in one turn of the event loop, one opens and the other waits behind it.
  await Promise.all([f.run("question", "1"), f.run("question", "1")]);
  assert.match(f.screen(), /Which region/);
  assert.doesNotMatch(f.screen(), /Which storage/, "it waits its turn, no longer set aside");
  assert.deepEqual(answer(f, form, [{ selected: ["Disk"] }]), accepted(form));
  assert.match((await first).content[0].text, /Disk/);
  await settle();
  assert.match(f.screen(), /Which region/, "the question on screen stays");
  f.stop();
});

test("a form brought back with /question is listed again, and its record names the display", async () => {
  const f = instance();
  ask(f, STORAGE).catch(() => {});
  await f.type(chatOn(STORAGE));
  await settle();
  assert.deepEqual(listed(f), [], "a panel closed with no answer is not listed");
  await f.run("question");
  assert.deepEqual(texts(f), [[STORAGE.question]]);
  const [form] = listed(f);
  assert.deepEqual(answer(f, form, [{ selected: ["Disk"] }]), accepted(form));
  await settle();
  assert.match(records(f.s)[0], /^source_answered_on: "example-phone"$/m);
  assert.deepEqual(listed(f), []);
  f.stop();
});

test("another package hears the answer a display gave to its question", async () => {
  const f = instance();
  f.events.emit("decision-request", { schema: "decision-request.v1", requestId: "r-1", from: "example", ...STORAGE });
  await f.type([]);
  const [form] = listed(f);
  answer(f, form, [{ selected: ["Disk"] }]);
  await settle();
  const [told] = heard(f, "decision-answer");
  assert.deepEqual([told?.requestId, told?.kind, told?.answer], ["r-1", "option", "Disk"]);
  f.stop();
});

test("typed words are the answer, trimmed as the panel trims them", async () => {
  const f = instance();
  ask(f, STORAGE).catch(() => {});
  await f.type([]);
  const [form] = listed(f);
  assert.deepEqual(answer(f, form, [{ typed: "  Tape, for now " }]), accepted(form));
  await settle();
  assert.match(records(f.s)[0], /^answer_kind: "typed"$/m);
  assert.match(records(f.s)[0], /captured\)\n\n> Tape, for now\n/);
  f.stop();
});

test("a form's questions are answered together: several choices keep the options' order, with typed words last", async () => {
  const f = instance();
  ask(f, { questions: [CHECKS, STORAGE] }).catch(() => {});
  await f.type([]);
  const [form] = listed(f);
  const reply = answer(f, form, [{ selected: ["Types", "Unit"], typed: "Smoke" }, { selected: ["Memory"] }]);
  assert.deepEqual(reply, accepted(form));
  await settle();
  const checks = records(f.s).find((r) => r.includes(CHECKS.question)) ?? "";
  assert.match(checks, /> - Unit\n> - Types\n> - Smoke\n/);
  assert.equal(records(f.s).length, 2);
  f.stop();
});

test("a question left blank is not filed and can still be answered, as when the panel's review leaves it blank", async () => {
  const f = instance();
  ask(f, { questions: [STORAGE, CHECKS] }).catch(() => {});
  await f.type([]);
  const [form] = listed(f);
  assert.deepEqual(answer(f, form, [{ selected: ["Disk"] }, {}]), accepted(form));
  await settle();
  assert.equal(records(f.s).length, 1);
  await f.run("question");
  assert.deepEqual(texts(f), [[CHECKS.question]], "only the blank one comes back");
  assert.deepEqual(answer(f, listed(f)[0], [{ selected: ["Lint"] }]).ok, true);
  await settle();
  assert.equal(records(f.s).length, 2);
  f.stop();
});

test("a note typed in the panel before it was set aside stays with the answer, as with /answer", async () => {
  const f = instance();
  ask(f, STORAGE).catch(() => {});
  await f.type(["\t", ..."until spring", ESC]);
  await settle();
  const [form] = listed(f);
  assert.equal(answer(f, form, [{ selected: ["Disk"] }]).ok, true);
  await settle();
  assert.match(records(f.s)[0], /^Note: until spring$/m);
  f.stop();
});

test("the first answer wins: a second one, from the display or the panel, files nothing", async () => {
  const f = instance();
  ask(f, STORAGE).catch(() => {});
  await f.type([]);
  const [form] = listed(f);
  assert.equal(answer(f, form, [{ selected: ["Disk"] }]).ok, true);
  const again = answer(f, form, [{ selected: ["Memory"] }]);
  assert.deepEqual([again.ok, again.reason], [false, "the question is no longer open"]);
  f.send(ENTER);
  await settle();
  assert.equal(records(f.s).length, 1);
  assert.match(records(f.s)[0], /> Disk\n/);

  ask(f, REGION).catch(() => {});
  await f.type([], 2);
  const [next] = listed(f);
  f.send(ENTER);
  await settle();
  assert.equal(answer(f, next, [{ selected: ["West"] }]).reason, "the question is no longer open");
  assert.equal(records(f.s).length, 2);
  f.stop();
});

test("an answer the panel could not give is refused with the reason, and the question stays open", async () => {
  const f = instance();
  ask(f, { questions: [STORAGE, CHECKS] }).catch(() => {});
  await f.type([]);
  const [form] = listed(f);
  const good = [{ selected: ["Disk"] }, { selected: ["Unit"] }];
  /** @type {[string, any, any, RegExp][]} */
  const cases = [
    ["another schema", good, { schema: "decision-form-answer.v9" }, /unsupported schema/],
    ["an unknown form", good, { formId: "f-none" }, /no longer open/],
    ["no name for the display", good, { answeredOn: " " }, /answeredOn/],
    ["no list of answers", good, { answers: null }, /must be a list/],
    ["a question of another form", [{ ...good[0], questionId: "q-none" }], {}, /not in the form/],
    ["a question twice", [good[0], { ...good[1], questionId: form.questions[0].id }], {}, /answered twice/],
    ["nothing chosen", [{ typed: "  " }, {}], {}, /no question is answered/],
    ["choices that are not a list", [{ selected: "Disk" }, good[1]], {}, /must be a list/],
    ["an unknown option", [{ selected: ["disk"] }, good[1]], {}, /not one of the options/],
    ["an option that is not there", [{ selected: [undefined] }, good[1]], {}, /not one of the options/],
    ["two picks for one choice", [{ selected: ["Disk", "Memory"] }, good[1]], {}, /takes one answer/],
    ["a pick and words for one choice", [{ selected: ["Disk"], typed: "x" }, good[1]], {}, /takes one answer/],
    ["words that are not text", [{ typed: 5 }, good[1]], {}, /must be text/],
    ["words past the panel's limit", [{ typed: "x".repeat(4097) }, good[1]], {}, /longer than/],
  ];
  for (const [what, given, overrides, reason] of cases) {
    const reply = answer(f, form, given, overrides);
    assert.equal(reply.ok, false, what);
    assert.match(reply.reason, reason, what);
  }
  await settle();
  assert.deepEqual(records(f.s), []);
  assert.match(f.screen(), /Which storage/);
  assert.equal(listed(f).length, 1);
  f.stop();
});

test("after a reload the questions still open are listed again, and the old instance stays silent", async () => {
  const s = session();
  const before = instance(s);
  ask(before, STORAGE).catch(() => {});
  await before.type([]);
  const [form] = listed(before);
  before.stop("reload");
  const said = heard(before, "decision-forms").length;
  before.events.emit("decision-forms-request", { schema: "decision-forms-request.v1" });
  before.events.emit("decision-form-answer", { schema: "decision-form-answer.v1", formId: form.id });
  assert.equal(heard(before, "decision-forms").length, said);
  assert.deepEqual(heard(before, "decision-form-answer-result"), []);
  const f = instance(s, { reason: "reload" });
  await settle();
  assert.deepEqual(
    listed(f).map((/** @type {any} */ one) => one.id),
    [form.id],
  );
  assert.deepEqual(answer(f, form, [{ selected: ["Disk"] }]), accepted(form));
  await settle();
  assert.match(records(s)[0], /> Disk\n/);
  f.stop();
});

test("after a reload, the rest of a partly answered form comes back clean, with nothing of the old panel", async () => {
  const s = session();
  const before = instance(s);
  ask(before, { questions: [STORAGE, CHECKS] }).catch(() => {});
  await before.type(["\t", ..."until spring", "\t", RIGHT, RIGHT, ESC]);
  before.stop("reload");
  const f = instance(s, { reason: "reload" });
  await settle();
  assert.equal(answer(f, listed(f)[0], [{ selected: ["Disk"] }, {}]).ok, true);
  await settle();
  await f.run("question");
  assert.match(f.screen(), /Which checks/);
  assert.doesNotMatch(f.screen(), /until spring|Which storage/);
  f.stop();
});

test("the rest of a form answered while it waited to be set aside again opens as a panel", async () => {
  const s = session();
  const before = instance(s);
  ask(before, { questions: [STORAGE, CHECKS] }).catch(() => {});
  await before.type([]);
  before.stop("reload");
  const f = instance(s, { reason: "reload" });
  // In the same turn of the event loop, before the form has had its turn.
  assert.equal(answer(f, listed(f)[0], [{ selected: ["Disk"] }, {}]).ok, true);
  await settle();
  await f.run("question");
  assert.match(f.screen(), /1\. \[ \] Unit/, "the panel is open, not set aside");
  f.stop();
});

test("answering a question that waits redraws the open panel, which counts it", async () => {
  const f = instance();
  ask(f, STORAGE).catch(() => {});
  await f.type([]);
  ask(f, REGION).catch(() => {});
  await settle();
  let redraws = 0;
  f.tui.requestRender = () => {
    redraws += 1;
  };
  assert.equal(answer(f, listed(f)[1], [{ selected: ["West"] }]).ok, true);
  assert.ok(redraws > 0);
  f.stop();
});

test("a display that throws stops neither the question nor its answer", async () => {
  const f = instance();
  f.events.on("decision-forms", () => {
    throw new Error("the display broke");
  });
  const answered = ask(f, STORAGE);
  await f.type([ENTER]);
  assert.match((await answered).content[0].text, /Memory/);
  f.stop();
});

test("no tool the agent has takes an answer", () => {
  const f = instance();
  assert.ok(f.tools.size > 0);
  for (const [name, tool] of f.tools)
    assert.doesNotMatch(JSON.stringify(tool.parameters), /"(answers?|selected|answeredOn|typed)":/, name);
  f.stop();
});
