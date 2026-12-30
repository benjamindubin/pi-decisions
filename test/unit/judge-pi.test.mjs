// The Pi end of the judge: each message the person types is put to the decision model in the background, and a yes at
// the cut-off files it through the backend with the model's probability. The model is told nothing, a reload neither
// loses a judgment nor makes one twice, a quit waits only up to quitWaitMs, and an unreachable model is told once.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { JUDGE_ENTRY } from "../../lib/desk.mjs";
import { readFront } from "../../lib/record.mjs";
import { SCRIPT_OK, until, WAIT_LIMIT_MS } from "../helpers/fixtures.mjs";
import { instance, records, session } from "../helpers/pi-session.mjs";
import { standIn } from "../helpers/stand-in.mjs";

/**
 * A session whose settings name the stand-in endpoint as the decision model.
 * @param {string} url
 * @param {Record<string, unknown>} [more]
 */
function judged(url, more = {}) {
  const s = session();
  const config = join(s.cwd, "config.json");
  writeFileSync(
    config,
    JSON.stringify({ backend: { kind: "cwd" }, classifier: { url, model: "example-decider" }, ...more }),
  );
  process.env.PI_DECISIONS_CONFIG = config;
  return s;
}

/**
 * The judge's entries in the session.
 * @param {any} s
 * @returns {any[]}
 */
const judgeEntries = (s) =>
  s.entries.filter((/** @type {any} */ e) => e.customType === JUDGE_ENTRY).map((/** @type {any} */ e) => e.data);

/** A message the person types at the prompt. @param {any} f @param {string} text */
const typeMessage = (f, text, source = "interactive") => f.emit("input", { source, text });

test("a typed decision is filed with the model's probability and the model is told nothing", async (t) => {
  const server = await standIn(() => 0.81);
  t.after(server.close);
  const s = judged(server.url);
  s.entries.push({
    type: "message",
    id: "a1",
    message: { role: "assistant", content: [{ type: "text", text: "Plan A or plan B?" }] },
  });
  const f = instance(s);
  typeMessage(f, "go with plan B");
  await until(() => records(s).length === 1, "the judged record");
  const front = readFront(records(s)[0]);
  assert.equal(front.filed_by, "decision model");
  assert.equal(front.judge_probability, 0.81);
  assert.equal(front.judge_model, `example-decider at ${server.url}`);
  assert.match(records(s)[0], /> Plan A or plan B\?/);
  assert.match(records(s)[0], /> go with plan B\n/);
  assert.equal(server.got[0].body.state.assistant_before, "Plan A or plan B?");
  assert.deepEqual(f.messages, [], "no message to the model");
  assert.deepEqual(f.userMessages, [], "no prompt to the model");
  assert.match(f.card(), /Filed by the decision model \(0\.81\)/);
  await f.run("decisions");
  assert.match(f.notes.at(-1) ?? "", /^judged 1 \(0\.81\): dec-[0-9a-f]{12} {2}-> .*decisions\/.*\.md/);
});

test("below the cut-off, a command, or a message an extension sent is not filed", async (t) => {
  const server = await standIn((body) => (body.state.message === "is it built?" ? 0.3 : 0.9));
  t.after(server.close);
  const s = judged(server.url, { decisionCutoff: 0.5 });
  const f = instance(s);
  typeMessage(f, "is it built?");
  typeMessage(f, "/skill:review approved");
  typeMessage(f, "approved", "extension");
  await until(() => judgeEntries(s).some((d) => d.outcome === "skip"), "the judgment");
  assert.equal(server.got.length, 1);
  assert.deepEqual(records(s), []);
});

test("an unreachable model files nothing and is told once per session, across a reload", async () => {
  const s = judged("http://127.0.0.1:9/v1");
  const f = instance(s);
  typeMessage(f, "approved");
  await until(() => f.notes.some((n) => /could not be reached/.test(n)), "the notice");
  typeMessage(f, "ship it");
  await until(() => judgeEntries(s).filter((d) => d.outcome === "unreachable").length === 2, "the second judgment");
  f.stop();
  const g = instance(s, { reason: "reload" });
  typeMessage(g, "merge it");
  await until(() => judgeEntries(s).filter((d) => d.outcome === "unreachable").length === 3, "the third judgment");
  assert.equal([...f.notes, ...g.notes].filter((n) => /could not be reached/.test(n)).length, 1);
  assert.deepEqual(records(s), []);
  assert.deepEqual([...f.messages, ...g.messages], []);
});

test("a judgment running at a reload goes on, and the next instance records and files it once", async (t) => {
  /** @type {(() => void)[]} */
  const held = [];
  let calls = 0;
  const server = await standIn(() => {
    calls += 1;
    return new Promise((r) => held.push(() => r(0.9)));
  });
  t.after(server.close);
  const s = judged(server.url);
  const f = instance(s);
  typeMessage(f, "drop the cache");
  await until(() => calls === 1, "the request");
  f.stop("reload");
  const g = instance(s, { reason: "reload" });
  for (const release of held) release();
  await until(() => records(s).length === 1, "the record, filed by the new instance");
  const h = instance(s, { reason: "reload" });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(records(s).length, 1, "filed once");
  assert.equal(calls, 1, "the decision model was asked once, across both reloads");
  assert.equal(judgeEntries(s).filter((d) => d.outcome === "file").length, 1, "one outcome in the session");
  assert.deepEqual([...f.messages, ...g.messages, ...h.messages], []);
});

test("a quit waits up to quitWaitMs; a message still being judged is judged at the next start, once", async (t) => {
  /** @type {(() => void)[]} */
  const held = [];
  let slowCalls = 0;
  const server = await standIn((body) => {
    if (body.state.message !== "slow") return new Promise((r) => setTimeout(() => r(0.9), 30));
    slowCalls += 1;
    return slowCalls === 1 ? new Promise((r) => held.push(() => r(0.9))) : 0.9;
  });
  t.after(server.close);
  const s = judged(server.url, { quitWaitMs: 200 });
  const f = instance(s);
  typeMessage(f, "keep it");
  await f.stop("quit");
  assert.equal(records(s).length, 1, "the judgment and its save ended before the quit");
  const g = instance(s);
  typeMessage(g, "slow");
  await until(() => held.length === 1, "the held request");
  const started = Date.now();
  await g.stop("quit");
  // quitWaitMs, the documented setting this test is about: the quit ends at its 200 ms, far below this bound.
  assert.ok(Date.now() - started < 2_000, "the quit waited only up to quitWaitMs");
  assert.equal(records(s).length, 1, "nothing filed for the judgment the quit stopped");
  for (const release of held) release();
  const h = instance(s, { reason: "resume" });
  await until(() => records(s).length === 2, "the message judged at the next start");
  h.stop("reload");
  const k = instance(s, { reason: "reload" });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(slowCalls, 2, "asked again once after the quit, and not after the reload");
  assert.equal(records(s).length, 2);
  assert.deepEqual([...g.messages, ...h.messages, ...k.messages], []);
});

test("a model that does not answer in time is told once, leaves nothing pending, and is not asked again after a reload", async (t) => {
  let calls = 0;
  const server = await standIn(() => {
    calls += 1;
    return new Promise(() => {});
  });
  t.after(server.close);
  // classifierTimeoutMs, the documented setting this test is about. Its limit starts before the request is sent, so a
  // short one can end the judgment before the model has the question; the request gets the usual wait.
  const s = judged(server.url, { classifierTimeoutMs: WAIT_LIMIT_MS });
  const f = instance(s);
  typeMessage(f, "approved");
  await until(() => calls === 1, "the request");
  await until(
    () => judgeEntries(s).some((d) => d.outcome === "unreachable"),
    "the judgment to end at the time limit",
    2 * WAIT_LIMIT_MS,
  );
  assert.equal(f.notes.filter((n) => /could not be reached/.test(n)).length, 1);
  f.stop("reload");
  const g = instance(s, { reason: "reload" });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(calls, 1);
  assert.deepEqual(records(s), []);
  assert.deepEqual(
    g.notes.filter((n) => /could not be reached/.test(n)),
    [],
  );
});

test("the same words in two messages are two decisions, and /decisions remove N moves one aside", async (t) => {
  const server = await standIn(() => 0.7);
  t.after(server.close);
  const s = judged(server.url);
  const f = instance(s);
  typeMessage(f, "approved");
  typeMessage(f, "approved");
  await until(() => records(s).length === 2, "two records");
  await until(
    () => s.entries.filter((/** @type {any} */ e) => e.customType === "pi-decisions-filed" && e.data?.ok).length === 2,
    "the receipts",
  );
  await f.run("decisions", "remove 1");
  assert.match(
    f.notes.at(-1) ?? "",
    /^Moved dec-[0-9a-f]{12} to .*decisions\/removed\/.*\.md\. It is no longer listed\.$/,
  );
  assert.equal(records(s).length, 1, "one record left the records folder");
  await f.run("decisions");
  assert.match(f.notes.at(-1) ?? "", /^judged 1 \(0\.70\): /);
  assert.doesNotMatch(f.notes.at(-1) ?? "", /judged 2/);
});

/**
 * Writes the session's settings with a backend, keeping the decision model.
 * @param {any} s
 * @param {string} url
 * @param {any} backend
 */
const settingsWith = (s, url, backend) =>
  writeFileSync(join(s.cwd, "config.json"), JSON.stringify({ backend, classifier: { url, model: "example-decider" } }));

/** Waits for one judged record's receipt in the session. @param {any} s */
const receipt = (s) =>
  until(
    () => s.entries.some((/** @type {any} */ e) => e.customType === "pi-decisions-filed" && e.data?.ok),
    "the receipt",
  );

test("removal follows the backend that saved the record, not the one set now", async (t) => {
  const server = await standIn(() => 0.7);
  t.after(server.close);
  // Saved to the working folder, then the setting moves to a script: the record is still moved aside.
  const s = judged(server.url);
  const f = instance(s);
  typeMessage(f, "approved");
  await receipt(s);
  const script = join(s.cwd, "save.cjs");
  writeFileSync(script, SCRIPT_OK);
  settingsWith(s, server.url, { kind: "script", command: [process.execPath, script] });
  f.stop();
  const g = instance(s, { reason: "reload" });
  await g.run("decisions", "remove 1");
  assert.match(
    g.notes.at(-1) ?? "",
    /^Moved dec-[0-9a-f]{12} to .*decisions\/removed\/.*\.md\. It is no longer listed\.$/,
  );
  assert.equal(records(s).length, 0);
  // Saved by a script, then the setting moves to the working folder: pi-decisions still leaves it to the script.
  const other = judged(server.url);
  const target = join(other.cwd, "kept");
  process.env.TARGET = target;
  t.after(() => delete process.env.TARGET);
  const otherScript = join(other.cwd, "save.cjs");
  writeFileSync(otherScript, SCRIPT_OK);
  settingsWith(other, server.url, { kind: "script", command: [process.execPath, otherScript] });
  const h = instance(other);
  typeMessage(h, "ship it");
  await receipt(other);
  settingsWith(other, server.url, { kind: "cwd" });
  h.stop();
  const k = instance(other, { reason: "reload" });
  await k.run("decisions", "remove 1");
  assert.match(k.notes.at(-1) ?? "", /was saved by your backend script at .*kept.*, so pi-decisions cannot move it/);
});

test("a record moved aside when the session could not note it is reported moved, with where it went", async (t) => {
  const server = await standIn(() => 0.7);
  t.after(server.close);
  const s = judged(server.url);
  const f = instance(s);
  typeMessage(f, "approved");
  await receipt(s);
  f.faults.appends = 1;
  await f.run("decisions", "remove 1");
  assert.match(
    f.notes.at(-1) ?? "",
    /^Moved dec-[0-9a-f]{12} to .*decisions\/removed\/.*\.md\. This session's list could not be updated \(.+\), so \/decisions still lists it at its old place\.$/,
  );
  assert.equal(records(s).length, 0, "the record left the records folder");
});

test("a save a start files again is one a quit waits for", async (t) => {
  const server = await standIn(() => 0.9);
  t.after(server.close);
  const s = judged(server.url);
  const control = join(s.cwd, "control");
  mkdirSync(control);
  const script = join(s.cwd, "save.cjs");
  // Fails while the mode file says so; otherwise says it started and saves once the release file is there.
  writeFileSync(
    script,
    `const fs = require("node:fs"); const path = require("node:path");
const dir = ${JSON.stringify(control)};
let input = ""; process.stdin.on("data", (c) => (input += c)); process.stdin.on("end", () => {
  if (fs.readFileSync(path.join(dir, "mode"), "utf8") === "fail") process.exit(3);
  fs.writeFileSync(path.join(dir, "started"), "");
  const go = () => {
    if (!fs.existsSync(path.join(dir, "release"))) return setTimeout(go, 10);
    const out = path.join(dir, "out");
    const p = JSON.parse(input); fs.mkdirSync(out, { recursive: true });
    const file = path.join(out, p.fileName); fs.writeFileSync(file, p.markdown);
    const back = fs.readFileSync(file);
    console.log(JSON.stringify({ schema: "pi-decisions.receipt.v1", id: p.id, location: file, bytes: back.length,
      sha256: require("node:crypto").createHash("sha256").update(back).digest("hex") }));
  };
  go();
});
`,
  );
  writeFileSync(join(control, "mode"), "fail");
  settingsWith(s, server.url, { kind: "script", command: [process.execPath, script] });
  const saved = process.env.PI_DECISIONS_RETRY_DELAYS_MS;
  process.env.PI_DECISIONS_RETRY_DELAYS_MS = "0";
  t.after(() => {
    if (saved === undefined) delete process.env.PI_DECISIONS_RETRY_DELAYS_MS;
    else process.env.PI_DECISIONS_RETRY_DELAYS_MS = saved;
  });
  const f = instance(s);
  typeMessage(f, "approved");
  await until(
    () =>
      s.entries.some(
        (/** @type {any} */ e) => e.customType === "pi-decisions-filed" && e.data?.ok === false && !e.data.retrying,
      ),
    "the failed save",
  );
  await f.stop("quit");
  writeFileSync(join(control, "mode"), "hold");
  const g = instance(s);
  await until(() => existsSync(join(control, "started")), "the save the start files again");
  let ended = false;
  // Released at the end whatever happens, so the held script never outlives the test.
  t.after(() => writeFileSync(join(control, "release"), ""));
  const quit = Promise.resolve(g.stop("quit")).then(() => {
    ended = true;
  });
  for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
  assert.equal(ended, false, "the quit waits for the save");
  writeFileSync(join(control, "release"), "");
  await quit;
  assert.ok(
    s.entries.some((/** @type {any} */ e) => e.customType === "pi-decisions-filed" && e.data?.ok),
    "the save ended before the quit did",
  );
});

test("a judgment joined after a reload keeps the model that judged it, whatever the settings say now", async (t) => {
  /** @type {(() => void)[]} */
  const held = [];
  const server = await standIn(() => new Promise((r) => held.push(() => r(0.9))));
  t.after(server.close);
  const s = judged(server.url);
  const f = instance(s);
  typeMessage(f, "drop the cache");
  await until(() => held.length === 1, "the request");
  assert.equal(judgeEntries(s)[0].model, `example-decider at ${server.url}`, "the pending entry names the model");
  f.stop("reload");
  writeFileSync(
    join(s.cwd, "config.json"),
    JSON.stringify({ backend: { kind: "cwd" }, classifier: { url: server.url, model: "another-decider" } }),
  );
  instance(s, { reason: "reload" });
  for (const release of held) release();
  await until(() => records(s).length === 1, "the record");
  assert.equal(readFront(records(s)[0]).judge_model, `example-decider at ${server.url}`);
});

for (const [name, classifier] of /** @type {const} */ ([
  ["turned off", undefined],
  ["not valid", { url: 5, model: "" }],
  ["unreachable", { url: "http://127.0.0.1:9/v1", model: "unreachable-decider" }],
]))
  test(`a judgment running at a reload to a decision model ${name} is still taken over and filed`, async (t) => {
    /** @type {(() => void)[]} */
    const held = [];
    const server = await standIn(() => new Promise((r) => held.push(() => r(0.9))));
    t.after(server.close);
    const s = judged(server.url);
    const f = instance(s);
    typeMessage(f, "drop the cache");
    await until(() => held.length === 1, "the request");
    f.stop("reload");
    writeFileSync(
      join(s.cwd, "config.json"),
      JSON.stringify({ backend: { kind: "cwd" }, ...(classifier ? { classifier } : {}) }),
    );
    instance(s, { reason: "reload" });
    for (const release of held) release();
    await until(() => records(s).length === 1, "the record");
    assert.equal(readFront(records(s)[0]).judge_model, `example-decider at ${server.url}`);
  });

test("a quit waits for an interpretation's save that starts when its record's save ends", async (t) => {
  const server = await standIn(() => 0.9);
  t.after(server.close);
  const s = judged(server.url);
  const control = join(s.cwd, "control");
  mkdirSync(control);
  const script = join(s.cwd, "save.cjs");
  // Says it started, then saves once the release file is there.
  writeFileSync(
    script,
    `const fs = require("node:fs"); const path = require("node:path");
const dir = ${JSON.stringify(control)};
let input = ""; process.stdin.on("data", (c) => (input += c)); process.stdin.on("end", () => {
  fs.writeFileSync(path.join(dir, "started"), "");
  const go = () => {
    if (!fs.existsSync(path.join(dir, "release"))) return setTimeout(go, 10);
    const out = path.join(dir, "out");
    const p = JSON.parse(input); fs.mkdirSync(out, { recursive: true });
    const file = path.join(out, p.fileName ?? p.id + ".md"); fs.writeFileSync(file, p.markdown);
    const back = fs.readFileSync(file);
    console.log(JSON.stringify({ schema: "pi-decisions.receipt.v1", id: p.id, location: file, bytes: back.length,
      sha256: require("node:crypto").createHash("sha256").update(back).digest("hex") }));
  };
  go();
});
`,
  );
  settingsWith(s, server.url, { kind: "script", command: [process.execPath, script] });
  t.after(() => writeFileSync(join(control, "release"), ""));
  const f = instance(s);
  typeMessage(f, "approved");
  await until(() => existsSync(join(control, "started")), "the record's save");
  const answer = s.entries.find((/** @type {any} */ e) => e.customType === "pi-decisions-answer");
  const decisionId = answer.data.decisions[0].id;
  // The interpretation waits for the record's save, then starts its own.
  void f.tools
    .get("decision_interpret")
    .execute("interpret-1", { decisionId, text: "The person chose to approve." }, undefined, undefined, f.ctx);
  // The tool has handed the interpretation to the Desk before it returns its promise, so the quit starts at once.
  const quit = f.stop("quit");
  writeFileSync(join(control, "release"), "");
  await quit;
  const receipts = s.entries.filter(
    (/** @type {any} */ e) => e.customType === "pi-decisions-filed" && e.data?.ok && e.data.id === decisionId,
  );
  assert.equal(receipts.length, 2, "the record's save and the interpretation's save both ended before the quit did");
});
