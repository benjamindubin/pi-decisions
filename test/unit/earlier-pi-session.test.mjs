// After an update from version 1.0.0, in Pi: its settings and sessions can still hold what its decision model used and
// left. The settings load, the person is told once that nothing is judged now, a session with judged messages opens
// and judges none of them, and its records are still listed, shown and filed.
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { earlierPiSession } from "../helpers/earlier-version.mjs";
import { until } from "../helpers/fixtures.mjs";
import { instance, records, session, settle } from "../helpers/pi-session.mjs";

const CLASSIFIER = { url: "http://127.0.0.1:9/v1", model: "example-decider" };

/** Settings version 1.0.0 took, and settings it reported as not valid. */
const OLD_SETTINGS = [
  { name: "an endpoint", old: { classifier: CLASSIFIER, decisionCutoff: 0.4, classifierTimeoutMs: 1000 } },
  { name: "a model in Pi", old: { classifier: { model: "example/decider" } } },
  { name: "values that were never valid", old: { classifier: 7, decisionCutoff: 2, classifierTimeoutMs: "soon" } },
];

/** Writes the session's settings and returns the file's path. @param {any} s @param {any} settings */
function settingsOf(s, settings) {
  const path = join(s.cwd, "config.json");
  writeFileSync(path, JSON.stringify(settings));
  process.env.PI_DECISIONS_CONFIG = path;
  return path;
}

/** Counts the requests this process sends while the test runs. @param {import("node:test").TestContext} t */
function requests(t) {
  /** @type {string[]} */
  const sent = [];
  t.mock.method(globalThis, "fetch", async (/** @type {any} */ url) => {
    sent.push(String(url));
    throw new Error("no network in this test");
  });
  return sent;
}

for (const { name, old } of OLD_SETTINGS)
  test(`settings that still name a decision model as ${name} load, and the person is told once that nothing is judged`, async (t) => {
    const sent = requests(t);
    const s = session();
    const path = settingsOf(s, {
      backend: { kind: "folder", path: join(s.cwd, "decisions") },
      maxQuestionLength: 12,
      ...old,
    });
    const before = readFileSync(path, "utf8");
    const f = instance(s);
    t.after(() => f.stop());
    const notice = `pi-decisions: the messages you type are no longer judged, so none is filed on its own. /decide saves a decision. To stop this notice, delete classifier from ${path}.`;
    assert.deepEqual(f.uiNotices, [{ text: notice, type: "warning" }]);
    f.emit("input", { source: "interactive", text: "go with plan B" });
    const refused = await f.tools.get("decision_ask").execute(
      "long",
      {
        questions: [
          { question: "Which plan do you want?", options: [{ label: "A" }, { label: "B" }], recommended: "A" },
        ],
      },
      undefined,
      undefined,
      f.ctx,
    );
    assert.match(refused.content[0].text, /12 characters/, "the other settings apply");
    await f.run("decide", "keep the cache");
    await until(() => records(s).length === 1, "the record");
    f.stop("reload");
    const g = instance(s, { reason: "reload" });
    t.after(() => g.stop());
    await settle();
    assert.deepEqual(g.uiNotices, [], "told once per session");
    assert.equal(records(s).length, 1, "only the /decide is filed");
    assert.deepEqual(sent, []);
    assert.equal(readFileSync(path, "utf8"), before, "the settings file is left as it is");
  });

test("a null decision model gives no notice, whatever its other settings hold", () => {
  const s = session();
  settingsOf(s, { backend: { kind: "cwd" }, classifier: null, decisionCutoff: 2, classifierTimeoutMs: -1 });
  const f = instance(s);
  f.stop();
  assert.deepEqual(f.uiNotices, []);
});

test("a session that cannot keep the notice starts all the same", async (t) => {
  const s = session();
  settingsOf(s, { backend: { kind: "cwd" }, classifier: CLASSIFIER });
  const f = instance(s, { refuse: (_type, data) => Boolean(data?.told) });
  t.after(() => f.stop());
  assert.deepEqual(f.uiNotices, []);
  await f.run("decisions");
  assert.match(f.notes.at(-1) ?? "", /No questions or decisions/);
});

test("a backend that cannot be used does not hide the notice about the decision model", () => {
  const s = session();
  settingsOf(s, { backend: { kind: "nowhere" }, classifier: CLASSIFIER });
  const f = instance(s);
  f.stop();
  assert.equal(f.uiNotices.length, 2);
  assert.match(f.uiNotices[0].text, /backend\.kind must be/);
  assert.match(f.uiNotices[1].text, /no longer judged/);
});

/** The judged record whose save version 1.0.0 gave up on, as its session keeps it. @param {any[]} entries */
const unsaved = (entries) => entries.find((e) => e.data?.typed === "drop the cache").data.decisions[0].record;

test("a session with judged messages opens, judges none, and still lists and shows their records", async (t) => {
  const sent = requests(t);
  const s = session();
  settingsOf(s, { backend: { kind: "cwd" }, classifier: CLASSIFIER });
  s.entries.push(...earlierPiSession(s.cwd));
  const judged = () => s.entries.filter((/** @type {any} */ e) => e.customType === "pi-decisions-judge" && e.data.id);
  const before = judged().length;
  const f = instance(s, { reason: "resume" });
  t.after(() => f.stop());
  await until(() => records(s).length === 3, "the record filed again");
  await settle();
  assert.deepEqual(sent, [], "the message left pending is not judged");
  assert.equal(judged().length, before, "no judgment is added to the session");
  await f.run("decisions");
  const lines = (f.notes.at(-1) ?? "").split("\n");
  assert.equal(lines.length, 3, lines.join("\n"));
  for (const [i, words] of ["go-with-plan-b", "keep-the-cache", "drop-the-cache"].entries())
    assert.match(
      lines[i],
      new RegExp(`^dec-[0-9a-f]{12} {2}-> {2}${s.cwd}/decisions/.*-${words}-dec-[0-9a-f]{12}\\.md$`),
    );
  const card = f.renderers
    .get("pi-decisions-answer")(
      s.entries.find((/** @type {any} */ e) => e.data?.typed === "go with plan B"),
      { expanded: true },
      {
        fg: (/** @type {any} */ _c, /** @type {any} */ x) => x,
        bold: (/** @type {any} */ x) => x,
        style: (/** @type {any} */ x) => x,
      },
    )
    .render(100)
    .join("\n");
  assert.match(card, /Filed by the decision model \(0\.81\)/);
  assert.match(card, /go with plan B/);
});

test("the opened card of a record that was moved aside names the place where it is now", async (t) => {
  const s = session();
  settingsOf(s, { backend: { kind: "cwd" } });
  s.entries.push(...earlierPiSession(s.cwd));
  const f = instance(s, { reason: "resume" });
  t.after(() => f.stop());
  const plain = (/** @type {any} */ _style, /** @type {any} */ text) => text;
  const place = (/** @type {string} */ typed) => {
    const entry = s.entries.find((/** @type {any} */ e) => e.data?.typed === typed);
    const card = f.renderers.get("pi-decisions-answer")(
      entry,
      { expanded: true },
      { fg: plain, bold: (/** @type {any} */ x) => x, style: (/** @type {any} */ x) => x },
    );
    const { fileName } = entry.data.decisions[0].record;
    const rows = card.render(400).find((/** @type {string} */ row) => row.includes(fileName));
    return rows.split("Saved to ")[1].split(" · ")[0].replace(fileName, "");
  };
  assert.equal(place("approved"), `${s.cwd}/decisions/removed/`);
  assert.equal(place("go with plan B"), `${s.cwd}/decisions/`);
});

test("a judged record whose save failed is filed at the start, with its id and bytes, and the agent is told nothing", async (t) => {
  const s = session();
  settingsOf(s, { backend: { kind: "cwd" } });
  s.entries.push(...earlierPiSession(s.cwd));
  const f = instance(s, { reason: "resume" });
  t.after(() => f.stop());
  const { id, fileName, markdown } = unsaved(s.entries);
  await until(() => records(s).length === 3, "the record filed again");
  assert.equal(readFileSync(join(s.cwd, "decisions", fileName), "utf8"), markdown);
  assert.match(fileName, new RegExp(`${id}\\.md$`));
  assert.deepEqual(f.messages, []);
});

test("an interpretation can be added to a judged record, and keeps every byte before it", async (t) => {
  const s = session();
  settingsOf(s, { backend: { kind: "cwd" } });
  s.entries.push(...earlierPiSession(s.cwd));
  const f = instance(s, { reason: "resume" });
  t.after(() => f.stop());
  const { id, fileName, markdown } = s.entries.find((e) => e.data?.typed === "go with plan B").data.decisions[0].record;
  const added = await f.tools
    .get("decision_interpret")
    .execute("interpret-1", { decisionId: id, text: "Plan B it is." }, undefined, undefined, f.ctx);
  assert.equal(added.content[0].text, `Interpretation added to ${id}.`);
  const now = readFileSync(join(s.cwd, "decisions", fileName), "utf8");
  assert.ok(now.startsWith(`${markdown.trimEnd()}\n\n## Interpretation (agent-written`), now);
});

test("/decisions retry files a judged record whose save still fails at the start, and the agent hears of neither", async (t) => {
  const s = session();
  const blocked = join(s.cwd, "blocked");
  writeFileSync(blocked, "");
  settingsOf(s, { backend: { kind: "folder", path: blocked } });
  s.entries.push(...earlierPiSession(s.cwd));
  const saved = process.env.PI_DECISIONS_RETRY_DELAYS_MS;
  process.env.PI_DECISIONS_RETRY_DELAYS_MS = "0";
  t.after(() => {
    if (saved === undefined) delete process.env.PI_DECISIONS_RETRY_DELAYS_MS;
    else process.env.PI_DECISIONS_RETRY_DELAYS_MS = saved;
  });
  const f = instance(s, { reason: "resume" });
  t.after(() => f.stop());
  await until(() => f.uiNotices.length === 1, "the notice of the failed save");
  const { id, fileName, markdown } = unsaved(s.entries);
  assert.match(f.uiNotices[0].text, new RegExp(`a decision was not filed after retrying\\.\\n${id}: `));
  rmSync(blocked);
  await f.run("decisions", "retry");
  assert.equal(f.notes.at(-1), `${id} filed: ${join(blocked, fileName)}`);
  assert.equal(readFileSync(join(blocked, fileName), "utf8"), markdown);
  assert.deepEqual(f.messages, []);
});
