// A session that cannot keep an entry at each write of a Pi judgment, as when Pi has replaced it. No write that fails
// loses a yes or files one twice, and nothing is thrown into Pi: after each failure a reload records the judgment
// that was left, and the decision model is asked once.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ANSWER_ENTRY, JUDGE_ENTRY } from "../../lib/desk.mjs";
import { phase } from "../../lib/judgments.mjs";
import { until } from "../helpers/fixtures.mjs";
import { instance, records, session, settle } from "../helpers/pi-session.mjs";
import { standIn } from "../helpers/stand-in.mjs";

/** Errors thrown into the process: Pi exits on these. */
/** @type {unknown[]} */
const thrown = [];
const onError = (/** @type {unknown} */ error) => thrown.push(error);
before(() => {
  process.on("uncaughtException", onError);
  process.on("unhandledRejection", onError);
});
after(() => {
  process.off("uncaughtException", onError);
  process.off("unhandledRejection", onError);
});

/** The judge's entries in the session. @param {any} s */
const judgeData = (s) =>
  s.entries.filter((/** @type {any} */ e) => e.customType === JUDGE_ENTRY).map((/** @type {any} */ e) => e.data);
const pendingId = (/** @type {any} */ s) => judgeData(s).find((/** @type {any} */ d) => d.state === "pending")?.id;

/** Which write fails, and what a reload then leaves. */
const WRITES = [
  {
    name: "the pending entry",
    p: 0.9,
    refuse: (/** @type {string} */ type, /** @type {any} */ data) => type === JUDGE_ENTRY && data.state === "pending",
    // The message is not judged: nothing could bring its judgment back after a reload.
    expect: { asked: 0, records: 0, outcome: undefined },
  },
  {
    name: "the Desk's answer entry for a yes",
    p: 0.9,
    refuse: (/** @type {string} */ type) => type === ANSWER_ENTRY,
    expect: { asked: 1, records: 1, outcome: "file" },
  },
  {
    name: "the outcome entry after a yes was handed to the Desk",
    p: 0.9,
    refuse: (/** @type {string} */ type, /** @type {any} */ data) => type === JUDGE_ENTRY && data.outcome === "file",
    expect: { asked: 1, records: 1, outcome: undefined },
  },
  {
    name: "the outcome entry of a no",
    p: 0.1,
    refuse: (/** @type {string} */ type, /** @type {any} */ data) => type === JUDGE_ENTRY && data.outcome === "skip",
    expect: { asked: 1, records: 0, outcome: "skip" },
  },
  {
    name: "the outcome entry of an unreachable model",
    p: "fail",
    refuse: (/** @type {string} */ type, /** @type {any} */ data) =>
      type === JUDGE_ENTRY && data.outcome === "unreachable",
    expect: { asked: 1, records: 0, outcome: "unreachable" },
  },
  {
    name: "the entry that keeps a notice told",
    p: "fail",
    refuse: (/** @type {string} */ type, /** @type {any} */ data) => type === JUDGE_ENTRY && Boolean(data.told),
    expect: { asked: 1, records: 0, outcome: "unreachable" },
  },
];

for (const write of WRITES)
  test(`a session that cannot keep ${write.name} loses no yes, files nothing twice and throws nothing`, async (t) => {
    thrown.length = 0;
    const server = await standIn(() => /** @type {any} */ (write.p));
    t.after(server.close);
    const s = session();
    const config = join(s.cwd, "settings.json");
    writeFileSync(
      config,
      JSON.stringify({ backend: { kind: "cwd" }, classifier: { url: server.url, model: "example-decider" } }),
    );
    process.env.PI_DECISIONS_CONFIG = config;
    const f = instance(s);
    f.faults.refuse = write.refuse;
    f.emit("input", { source: "interactive", text: "drop the cache" });
    await until(() => server.got.length === write.expect.asked, "the request");
    // The verdict comes back over HTTP in a later turn of the event loop; the refused write is the one it makes.
    await until(() => !pendingId(s) || phase(pendingId(s)) !== "running", "the verdict, while the write is refused");
    f.faults.refuse = undefined;
    f.stop("reload");
    const g = instance(s, { reason: "reload" });
    const outcome = () => judgeData(s).find((/** @type {any} */ d) => d.outcome)?.outcome;
    await until(
      () =>
        records(s).length === write.expect.records &&
        outcome() === write.expect.outcome &&
        (!pendingId(s) || phase(pendingId(s)) === undefined),
      () =>
        `the start after the reload to end with ${write.expect.records} records and outcome ${write.expect.outcome}`,
    );
    // Nothing more comes: no second request, record or outcome.
    await settle();
    const id = pendingId(s);
    if (id) assert.equal(phase(id), undefined, "nothing is left in the registry");
    assert.equal(server.got.length, write.expect.asked, "times the decision model was asked");
    assert.equal(records(s).length, write.expect.records, "records filed");
    assert.equal(judgeData(s).find((/** @type {any} */ d) => d.outcome)?.outcome, write.expect.outcome);
    await g.stop("quit");
    assert.deepEqual(thrown, [], "nothing thrown into Pi");
  });

test("a start that records a verdict left ready throws nothing when the session cannot keep the notice", async (t) => {
  thrown.length = 0;
  /** @type {(() => void)[]} */
  const held = [];
  const server = await standIn(() => new Promise((r) => held.push(() => r("fail"))));
  t.after(server.close);
  const s = session();
  const config = join(s.cwd, "settings.json");
  writeFileSync(
    config,
    JSON.stringify({ backend: { kind: "cwd" }, classifier: { url: server.url, model: "example-decider" } }),
  );
  process.env.PI_DECISIONS_CONFIG = config;
  const f = instance(s);
  f.emit("input", { source: "interactive", text: "drop the cache" });
  await until(() => held.length === 1, "the request");
  // The verdict arrives while a reload is under way, so it waits for the next start.
  f.stop("reload");
  for (const go of held) go();
  await until(() => phase(pendingId(s)) === "ready", "the verdict");
  const g = instance(s, {
    reason: "reload",
    refuse: (/** @type {string} */ type, /** @type {any} */ data) => type === JUDGE_ENTRY && Boolean(data.told),
  });
  assert.equal(judgeData(s).find((/** @type {any} */ d) => d.outcome)?.outcome, "unreachable");
  await g.stop("quit");
  assert.deepEqual(thrown, [], "nothing thrown into Pi");
});
