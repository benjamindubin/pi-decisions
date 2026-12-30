// The session's forms: one shows at a time, a repeat of the same call is not asked again, delivery never waits for filing, each
// answered question is one record, and an unfiled answer is filed again after a restart.
import assert from "node:assert/strict";
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ANSWER_ENTRY, Desk, FILED_ENTRY, OPEN_ENTRY, REOPEN_ENTRY } from "../../lib/desk.mjs";
import { CHECKS, form, REGION, STORAGE, tempDir } from "../helpers/fixtures.mjs";

/**
 * A desk whose panel answers from a queue of scripted results, recording every entry it appends.
 * @param {{ backend?: any, results?: any[] }} [options]
 */
function desk({ backend = { kind: "cwd" }, results = [] } = {}) {
  const cwd = tempDir();
  /** @type {{ type: string, customType: string, data: any }[]} */
  const entries = [];
  /** @type {{ form: any, release: (r: any) => void }[]} */
  const shown = [];
  let ids = 0;
  const d = new Desk({
    version: "1.0.0",
    append: (customType, data) => entries.push({ type: "custom", customType, data: structuredClone(data) }),
    backend: () => backend,
    cwd: () => cwd,
    source: () => ({ harness: "pi", session: "s-1" }),
    newId: () => `dec-${String(++ids).padStart(12, "0")}`,
    retryDelaysMs: [1, 1],
    show: (f) =>
      new Promise((release) => {
        shown.push({ form: f, release });
        const scripted = results.shift();
        if (scripted) release(typeof scripted === "function" ? scripted(f) : scripted);
      }),
  });
  return { d, entries, shown, cwd };
}

/** A submitted result picking these answers, one per question. */
const picks =
  (/** @type {any[]} */ ...answers) =>
  (/** @type {any} */ f) => ({
    kind: "submitted",
    answers: f.questions.map((/** @type {any} */ q, /** @type {number} */ i) => ({
      questionId: q.id,
      kind: answers[i] === null ? "none" : "option",
      answer: answers[i],
      note: "",
    })),
  });

test("an answer is recorded in the session and filed to ./decisions, with a receipt entry", async () => {
  const { d, entries, cwd } = desk({ results: [picks("Memory")] });
  const asked = d.ask(form());
  assert.equal(asked.status, "open");
  const item = await /** @type {any} */ (asked).done;
  const [filing] = await item.filed;
  assert.equal(filing.ok, true);
  assert.equal(readdirSync(join(cwd, "decisions")).filter((n) => n.endsWith(".md")).length, 1);
  assert.deepEqual(
    entries.map((e) => e.customType),
    [ANSWER_ENTRY, FILED_ENTRY],
  );
});

test("a form of three files one record per answered question, with its position, and none for an unanswered one", async () => {
  const f = form({ questions: [STORAGE, REGION, CHECKS] });
  const { d, cwd } = desk({ results: [picks("Disk", null, ["Unit", "Lint"])] });
  const asked = d.ask(f);
  assert.equal(asked.status, "open");
  const item = await asked.done;
  assert.equal(item.decisions.length, 2);
  await item.filed;
  const files = readdirSync(join(cwd, "decisions"))
    .filter((n) => n.endsWith(".md"))
    .sort();
  assert.equal(files.length, 2);
  const texts = files.map((name) => readFileSync(join(cwd, "decisions", name), "utf8"));
  assert.ok(texts.some((t) => /^position: "1 of 3"$/m.test(t) && /> Disk\n/.test(t)));
  assert.ok(texts.some((t) => /^position: "3 of 3"$/m.test(t) && /> - Unit\n> - Lint\n/.test(t)));
  assert.ok(texts.every((t) => t.includes(`form_id: "${f.id}"`)));
});

test("settling an asking session's waiting form closes it without filing an answer", async () => {
  const pending = form({ from: "model", callId: "call-pending" });
  const other = form({ from: "model", callId: "call-other", questions: [REGION] });
  const external = form({ from: "bus", callId: "bus:request-1" });
  const { d, entries, cwd } = desk({
    results: [
      { kind: "chat", answers: [] },
      { kind: "chat", answers: [] },
    ],
  });
  for (const f of [pending, other]) {
    const asked = d.ask(f);
    if (asked.status !== "open") assert.fail(`expected an open form, got ${asked.status}`);
    await asked.done;
  }
  const setAside = () => false;
  assert.deepEqual(
    d.waitingQuestions(setAside).map(({ form: f }) => f.id),
    [other.id, pending.id],
  );
  assert.equal(d.closeSettled(external.id, "records/cache-storage.md", setAside), null);
  assert.equal(d.closeSettled(pending.id, "  ", setAside), null);
  const closed = d.closeSettled(pending.id, "records/cache-storage.md", setAside);
  assert.deepEqual(closed, {
    formId: pending.id,
    reference: "records/cache-storage.md",
    questions: [STORAGE.question],
  });
  assert.equal(entries.at(-1)?.customType, "pi-decisions-settled");
  assert.deepEqual(
    d.waitingQuestions(setAside).map(({ form: f }) => f.id),
    [other.id],
  );
  assert.equal(d.closeSettled(pending.id, "another reference", setAside), null);
  assert.equal(d.ask(pending).status, "closed");
  assert.equal(d.answerOf(pending, 0), null);
  assert.equal(existsSync(join(cwd, "decisions")), false);

  const restored = desk().d;
  restored.recover(entries);
  assert.deepEqual(restored.settled.get(pending.id), closed);
  assert.equal(restored.ask(pending).status, "closed");
  assert.deepEqual(
    restored.waitingQuestions(setAside).map(({ form: f }) => f.id),
    [other.id],
  );
});

test("closing a set-aside form preserves earlier answers and refuses another package's waiting form", async () => {
  const pending = form({ callId: "call-pending", questions: [STORAGE, REGION] });
  const external = form({ from: "bus", callId: "bus:request-1" });
  const { d, entries, shown, cwd } = desk({ results: [picks("Disk", null)] });
  const asked = d.ask(pending);
  assert.equal(asked.status, "open");
  await (await asked.done).filed;
  const [name] = readdirSync(join(cwd, "decisions")).filter((file) => file.endsWith(".md"));
  const path = join(cwd, "decisions", name);
  const saved = readFileSync(path, "utf8");

  const reopened = d.reask(pending, [1]);
  const setAside = (/** @type {string} */ id) => id === pending.id || id === external.id;
  assert.equal(
    d.closeSettled(pending.id, "records/east.md", () => false),
    null,
  );
  const bus = d.ask(external);
  assert.equal(bus.status, "open");
  assert.equal(d.closeSettled(external.id, "records/cache-storage.md", setAside), null);
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(d.closeSettled(pending.id, " records/east.md ", setAside)?.questions, [REGION.question]);
  shown[1].release({ kind: "closed", answers: [] });
  assert.equal((await reopened).item, null);
  await new Promise((done) => setImmediate(done));
  shown[2].release({ kind: "closed", answers: [] });
  await bus.done;
  assert.equal(d.answerOf(pending, 0)?.answer, "Disk");
  assert.equal(d.answerOf(pending, 1), null);
  assert.deepEqual(
    readdirSync(join(cwd, "decisions")).filter((file) => file.endsWith(".md")),
    [name],
  );
  assert.equal(readFileSync(path, "utf8"), saved);
  assert.equal(d.answerTarget(setAside).kind, "closed");

  const restored = desk().d;
  restored.recover(entries);
  assert.equal(restored.answerTarget(setAside).kind, "closed");
  assert.deepEqual(restored.reopenedAtStop(entries.filter((e) => !e.data?.ended)), []);
  assert.equal(restored.answerOf(pending, 0)?.answer, "Disk");
});

test("one form shows at a time; the next waits and is counted as waiting", async () => {
  const { d, shown } = desk();
  const first = d.ask(form());
  const second = d.ask(form({ questions: [REGION] }));
  await new Promise((r) => setImmediate(r));
  assert.equal(shown.length, 1, "the second form is not shown yet");
  assert.equal(d.waiting, 1);
  shown[0].release(picks("Disk")(shown[0].form));
  assert.equal(first.status, "open");
  await first.done;
  await new Promise((r) => setImmediate(r));
  assert.equal(shown.length, 2);
  shown[1].release(picks("East")(shown[1].form));
  assert.equal(second.status, "open");
  assert.equal((await second.done).result.answers[0].answer, "East");
});

test("asking from the same call while it is open returns the open form; after the answer it returns the answer", async () => {
  const { d, shown } = desk();
  const first = d.ask(form({ callId: "call-1" }));
  assert.equal(d.ask(form({ callId: "call-1" })).status, "duplicate");
  await new Promise((r) => setImmediate(r));
  shown[0].release(picks("Memory")(shown[0].form));
  assert.equal(first.status, "open");
  await first.done;
  const later = d.ask(form({ callId: "call-1" }));
  assert.equal(later.status, "answered-before");
  assert.equal(shown.length, 1, "the person is not asked twice");
});

test("delivery does not wait for filing: the answer is back while a slow backend is still saving", async () => {
  const dir = tempDir();
  const slow = join(dir, "slow.cjs");
  writeFileSync(slow, "setTimeout(() => process.exit(1), 1500)");
  chmodSync(slow, 0o755);
  const { d } = desk({ backend: { kind: "script", command: [process.execPath, slow] }, results: [picks("Memory")] });
  const asked = d.ask(form());
  assert.equal(asked.status, "open");
  const start = Date.now();
  const item = await asked.done;
  assert.ok(Date.now() - start < 200, "the answer arrived before the save finished");
  assert.equal(item.decisions[0].filing, null, "filing is still running");
  const [filing] = await item.filed;
  assert.equal(filing.ok, false);
  assert.match(filing.error, /the backend script exited 1/);
});

test("closing the form or choosing to chat files nothing", async () => {
  for (const kind of ["closed", "chat"]) {
    const { d, cwd, entries } = desk({ results: [{ kind, answers: [] }] });
    const asked = d.ask(form());
    assert.equal(asked.status, "open");
    const item = await asked.done;
    assert.equal(item.decisions.length, 0);
    assert.equal(existsSync(join(cwd, "decisions")), false, kind);
    assert.deepEqual(
      entries.map((e) => e.customType),
      [ANSWER_ENTRY],
    );
  }
});

test("a decision typed at the prompt is filed with no question", async () => {
  const { d, cwd } = desk();
  const item = d.submit(null, { kind: "submitted", answers: [], typed: { answer: "Use disk", title: "Storage" } });
  await item.filed;
  const [name] = readdirSync(join(cwd, "decisions")).filter((n) => n.endsWith(".md"));
  const text = readFileSync(join(cwd, "decisions", name), "utf8");
  assert.match(text, /^# Storage$/m);
  assert.match(text, /No question was asked/);
  assert.match(text, /> Use disk\n/);
});

test("a failed save is recorded as not filed, and a restart files it again under the same id", async () => {
  const broken = desk({ backend: { kind: "script", command: ["/nonexistent/backend"] }, results: [picks("Memory")] });
  const asked = broken.d.ask(form({ callId: "call-1" }));
  assert.equal(asked.status, "open");
  const item = await asked.done;
  const [failed] = await item.filed;
  assert.equal(failed.ok, false);
  assert.match(failed.error, /the backend script could not start/);
  const fresh = desk();
  const retried = fresh.d.recover(broken.entries);
  assert.equal(retried.length, 1);
  const recovered = fresh.d.answered.get(form({ callId: "call-1" }).id);
  const [filing] = (await recovered?.filed) ?? [];
  assert.equal(filing.ok, true);
  assert.equal(filing.id, item.decisions[0].id);
  assert.equal(
    fresh.d.ask(form({ callId: "call-1" })).status,
    "answered-before",
    "the recovered answer counts as answered",
  );
  const third = desk();
  assert.equal(third.d.recover([...broken.entries, ...fresh.entries]).length, 0);
});

test("reopenedAtStop: a question answered late after a recover is not reopened, though its reopened panel never ended", () => {
  const { d } = desk();
  const single = form();
  // A session that asked the question, closed it, reopened it, and recorded no end for that reopened panel.
  const session = [
    { type: "custom", customType: OPEN_ENTRY, data: { form: single } },
    { type: "custom", customType: REOPEN_ENTRY, data: { formId: single.id, indexes: [0] } },
  ];
  d.recover(/** @type {any} */ (session));
  assert.deepEqual(
    d.reopenedAtStop(/** @type {any} */ (session)).map((r) => r.indexes),
    [[0]],
  );
  d.answerLate(single, [0], [{ questionId: single.questions[0].id, kind: "typed", answer: "Disk", note: "" }]);
  assert.deepEqual(d.reopenedAtStop(/** @type {any} */ (session)), [], "its answer is on record");
});

test("reopenedAtStop: a form already open again is not reopened twice", () => {
  const { d } = desk();
  const single = form();
  const session = [
    { type: "custom", customType: OPEN_ENTRY, data: { form: single } },
    { type: "custom", customType: REOPEN_ENTRY, data: { formId: single.id, indexes: [0] } },
  ];
  d.recover(/** @type {any} */ (session));
  // The form's panel is open again, waiting its turn.
  void d.ask(single);
  assert.deepEqual(d.reopenedAtStop(/** @type {any} */ (session)), []);
});

test("a saved answer whose receipt entry could not be appended is still told as filed", async () => {
  const cwd = tempDir();
  /** @type {any[]} */
  const told = [];
  const d = new Desk({
    version: "1.0.0",
    append: (customType) => {
      if (customType === FILED_ENTRY) throw new Error("this session was replaced");
    },
    backend: () => ({ kind: "cwd" }),
    cwd: () => cwd,
    source: () => ({ harness: "pi", session: "s-1" }),
    retryDelaysMs: [1, 1],
    onFiled: (_item, decision) => told.push(decision.filing),
    show: (f) => Promise.resolve(/** @type {any} */ (picks("Memory")(f))),
  });
  const asked = d.ask(form());
  const item = await /** @type {any} */ (asked).done;
  const [filing] = await item.filed;
  assert.equal(filing.ok, true);
  assert.equal(told.length, 1, "the person and the model are told once");
  assert.equal(told[0].ok, true);
});
