// A script backend can save a record and say something about it, such as that it has no project yet. The agent hears it at
// once, in one message for each form, and the record counts as filed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { STORAGE, until } from "../helpers/fixtures.mjs";
import { ENTER, instance, session, settle } from "../helpers/pi-session.mjs";
import { failingBackend, savingBackend } from "../helpers/saving-backend.mjs";

const NOTICE = "It has no project yet. File it with: project unassigned assign ID --project SLUG";

/** The notice can name a command, so the message first says that the agent has nothing to file. */
const SAVED_MANY = /^Filed\. You do not need to file them\.\n\n/;

/** A session whose backend says `notice` about every record it saves. @param {string} notice */
function saving(notice) {
  const s = session();
  process.env.PI_DECISIONS_CONFIG = savingBackend(s.cwd, notice);
  return s;
}

const noticesOf = (/** @type {any} */ f) =>
  /** @type {any[]} */ (f.messages).filter((m) => m.message.customType === "pi-decisions-notice");
const receipts = (/** @type {any} */ f) =>
  f.ctx.sessionManager.getEntries().filter((/** @type {any} */ e) => e.data?.location?.startsWith("/inbox/"));
const ask = (/** @type {any} */ f, /** @type {any[]} */ questions) =>
  f.tools.get("decision_ask").execute("notice-1", { questions }, undefined, undefined, f.ctx);

for (const idle of [true, false])
  test(`a notice about saved answers reaches ${idle ? "an idle" : "a working"} agent at once, in one message`, async () => {
    const f = instance(saving(NOTICE), { idle });
    await ask(f, [STORAGE, { ...STORAGE, question: "Which region should serve it?" }]);
    await f.type([ENTER, ENTER, ENTER]);
    await until(() => noticesOf(f).length > 0, "the notice to reach the agent");
    await settle();
    assert.equal(receipts(f).length, 2, "both answers are filed");
    const [told, ...more] = noticesOf(f);
    assert.equal(more.length, 0, "one message for the form");
    assert.deepEqual(told.options, idle ? { triggerTurn: true } : { deliverAs: "steer" });
    assert.match(told.message.content, SAVED_MANY);
    for (const { data } of receipts(f)) assert.ok(told.message.content.includes(`${data.id}: ${NOTICE}`));
  });

test("answers that are filed at the next start give one notice for all of them", async (t) => {
  const delays = process.env.PI_DECISIONS_RETRY_DELAYS_MS;
  t.after(() => {
    if (delays === undefined) delete process.env.PI_DECISIONS_RETRY_DELAYS_MS;
    else process.env.PI_DECISIONS_RETRY_DELAYS_MS = delays;
  });
  process.env.PI_DECISIONS_RETRY_DELAYS_MS = "1";
  const s = saving(NOTICE);
  const config = process.env.PI_DECISIONS_CONFIG;
  process.env.PI_DECISIONS_CONFIG = failingBackend(s.cwd);
  const before = instance(s, { idle: true });
  await ask(before, [STORAGE, { ...STORAGE, question: "Which region should serve it?" }]);
  await before.type([ENTER, ENTER, ENTER]);
  await until(
    () => before.messages.some((m) => m.message.customType === "pi-decisions-not-filed"),
    "both saves to fail",
  );
  assert.equal(noticesOf(before).length, 0);

  process.env.PI_DECISIONS_CONFIG = config;
  const after = instance(s, { idle: true, fresh: true });
  await until(() => noticesOf(after).length > 0, "the notice to reach the agent after the start");
  await settle();
  assert.equal(receipts(after).length, 2, "both answers are filed");
  const [told, ...more] = noticesOf(after);
  assert.equal(more.length, 0, "one message for both answers");
  assert.match(told.message.content, SAVED_MANY);
  for (const { data } of receipts(after)) assert.ok(told.message.content.includes(`${data.id}: ${NOTICE}`));
});

test("a notice about one answer says that the agent need not file it", async () => {
  const f = instance(saving(NOTICE), { idle: true });
  await ask(f, [STORAGE]);
  await f.type([ENTER]);
  await until(() => noticesOf(f).length > 0, "the notice to reach the agent");
  assert.match(noticesOf(f)[0].message.content, /^Filed\. You do not need to file it\.\n\n/);
});

test("without a notice the agent gets no message about the filing", async () => {
  const f = instance(saving(""), { idle: true });
  await ask(f, [STORAGE]);
  await f.type([ENTER]);
  await until(() => receipts(f).length === 1, "the answer to be filed");
  await settle();
  assert.equal(noticesOf(f).length, 0);
});
