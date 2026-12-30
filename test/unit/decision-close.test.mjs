import assert from "node:assert/strict";
import { test } from "node:test";
import { EVENTS, REQUEST_SCHEMA } from "../../lib/contract.mjs";
import { ANSWER_ENTRY, FILED_ENTRY, OPEN_ENTRY, SETTLED_ENTRY } from "../../lib/desk.mjs";
import { STORAGE } from "../helpers/fixtures.mjs";
import { ENTER, ESC, instance, records, settle } from "../helpers/pi-session.mjs";

const reference = "records/cache-storage.md";
/** @param {ReturnType<typeof instance>} f */
const ask = (f, callId = "ask-cache") =>
  f.tools.get("decision_ask").execute(callId, { questions: [STORAGE] }, undefined, undefined, f.ctx);
/** @param {ReturnType<typeof instance>} f @param {string} formId @param {string} [named] @param {AbortSignal} [signal] */
const close = (f, formId, named = reference, signal) =>
  f.tools.get("decision_close").execute("close-cache", { formId, reference: named }, signal, undefined, f.ctx);

test("decision_close ends a set-aside question and writes a session receipt, not an answer", async () => {
  const f = instance();
  const {
    details: { formId },
  } = await ask(f);
  await f.type([ESC]);
  await settle();
  const result = await close(f, formId);
  assert.deepEqual(result.details, { closed: true, formId });
  assert.match(result.content[0].text, /Closed by the asking agent/);
  assert.doesNotMatch(f.screen(), /bring back|waiting/i);
  const closures = f.s.entries.filter((e) => e.customType === SETTLED_ENTRY);
  assert.deepEqual(
    closures.map((e) => e.data),
    [{ formId, reference, questions: [STORAGE.question] }],
  );
  assert.equal((await close(f, formId, "records/other.md")).details.closed, false);
  f.stop("reload");
  const resumed = instance(f.s, { reason: "reload" });
  await resumed.run("answer", "Use disk");
  assert.match(resumed.notes.at(-1) ?? "", /Closed by the asking agent/);
  const sameAsk = await ask(resumed);
  assert.deepEqual(sameAsk.details, { asked: false, closed: true, formId });
  assert.doesNotMatch(resumed.screen(), /bring back|waiting/i);
  assert.deepEqual(records(f.s), []);
  assert.equal(
    f.s.entries.some((e) => [ANSWER_ENTRY, FILED_ENTRY].includes(e.customType)),
    false,
  );
  assert.deepEqual([...f.messages, ...resumed.messages], []);
});

test("decision_close leaves an on-screen or queued form with the person and refuses a foreign ID", async () => {
  const f = instance();
  const {
    details: { formId },
  } = await ask(f);
  await f.type([]);
  const {
    details: { formId: queued },
  } = await ask(f, "ask-cache-again");
  const other = instance();
  assert.equal((await close(f, formId)).details.closed, false);
  assert.equal((await close(f, queued)).details.closed, false);
  assert.equal((await close(other, formId)).details.closed, false);
  assert.match(f.screen(), /Which storage/);
  assert.equal(
    [...f.s.entries, ...other.s.entries].some((e) => e.customType === SETTLED_ENTRY),
    false,
  );
  await f.type([ENTER]);
  await f.type([ENTER], 2);
  await settle();
  assert.equal((await close(f, formId)).details.closed, false, "a filed answer cannot be closed");
  assert.equal(records(f.s).length, 2);
});

/** @param {string} requestId @param {Record<string, unknown>} [overrides] */
const packageRequest = (requestId, overrides = {}) => ({
  schema: REQUEST_SCHEMA,
  requestId,
  from: "example-reviewer",
  settleBySession: true,
  ...STORAGE,
  ...overrides,
});

/** @param {ReturnType<typeof instance>} f @param {ReturnType<typeof packageRequest>} request */
function askPackage(f, request) {
  f.events.emit(EVENTS.request, request);
  const opened = f.events.seen.find((e) => e.channel === EVENTS.accepted && e.data.requestId === request.requestId);
  assert.ok(opened, "the package request opens a form");
  return opened.data.questionId;
}

/** @param {ReturnType<typeof instance>} f */
const settlements = (f) => f.events.seen.filter((e) => e.channel === "decision-settled").map((e) => e.data);

/** @param {ReturnType<typeof instance>} f */
function noAnswer(f) {
  assert.deepEqual(records(f.s), []);
  assert.ok(!f.s.entries.some((e) => [ANSWER_ENTRY, FILED_ENTRY].includes(e.customType)));
  assert.ok(!f.events.seen.some((e) => e.channel === EVENTS.answer || e.channel === EVENTS.filed));
  assert.deepEqual(f.messages, []);
}

for (const state of ["on screen", "set aside", "queued"]) {
  test(`decision_close settles an opted-in package form ${state} and replays just its receipt`, async () => {
    const f = instance();
    if (state === "queued") {
      await ask(f);
      await f.type([]);
    }
    const request = packageRequest("review-finding-1", { question: "Fix the first finding?" });
    const formId = askPackage(f, request);
    if (state === "set aside") await f.type([ESC]);
    else if (state === "on screen") await f.type([]);
    await settle();
    const closed = await close(f, formId);
    assert.deepEqual(closed.details, { closed: true, formId });
    assert.match(closed.content[0].text, /Closed by the session.s agent/);
    await settle();
    const receipt = { schema: "decision-settled.v1", requestId: request.requestId, questionId: formId, reference };
    assert.deepEqual(settlements(f), [receipt]);
    assert.doesNotMatch(f.screen(), /Fix the first finding|bring back|waiting/i);
    if (state === "on screen") {
      assert.equal(f.tui.getFocusedComponent(), f.editor);
      assert.equal(f.send("x"), undefined, "the closed panel no longer intercepts prompt input");
    }
    if (state === "queued") {
      assert.match(f.screen(), /Which storage/);
      await f.type([ESC]);
      await settle();
      assert.match(f.screen(), /Alt\+D|Option\+D/i, "only the first question's reminder is shown");
      assert.doesNotMatch(f.screen(), /Fix the first finding/);
    }
    noAnswer(f);
    f.stop("reload");
    const resumed = instance(f.s, { reason: "reload" });
    resumed.events.emit(EVENTS.request, request);
    assert.deepEqual(settlements(resumed), [receipt], "duplicate rejoin gets the original receipt synchronously");
    await settle();
    assert.equal((await close(resumed, formId, "different record")).details.closed, false);
    assert.doesNotMatch(resumed.screen(), /Fix the first finding/);
    noAnswer(resumed);
  });
}

test("closing the middle of the queue does not hand the screen to the next form early", async () => {
  const f = instance();
  await ask(f);
  await f.type([]);
  const middle = askPackage(f, packageRequest("middle", { question: "Fix the middle finding?" }));
  askPackage(f, packageRequest("last", { question: "Fix the last finding?", settleBySession: false }));
  assert.match(f.screen(), /2 more waiting/);
  assert.equal((await close(f, middle)).details.closed, true);
  await settle();
  assert.match(f.screen(), /Which storage/);
  assert.match(f.screen(), /1 more waiting/);
  assert.doesNotMatch(f.screen(), /Fix the last finding/);
  await f.type([ESC]);
  await settle();
  assert.match(f.screen(), /Fix the last finding/);
  assert.doesNotMatch(f.screen(), /Fix the middle finding/);
  noAnswer(f);
});

test("a package form cannot be closed from another session or without the original opt-in", async () => {
  const f = instance();
  const other = instance();
  const optedIn = askPackage(f, packageRequest("opted-in"));
  assert.equal((await close(other, optedIn)).details.closed, false);
  assert.equal((await close(f, optedIn)).details.closed, true);
  const request = packageRequest("ordinary", { settleBySession: "true" });
  const ordinary = askPackage(f, request);
  await f.type([ESC]);
  await settle();
  f.events.emit(EVENTS.request, { ...request, settleBySession: true });
  assert.equal((await close(f, ordinary)).details.closed, false, "a repeat cannot change the first request's scope");
  assert.match(f.screen(), /Alt\+D|Option\+D/i);
});

test("decision_close refuses a package form whose terminal widget failed to open", async () => {
  const f = instance();
  const setWidget = f.ctx.ui.setWidget;
  let mountFailed = false;
  f.ctx.ui.setWidget = (key, widget) => {
    if (key === "pi-decisions" && widget) {
      mountFailed = true;
      throw new Error("the terminal could not show the decision widget");
    }
    return setWidget(key, widget);
  };
  const formId = askPackage(f, packageRequest("unmounted-review"));
  await settle();
  assert.ok(mountFailed, "the saved form lost its open slot without an answer");
  assert.ok(f.s.entries.some((e) => e.customType === OPEN_ENTRY && e.data.form.id === formId));
  assert.equal((await close(f, formId)).details.closed, false);
  assert.deepEqual(settlements(f), []);
  assert.ok(!f.s.entries.some((e) => e.customType === SETTLED_ENTRY));
  noAnswer(f);
});

test("the person's submitted package answer wins over a close in the same turn", async () => {
  const f = instance();
  const request = packageRequest("person-first");
  const formId = askPackage(f, request);
  await f.type([]);
  f.send(ENTER);
  assert.equal((await close(f, formId)).details.closed, false);
  await settle();
  const answers = f.events.seen.filter((e) => e.channel === EVENTS.answer);
  assert.equal(answers.length, 1);
  assert.equal(answers[0].data.answer, STORAGE.options[0].label);
  assert.equal(records(f.s).length, 1);
  assert.deepEqual(settlements(f), []);
  f.stop("reload");
  const resumed = instance(f.s, { reason: "reload" });
  resumed.events.emit(EVENTS.request, request);
  assert.deepEqual(
    resumed.events.seen.filter((e) => e.channel === EVENTS.answer),
    answers,
    "recover the real answer if the asking package stopped before it saved the reply",
  );
  assert.ok(!resumed.events.seen.some((e) => e.channel === EVENTS.accepted || e.channel === EVENTS.filed));
  await settle();
  assert.equal(resumed.opened(), 0);
  assert.equal(records(f.s).length, 1);
});

test("if saving the closure fails, an on-screen package form still takes the person's answer", async () => {
  const f = instance();
  const formId = askPackage(f, packageRequest("keep-panel"));
  await f.type([]);
  f.faults.refuse = (kind) => kind === SETTLED_ENTRY;
  assert.equal((await close(f, formId)).details.closed, false);
  assert.deepEqual(settlements(f), []);
  assert.match(f.screen(), /Which storage/);
  await f.type([ENTER]);
  await settle();
  assert.equal(records(f.s).length, 1);
  assert.equal(f.events.seen.filter((e) => e.channel === EVENTS.answer).length, 1);
});

test("an unsaved package form is refused without opening a panel", async () => {
  const f = instance(undefined, { refuse: (kind) => kind === OPEN_ENTRY });
  f.events.emit(EVENTS.request, packageRequest("unkept"));
  assert.ok(!f.events.seen.some((e) => e.channel === EVENTS.accepted));
  assert.ok(f.events.seen.some((e) => e.channel === EVENTS.refused));
  await settle();
  assert.equal(f.opened(), 0);
  noAnswer(f);
});

test("decision_close leaves a set-aside question unchanged on invalid input, abort or failed receipt", async () => {
  const f = instance();
  const {
    details: { formId },
  } = await ask(f);
  await f.type([ESC]);
  await settle();
  assert.equal((await close(f, formId, " \t")).details.closed, false);
  assert.equal((await close(f, formId, reference, AbortSignal.abort())).details.closed, false);
  assert.equal((await close(instance(f.s, { mode: "print" }), formId)).details.closed, false);
  f.faults.refuse = (type) => type === SETTLED_ENTRY;
  assert.equal((await close(f, formId)).details.closed, false);
  assert.equal(
    f.s.entries.some((e) => e.customType === SETTLED_ENTRY),
    false,
  );
  assert.match(f.screen(), /Alt\+D|Option\+D/i);
  f.faults.refuse = undefined;
  assert.equal((await close(f, formId)).details.closed, true);
});
