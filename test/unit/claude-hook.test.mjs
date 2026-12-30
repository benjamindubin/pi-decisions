// The Claude Code hook, run exactly as Claude Code runs it: `node lib/claude-hook.mjs <action>` with the event as JSON on
// standard input, against a real transcript file in a throwaway folder, with a stand-in decision-model endpoint.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs, {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  answerPrompt,
  deliver,
  judgeInBackground,
  leave,
  onPrompt,
  stateFolder,
  take,
} from "../../lib/claude-hook.mjs";
import { readFront } from "../../lib/record.mjs";
import { SCRIPT_OK, tempDir, untilExit } from "../helpers/fixtures.mjs";
import { standIn } from "../helpers/stand-in.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const HOOK = join(repo, "lib", "claude-hook.mjs");

/**
 * A throwaway home for one test: settings, state, a records folder and a transcript.
 * @param {import("node:test").TestContext} t
 * @param {any} [settings]
 */
function home(t, settings = {}) {
  const dir = tempDir("pi-decisions-cc-", t);
  const records = join(dir, "records");
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ backend: { kind: "folder", path: records }, ...settings }));
  const transcript = join(dir, "session.jsonl");
  writeFileSync(transcript, "");
  /** @type {Record<string, string | undefined>} */
  const env = { ...process.env, PI_DECISIONS_CONFIG: config, XDG_STATE_HOME: join(dir, "state") };
  delete env.PI_DECISIONS_CLASSIFIER_TOKEN;
  return { dir, records, transcript, env };
}

/**
 * Adds transcript lines.
 * @param {string} path
 * @param {any[]} entries
 */
function write(path, entries) {
  writeFileSync(path, entries.map((e) => `${JSON.stringify(e)}\n`).join(""), { flag: "a" });
}

const assistant = (/** @type {string} */ text, uuid = "a-1") => ({
  type: "assistant",
  uuid,
  sessionId: "s-1",
  message: { role: "assistant", content: [{ type: "text", text }] },
});
const typed = (/** @type {string} */ text, /** @type {string} */ promptId, origin = true) => ({
  type: "user",
  uuid: `u-${promptId}`,
  promptId,
  sessionId: "s-1",
  timestamp: "2026-11-09T15:00:00Z",
  ...(origin ? { origin: { kind: "human" } } : {}),
  message: { role: "user", content: text },
});

/**
 * Runs the hook as Claude Code does and returns its parsed output, or null when it printed nothing.
 * @param {import("node:test").TestContext} t
 * @param {string} action
 * @param {any} event
 * @param {Record<string, string | undefined>} env
 * @param {string} [raw]  standard input as given, instead of the event
 * @param {string} [hook]  the path the hook is started by
 */
async function run(t, action, event, env, raw, hook = HOOK) {
  const child = spawn(process.execPath, [hook, action], { env, stdio: ["pipe", "pipe", "pipe"], signal: t.signal });
  untilExit(t, child);
  let out = "";
  child.stdout.on("data", (c) => {
    out += c;
  });
  child.stdin.end(raw ?? JSON.stringify(event));
  const code = await new Promise((r) => child.on("close", r));
  assert.equal(code, 0, "the hook always exits 0");
  return out ? JSON.parse(out) : null;
}

/**
 * The event Claude Code sends for a prompt.
 * @param {{ transcript: string, dir: string }} h
 * @param {string} prompt
 * @param {string} promptId
 */
const promptEvent = (h, prompt, promptId) => ({
  session_id: "s-1",
  transcript_path: h.transcript,
  cwd: h.dir,
  prompt_id: promptId,
  permission_mode: "default",
  hook_event_name: "UserPromptSubmit",
  prompt,
});

/** The records in a folder, read. @param {string} folder */
const recordsIn = (folder) =>
  existsSync(folder)
    ? readdirSync(folder)
        .filter((n) => n.endsWith(".md"))
        .map((n) => readFileSync(join(folder, n), "utf8"))
    : [];

test("/decide files the words verbatim, blocks the prompt with where it went, and tells the agent with the next prompt", async (t) => {
  const h = home(t);
  const words = "use the disk cache\n  and keep  the spacing";
  const out = await run(t, "user-prompt-submit", promptEvent(h, `/decide ${words}\n`, "p-1"), h.env);
  assert.equal(out.decision, "block");
  assert.match(
    out.reason,
    /^Filed as dec-[0-9a-f]{12}: .*records\/.*\.md\. The agent is told with your next message\.$/,
  );
  assert.equal(out.hookSpecificOutput.suppressOriginalPrompt, true);
  const [record] = recordsIn(h.records);
  assert.match(record, /> use the disk cache\n> {3}and keep {2}the spacing/);
  const front = readFront(record);
  assert.equal(front.answer_kind, "volunteered");
  assert.equal(front.source_harness, "claude-code");
  assert.equal(front.source_command, "/decide");
  assert.equal(Object.hasOwn(front, "filed_by"), false);
  const next = await run(t, "user-prompt-submit", promptEvent(h, "carry on", "p-2"), h.env);
  assert.equal(next.systemMessage, undefined);
  assert.match(
    next.hookSpecificOutput.additionalContext,
    /^The person filed a decision with \/decide, in their words: /,
  );
  assert.match(next.hookSpecificOutput.additionalContext, /You do not need to file it\.$/);
  assert.equal(await run(t, "user-prompt-submit", promptEvent(h, "and again", "p-3"), h.env), null, "told once");
});

test("/answer files the words with the assistant's last message as the question it answers", async (t) => {
  const h = home(t);
  write(h.transcript, [assistant("Ship today, or wait for review?")]);
  const out = await run(t, "user-prompt-submit", promptEvent(h, "/answer wait for review", "p-1"), h.env);
  assert.equal(out.decision, "block");
  const [record] = recordsIn(h.records);
  assert.match(
    record,
    /The agent's message just before the owner's answer, verbatim:\n\n> Ship today, or wait for review\?/,
  );
  assert.match(record, /## Owner's answer \(verbatim, captured\)\n\n> wait for review\n/);
  assert.equal(readFront(record).answer_kind, "typed");
  const next = await run(t, "user-prompt-submit", promptEvent(h, "ok", "p-2"), h.env);
  assert.match(next.hookSpecificOutput.additionalContext, /answered your last message with \/answer/);
});

test("a command without words files nothing and still never reaches the agent", async (t) => {
  const h = home(t);
  const out = await run(t, "user-prompt-submit", promptEvent(h, "/decide   ", "p-1"), h.env);
  assert.equal(out.decision, "block");
  assert.match(out.reason, /Nothing was filed/);
  assert.deepEqual(recordsIn(h.records), []);
});

test("without a decision model, an ordinary prompt passes through untouched", async (t) => {
  const h = home(t);
  assert.equal(await run(t, "user-prompt-submit", promptEvent(h, "go with plan B", "p-1"), h.env), null);
});

test("the hook lets everything through when its input is not JSON", async (t) => {
  const h = home(t);
  assert.equal(await run(t, "user-prompt-submit", null, h.env, "not json"), null);
  assert.equal(await run(t, "stop", null, h.env, ""), null);
});

// The kill timer fails the test, naming it, if the record never comes.
test("a typed decision is judged in the background, filed with the model's probability, and shown to the person only", {
  timeout: 30_000,
}, async (t) => {
  const server = await standIn(() => 0.81);
  t.after(server.close);
  const h = home(t, { classifier: { url: server.url, model: "example-decider" } });
  write(h.transcript, [assistant("Plan A or plan B?")]);
  const event = promptEvent(h, "go with plan B", "p-1");
  // Claude Code writes the prompt's entry after the hook has returned.
  assert.equal(await run(t, "user-prompt-submit", event, h.env), null, "the prompt goes on at once, unchanged");
  write(h.transcript, [typed("go with plan B", "p-1")]);
  /** @type {any} */
  let shown = null;
  while (!shown) shown = await run(t, "stop", { session_id: "s-1", hook_event_name: "Stop" }, h.env);
  assert.match(
    shown.systemMessage,
    /^pi-decisions: the decision model filed your message as a decision \(0\.81\): .*\.md\./,
  );
  const [record] = recordsIn(h.records);
  const front = readFront(record);
  assert.equal(front.filed_by, "decision model");
  assert.equal(front.judge_probability, 0.81);
  assert.equal(front.source_message, "u-p-1");
  assert.match(record, /> Plan A or plan B\?/);
  assert.equal(server.got[0].body.state.message, "go with plan B");
  assert.equal(server.got[0].body.state.assistant_before, "Plan A or plan B?");
  const next = await run(t, "user-prompt-submit", promptEvent(h, "/decisions", "p-2"), h.env);
  assert.match(next.reason, /^judged 1 \(0\.81\): dec-/);
  assert.equal(next.hookSpecificOutput.additionalContext, undefined, "the agent is told nothing of it");
});

test("below the cut-off, or for a message the person did not type, nothing is filed", async (t) => {
  const server = await standIn((body) => (body.state.message === "is it built?" ? 0.2 : 0.9));
  t.after(server.close);
  const h = home(t, { classifier: { url: server.url, model: "m" }, decisionCutoff: 0.5 });
  write(h.transcript, [typed("is it built?", "p-1"), typed("approved", "p-2", false)]);
  assert.equal(await judgeInBackground(promptEvent(h, "is it built?", "p-1"), { env: h.env }), "skipped");
  assert.equal(await judgeInBackground(promptEvent(h, "approved", "p-2"), { env: h.env }), "not typed");
  assert.equal(server.got.length, 1, "a message not typed by the person is never sent to the model");
  assert.deepEqual(recordsIn(h.records), []);
});

test("a model that cannot be reached files nothing and is told to the person once per session", async (t) => {
  const h = home(t, { classifier: { url: "http://127.0.0.1:9/v1", model: "m" } });
  write(h.transcript, [typed("approved", "p-1"), typed("ship it", "p-2")]);
  assert.equal(await judgeInBackground(promptEvent(h, "approved", "p-1"), { env: h.env }), "unreachable");
  assert.equal(await judgeInBackground(promptEvent(h, "ship it", "p-2"), { env: h.env }), "unreachable");
  const shown = await run(t, "stop", { session_id: "s-1" }, h.env);
  assert.equal(shown.systemMessage.split("\n").length, 1);
  assert.match(shown.systemMessage, /could not be reached/);
  assert.deepEqual(recordsIn(h.records), []);
});

test("a prompt whose entry never appears is given up at the time limit", async (t) => {
  const server = await standIn(() => 0.9);
  t.after(server.close);
  const h = home(t, { classifier: { url: server.url, model: "m" }, classifierTimeoutMs: 50 });
  assert.equal(await judgeInBackground(promptEvent(h, "approved", "p-9"), { env: h.env }), "not found");
  assert.equal(server.got.length, 0);
  const shown = await run(t, "stop", { session_id: "s-1" }, h.env);
  assert.match(shown.systemMessage, /could not be reached, so no message is judged now: no answer within 50 ms/);
});

test("a decision model given as a Pi model is reported once and judges nothing in Claude Code", async (t) => {
  /** @type {any[]} */
  const started = [];
  const h = home(t, { classifier: { model: "example/decider" } });
  /** @type {any} */
  const out = await onPrompt(promptEvent(h, "approved", "p-1"), { env: h.env, spawnJudge: (e) => started.push(e) });
  assert.match(String(out?.systemMessage), /can be used only inside Pi/);
  assert.equal(
    await onPrompt(promptEvent(h, "approved", "p-2"), { env: h.env, spawnJudge: (e) => started.push(e) }),
    null,
  );
  assert.deepEqual(started, []);
});

test("commands are never judged, and only a configured endpoint starts the judge", async (t) => {
  /** @type {any[]} */
  const started = [];
  const h = home(t, { classifier: { url: "http://127.0.0.1:9/v1", model: "m" } });
  await onPrompt(promptEvent(h, "/review this", "p-1"), { env: h.env, spawnJudge: (e) => started.push(e) });
  await onPrompt(promptEvent(h, "approved", "p-2"), { env: h.env, spawnJudge: (e) => started.push(e) });
  assert.deepEqual(
    started.map((e) => e.prompt_id),
    ["p-2"],
  );
});

test("/decisions remove N moves a judged record aside and says where; a record the person filed has no number", async (t) => {
  const server = await standIn(() => 0.7);
  t.after(server.close);
  const h = home(t, { classifier: { url: server.url, model: "m" } });
  await run(t, "user-prompt-submit", promptEvent(h, "/decide keep the cache", "p-0"), h.env);
  write(h.transcript, [typed("drop the cache", "p-1")]);
  assert.equal(await judgeInBackground(promptEvent(h, "drop the cache", "p-1"), { env: h.env }), "filed");
  const list = await run(t, "user-prompt-submit", promptEvent(h, "/decisions", "p-2"), h.env);
  const lines = list.reason.split("\n");
  assert.match(lines[0], /^dec-[0-9a-f]{12} {2}-> /);
  assert.match(lines[1], /^judged 1 \(0\.70\): dec-/);
  const moved = await run(t, "user-prompt-submit", promptEvent(h, "/decisions remove 1", "p-3"), h.env);
  assert.match(moved.reason, /^Moved dec-[0-9a-f]{12} to .*records\/removed\/.*\.md\. It is no longer listed\.$/);
  assert.equal(recordsIn(h.records).length, 1);
  assert.equal(recordsIn(join(h.records, "removed")).length, 1);
  const missing = await run(t, "user-prompt-submit", promptEvent(h, "/decisions remove 1", "p-4"), h.env);
  assert.match(missing.reason, /no record 1 filed by the decision model/);
});

test("a prompt far larger than a pipe holds reaches the judge whole and is filed whole", {
  timeout: 60_000,
}, async (t) => {
  const server = await standIn(() => 0.9);
  t.after(server.close);
  const h = home(t, { classifier: { url: server.url, model: "m" } });
  const big = `approved: ${"x".repeat(2_000_000)} END`;
  const event = promptEvent(h, big, "p-big");
  assert.equal(await run(t, "user-prompt-submit", event, h.env), null);
  write(h.transcript, [typed(big, "p-big")]);
  await new Promise((resolve, reject) => {
    const end = Date.now() + 30_000;
    const poll = () => {
      const [record] = recordsIn(h.records);
      if (record?.includes(" END")) resolve(undefined);
      else if (Date.now() > end) reject(new Error("the record never came"));
      else setTimeout(poll, 20);
    };
    poll();
  });
  // The notice is the judge's last write: once it is shown, the judge leaves nothing more in this test's folder.
  /** @type {any} */
  let shown = null;
  while (!shown) shown = await run(t, "stop", { session_id: "s-1", hook_event_name: "Stop" }, h.env);
  assert.match(shown.systemMessage, /filed your message as a decision/);
  const [record] = recordsIn(h.records);
  assert.ok(record.includes(`> ${big}\n`), "the whole prompt is in the record");
  assert.equal(server.got[0].body.state.message.length, 4000, "the model reads its first 4,000 characters");
});

test("messages left by several processes while a hook takes them arrive whole, each exactly once", {
  timeout: 60_000,
}, async (t) => {
  const folder = join(tempDir("pi-decisions-queue-", t), "state");
  const writers = 3;
  const each = 6;
  const size = 2_000_000;
  const script = `
    import { leave } from ${JSON.stringify(new URL("../../lib/claude-hook.mjs", import.meta.url).href)};
    const [folder, w, each, size] = process.argv.slice(1);
    for (let i = 0; i < Number(each); i++) leave(folder, "notices", \`\${w}-\${i}:\` + "y".repeat(Number(size)));
  `;
  const children = Array.from({ length: writers }, (_, w) => {
    const child = spawn(
      process.execPath,
      ["--input-type=module", "-e", script, folder, String(w), String(each), String(size)],
      {
        stdio: "ignore",
      },
    );
    untilExit(t, child);
    return child;
  });
  /** @type {string[]} */
  const got = [];
  const end = Date.now() + 30_000;
  while (got.length < writers * each) {
    got.push(...take(folder, "notices"));
    if (Date.now() > end) assert.fail(`got ${got.length} of ${writers * each}`);
    await new Promise((r) => setImmediate(r));
  }
  await Promise.all(children.map((c) => new Promise((r) => (c.exitCode !== null ? r(undefined) : c.once("exit", r)))));
  got.push(...take(folder, "notices"));
  assert.equal(got.length, writers * each, "each exactly once");
  const whole = "y".repeat(size);
  for (const message of got)
    assert.ok(/^\d+-\d+:/.test(message) && message.slice(message.indexOf(":") + 1) === whole, "whole");
  assert.equal(new Set(got.map((m) => m.split(":")[0])).size, writers * each);
});

test("a decision model setting that is not valid turns only the judge off: /decide and /answer still file", async (t) => {
  const h = home(t, { classifier: { url: "http://127.0.0.1:9/v1", model: "m" }, decisionCutoff: 2 });
  const out = await run(t, "user-prompt-submit", promptEvent(h, "/decide keep the cache", "p-1"), h.env);
  assert.match(out.reason, /^Filed as dec-/);
  assert.equal(recordsIn(h.records).length, 1);
  const next = await run(t, "user-prompt-submit", promptEvent(h, "approved", "p-2"), h.env);
  assert.match(next.systemMessage, /no message is judged: .*decisionCutoff must be a number from 0 to 1/);
});

test("a record git could stage is told to the person once per session, and never to the agent", async (t) => {
  const h = home(t);
  execFileSync("git", ["init", "-q"], { cwd: h.dir });
  mkdirSync(h.records);
  writeFileSync(join(h.records, ".gitignore"), "!keep-me\n");
  const first = await run(t, "user-prompt-submit", promptEvent(h, "/decide keep the cache", "p-1"), h.env);
  assert.match(first.reason, /^Filed as dec-/);
  await run(t, "user-prompt-submit", promptEvent(h, "/decide drop the logs", "p-2"), h.env);
  const shown = await run(t, "stop", { session_id: "s-1", hook_event_name: "Stop" }, h.env);
  assert.equal(
    shown.systemMessage,
    `pi-decisions: git does not ignore the decision records in ${h.records}, so git can stage them, for example with git add -A. An ignore file there lets them through, and pi-decisions changes no ignore file of yours. To keep them out, make ${join(h.records, ".gitignore")} hold *.`,
  );
  assert.equal(readFileSync(join(h.records, ".gitignore"), "utf8"), "!keep-me\n");
  const next = await run(t, "user-prompt-submit", promptEvent(h, "carry on", "p-3"), h.env);
  assert.equal(next.systemMessage, undefined, "told once");
  assert.doesNotMatch(next.hookSpecificOutput.additionalContext, /git/, "the agent hears nothing of it");
});

/**
 * Makes this session's list of filed records unwritable: a folder where the file goes.
 * @param {{ env: Record<string, string | undefined> }} h
 */
function listUnwritable(h) {
  mkdirSync(join(stateFolder("s-1", h.env), "filed.jsonl"), { recursive: true });
}

test("/decide whose record saved but whose session list could not be updated reports it filed, with no retry", async (t) => {
  const h = home(t);
  listUnwritable(h);
  const out = await run(t, "user-prompt-submit", promptEvent(h, "/decide keep the cache", "p-1"), h.env);
  assert.match(
    out.reason,
    /^Filed as dec-[0-9a-f]{12}: .*records\/.*\.md\. This session's list could not be updated \(.+\), so \/decisions does not show it\. The agent is told with your next message\. The record is saved: filing it again would make a second one\.$/,
  );
  assert.doesNotMatch(out.reason, /Not filed/);
  assert.equal(recordsIn(h.records).length, 1);
});

test("a judged record that saved but whose session list could not be updated is told as filed, once", async (t) => {
  const server = await standIn(() => 0.9);
  t.after(server.close);
  const h = home(t, { classifier: { url: server.url, model: "m" } });
  listUnwritable(h);
  write(h.transcript, [typed("drop the cache", "p-1")]);
  assert.equal(await judgeInBackground(promptEvent(h, "drop the cache", "p-1"), { env: h.env }), "filed");
  const notices = take(stateFolder("s-1", h.env), "notices");
  assert.equal(notices.length, 1);
  assert.match(
    notices[0],
    /^pi-decisions: the decision model filed your message as a decision \(0\.90\): .*\.md\. This session's list could not be updated \(.+\), so \/decisions does not show it\.$/,
  );
  assert.doesNotMatch(notices[0], /not filed/);
  assert.equal(recordsIn(h.records).length, 1);
});

test("/decisions remove N follows the backend that saved the record, not the one set now", async (t) => {
  const server = await standIn(() => 0.7);
  t.after(server.close);
  const h = home(t, { classifier: { url: server.url, model: "m" } });
  const config = String(h.env.PI_DECISIONS_CONFIG);
  const script = join(h.dir, "save.cjs");
  writeFileSync(script, SCRIPT_OK);
  const kept = join(h.dir, "kept");
  h.env.TARGET = kept;
  const settings = (/** @type {any} */ backend) =>
    writeFileSync(config, JSON.stringify({ backend, classifier: { url: server.url, model: "m" } }));
  // Saved to a folder, then the setting moves to a script: the record is still moved aside.
  write(h.transcript, [typed("drop the cache", "p-1")]);
  assert.equal(await judgeInBackground(promptEvent(h, "drop the cache", "p-1"), { env: h.env }), "filed");
  settings({ kind: "script", command: [process.execPath, script] });
  const moved = await run(t, "user-prompt-submit", promptEvent(h, "/decisions remove 1", "p-2"), h.env);
  assert.match(moved.reason, /^Moved dec-[0-9a-f]{12} to .*records\/removed\/.*\.md\. It is no longer listed\.$/);
  // Saved by the script, then the setting moves back to a folder: pi-decisions still leaves it to the script.
  write(h.transcript, [typed("ship it", "p-3")]);
  process.env.TARGET = kept;
  t.after(() => delete process.env.TARGET);
  assert.equal(await judgeInBackground(promptEvent(h, "ship it", "p-3"), { env: h.env }), "filed");
  settings({ kind: "folder", path: h.records });
  const left = await run(t, "user-prompt-submit", promptEvent(h, "/decisions remove 1", "p-4"), h.env);
  assert.match(left.reason, /was saved by your backend script at .*kept.*, so pi-decisions cannot move it/);
});

test("/decisions remove N whose move worked but whose session list could not be updated reports it moved", async (t) => {
  const server = await standIn(() => 0.7);
  t.after(server.close);
  const h = home(t, { classifier: { url: server.url, model: "m" } });
  write(h.transcript, [typed("drop the cache", "p-1")]);
  assert.equal(await judgeInBackground(promptEvent(h, "drop the cache", "p-1"), { env: h.env }), "filed");
  mkdirSync(join(stateFolder("s-1", h.env), "removed.jsonl"));
  const moved = await run(t, "user-prompt-submit", promptEvent(h, "/decisions remove 1", "p-2"), h.env);
  assert.match(
    moved.reason,
    /^Moved dec-[0-9a-f]{12} to .*records\/removed\/.*\.md\. This session's list could not be updated \(.+\), so \/decisions still lists it at its old place\.$/,
  );
  assert.equal(recordsIn(h.records).length, 0);
  assert.equal(recordsIn(join(h.records, "removed")).length, 1);
});

test("/decide whose list was updated but whose note for the agent could not be queued blames only the note", async (t) => {
  const h = home(t);
  const folder = stateFolder("s-1", h.env);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "agent"), "not a folder");
  const out = await run(t, "user-prompt-submit", promptEvent(h, "/decide keep the cache", "p-1"), h.env);
  assert.match(
    out.reason,
    /^Filed as dec-[0-9a-f]{12}: .*\.md\. The agent could not be told \(.+\)\. The record is saved: filing it again would make a second one\.$/,
  );
  assert.doesNotMatch(out.reason, /list could not be updated/);
  const list = await run(t, "user-prompt-submit", promptEvent(h, "/decisions", "p-2"), h.env);
  assert.match(list.reason, /^dec-[0-9a-f]{12} {2}-> /, "the list shows it");
});

// A record whose save fails is kept in the session's state folder and filed again by /decisions retry, under its own id
// with its own bytes. The records "folder" below is a file at first, so every save to it fails until it is removed.

/**
 * Makes every save to the records folder fail, until `heal` is called.
 * @param {{ records: string }} h
 */
function breakRecords(h) {
  writeFileSync(h.records, "not a folder");
  return () => rmSync(h.records, { force: true });
}

/**
 * The records this session keeps after a failed save, read from their files.
 * @param {{ env: Record<string, string | undefined> }} h
 */
function keptFiles(h) {
  const dir = join(stateFolder("s-1", h.env), "unfiled");
  return existsSync(dir) ? readdirSync(dir) : [];
}

/** @param {{ env: Record<string, string | undefined> }} h @param {string} name */
const keptFile = (h, name) => JSON.parse(readFileSync(join(stateFolder("s-1", h.env), "unfiled", name), "utf8"));

/** A record's file in a folder, by its id. @param {string} folder @param {string} id */
const recordOf = (folder, id) => {
  const name = readdirSync(folder).find((n) => n.endsWith(`-${id}.md`));
  return name ? readFileSync(join(folder, name), "utf8") : null;
};

/** The ids in this session's list of filed records, in order. @param {{ env: Record<string, string | undefined> }} h */
const filedIds = (h) =>
  readFileSync(join(stateFolder("s-1", h.env), "filed.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

test("a failed /decide is kept, listed as not filed, and filed once by /decisions retry under the same id and bytes", async (t) => {
  const h = home(t);
  const heal = breakRecords(h);
  const out = await run(t, "user-prompt-submit", promptEvent(h, "/decide keep the cache", "p-1"), h.env);
  assert.equal(out.decision, "block");
  assert.match(out.reason, /^Not filed: .+\. Nothing reached the agent\. Run \/decisions retry to file again\.$/);
  const [name] = keptFiles(h);
  assert.match(name, /^dec-[0-9a-f]{12}\.json$/);
  const kept = keptFile(h, name);
  const id = kept.sent.id;
  assert.equal(name, `${id}.json`);
  assert.equal(kept.command, "/decide");
  const list = await run(t, "user-prompt-submit", promptEvent(h, "/decisions", "p-2"), h.env);
  assert.match(list.reason, /^dec-[0-9a-f]{12} {2}-> {2}not filed: .+$/);
  assert.ok(list.reason.startsWith(`${id}  ->  `));
  const next = await run(t, "user-prompt-submit", promptEvent(h, "carry on", "p-3"), h.env);
  assert.equal(next, null, "the agent hears nothing of a record not filed");
  heal();
  const retried = await run(t, "user-prompt-submit", promptEvent(h, "/decisions retry", "p-4"), h.env);
  assert.equal(retried.decision, "block");
  assert.match(
    retried.reason,
    /^dec-[0-9a-f]{12} filed: .*records\/.*\.md\. The agent is told with your next message\.$/,
  );
  assert.ok(retried.reason.startsWith(`${id} filed: `) && retried.reason.includes(`-${id}.md. `));
  assert.equal(recordOf(h.records, id), kept.sent.markdown, "the same bytes");
  assert.deepEqual(keptFiles(h), [], "the kept copy is dropped");
  assert.deepEqual(
    filedIds(h).map((r) => r.id),
    [id],
  );
  const told = await run(t, "user-prompt-submit", promptEvent(h, "go on", "p-5"), h.env);
  assert.match(
    told.hookSpecificOutput.additionalContext,
    /^The person filed a decision with \/decide, in their words: /,
  );
  assert.ok(told.hookSpecificOutput.additionalContext.includes(id));
  const again = await run(t, "user-prompt-submit", promptEvent(h, "/decisions retry", "p-6"), h.env);
  assert.equal(again.reason, "No decision in this session is waiting to be filed again.");
  assert.equal(recordsIn(h.records).length, 1, "filed once");
  assert.equal(await run(t, "user-prompt-submit", promptEvent(h, "and on", "p-7"), h.env), null, "told once");
});

test("a failed /answer is kept with its question, and a retry that succeeds tells the agent the answer once", async (t) => {
  const h = home(t);
  write(h.transcript, [assistant("Ship today, or wait for review?")]);
  const heal = breakRecords(h);
  const out = await run(t, "user-prompt-submit", promptEvent(h, "/answer wait for review", "p-1"), h.env);
  assert.match(out.reason, /^Not filed: .+\. Nothing reached the agent\. Run \/decisions retry to file again\.$/);
  const [name] = keptFiles(h);
  const kept = keptFile(h, name);
  // A later assistant message changes nothing: the record was built when the person answered.
  write(h.transcript, [assistant("Anything else?", "a-2")]);
  heal();
  const retried = await run(t, "user-prompt-submit", promptEvent(h, "/decisions retry", "p-2"), h.env);
  assert.match(retried.reason, /filed: .*\.md\. The agent is told with your next message\.$/);
  const record = recordOf(h.records, kept.sent.id);
  assert.equal(record, kept.sent.markdown);
  assert.match(String(record), /> Ship today, or wait for review\?/);
  const told = await run(t, "user-prompt-submit", promptEvent(h, "ok", "p-3"), h.env);
  const notes = told.hookSpecificOutput.additionalContext;
  assert.equal(notes.match(/answered your last message with \/answer/g)?.length, 1, "one note for the agent");
  assert.equal(await run(t, "user-prompt-submit", promptEvent(h, "fine", "p-4"), h.env), null, "told once");
});

test("a retry that fails again keeps the record with the new error and leaves no claim behind", async (t) => {
  const h = home(t);
  breakRecords(h);
  await run(t, "user-prompt-submit", promptEvent(h, "/decide keep the cache", "p-1"), h.env);
  const [name] = keptFiles(h);
  const before = keptFile(h, name);
  const retried = await run(t, "user-prompt-submit", promptEvent(h, "/decisions retry", "p-2"), h.env);
  assert.match(retried.reason, /^dec-[0-9a-f]{12} still not filed: .+$/);
  assert.ok(retried.reason.startsWith(`${before.sent.id} still not filed: `));
  assert.deepEqual(keptFiles(h), [name], "still kept, under its own name");
  assert.deepEqual(keptFile(h, name).sent, before.sent, "the same record");
  const list = await run(t, "user-prompt-submit", promptEvent(h, "/decisions", "p-3"), h.env);
  assert.match(list.reason, /not filed: /);
});

test("a judged yes whose save fails is retried in the background, kept, numbered, and filed by /decisions retry", async (t) => {
  const server = await standIn(() => 0.9);
  t.after(server.close);
  const h = home(t, { classifier: { url: server.url, model: "m" } });
  h.env.PI_DECISIONS_RETRY_DELAYS_MS = "0,0";
  const heal = breakRecords(h);
  write(h.transcript, [typed("drop the cache", "p-1")]);
  assert.equal(await judgeInBackground(promptEvent(h, "drop the cache", "p-1"), { env: h.env }), "failed");
  assert.equal(server.got.length, 1, "judged once; only the save is retried");
  const notices = take(stateFolder("s-1", h.env), "notices");
  assert.equal(notices.length, 1);
  assert.match(
    notices[0],
    /^pi-decisions: the decision model judged your message a decision, but it was not filed after retrying: .+\. Run \/decisions retry to file again\.$/,
  );
  const [name] = keptFiles(h);
  const kept = keptFile(h, name);
  assert.equal(kept.command, null);
  const list = await run(t, "user-prompt-submit", promptEvent(h, "/decisions", "p-2"), h.env);
  assert.match(list.reason, /^judged 1 \(0\.90\): dec-[0-9a-f]{12} {2}-> {2}not filed: /);
  assert.ok(list.reason.includes(`${kept.sent.id}  ->  not filed: `));
  const removed = await run(t, "user-prompt-submit", promptEvent(h, "/decisions remove 1", "p-3"), h.env);
  assert.equal(
    removed.reason,
    `${kept.sent.id} is not saved where pi-decisions can see it (failed), so it was not moved.`,
  );
  heal();
  const retried = await run(t, "user-prompt-submit", promptEvent(h, "/decisions retry", "p-4"), h.env);
  assert.match(retried.reason, /^dec-[0-9a-f]{12} filed: .*\.md\.$/, "no note for the agent");
  assert.ok(retried.reason.startsWith(`${kept.sent.id} filed: `));
  assert.equal(recordOf(h.records, kept.sent.id), kept.sent.markdown);
  assert.equal(readFront(String(recordOf(h.records, kept.sent.id))).filed_by, "decision model");
  assert.deepEqual(filedIds(h), [
    {
      id: kept.sent.id,
      location: filedIds(h)[0].location,
      sha256: kept.sent.sha256,
      backend: "folder",
      judged: true,
      probability: 0.9,
    },
  ]);
  const after = await run(t, "user-prompt-submit", promptEvent(h, "/decisions", "p-5"), h.env);
  assert.match(after.reason, /^judged 1 \(0\.90\): dec-[0-9a-f]{12} {2}-> {2}.*records\//);
  assert.ok(after.reason.includes(`${kept.sent.id}  ->  `));
  const next = await run(t, "user-prompt-submit", promptEvent(h, "carry on", "p-6"), h.env);
  assert.equal(next, null, "the agent is told nothing of what the decision model files");
});

/**
 * A backend script that fails while its count file holds a number other than 0 (counting down when positive), and
 * otherwise saves the record and appends its id to a log, one line per save.
 */
const SCRIPT_COUNTED = `#!/usr/bin/env node
const fs = require("node:fs"); const path = require("node:path"); const crypto = require("node:crypto");
const [dir, log, fails] = process.argv.slice(2);
let input = ""; process.stdin.on("data", (c) => (input += c)); process.stdin.on("end", () => {
  const p = JSON.parse(input);
  const n = fs.existsSync(fails) ? Number(fs.readFileSync(fails, "utf8")) : 0;
  if (n !== 0) { if (n > 0) fs.writeFileSync(fails, String(n - 1)); console.error("the store is down"); process.exit(1); }
  fs.mkdirSync(dir, { recursive: true }); const file = path.join(dir, p.fileName); fs.writeFileSync(file, p.markdown);
  fs.appendFileSync(log, p.id + "\\n"); const back = fs.readFileSync(file);
  console.log(JSON.stringify({ schema: "pi-decisions.receipt.v1", id: p.id, location: file, bytes: back.length,
    sha256: crypto.createHash("sha256").update(back).digest("hex") }));
});
`;

/**
 * A home whose backend is `SCRIPT_COUNTED`.
 * @param {import("node:test").TestContext} t
 * @param {any} [settings]
 */
function countedHome(t, settings = {}) {
  const h = home(t);
  const script = join(h.dir, "save.cjs");
  writeFileSync(script, SCRIPT_COUNTED);
  const log = join(h.dir, "saves.log");
  const fails = join(h.dir, "fails");
  writeFileSync(
    String(h.env.PI_DECISIONS_CONFIG),
    JSON.stringify({
      backend: { kind: "script", command: [process.execPath, script, h.records, log, fails] },
      ...settings,
    }),
  );
  const saves = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
  return { ...h, fails, saves };
}

test("the judge's own retry files a judged yes whose first save failed, and keeps nothing", async (t) => {
  const server = await standIn(() => 0.8);
  t.after(server.close);
  const h = countedHome(t, { classifier: { url: server.url, model: "m" } });
  h.env.PI_DECISIONS_RETRY_DELAYS_MS = "0,0";
  writeFileSync(h.fails, "1");
  write(h.transcript, [typed("drop the cache", "p-1")]);
  assert.equal(await judgeInBackground(promptEvent(h, "drop the cache", "p-1"), { env: h.env }), "filed");
  assert.equal(h.saves().length, 1);
  const notices = take(stateFolder("s-1", h.env), "notices");
  assert.equal(notices.length, 1);
  assert.match(
    notices[0],
    /^pi-decisions: the decision model filed your message as a decision \(0\.80\): .*\.md\. \/decisions remove N moves it aside\.$/,
  );
  assert.deepEqual(keptFiles(h), []);
  assert.equal(filedIds(h).length, 1);
});

test("a state folder that cannot keep a failed record says plainly it was not filed and not kept", async (t) => {
  const h = home(t);
  breakRecords(h);
  const folder = stateFolder("s-1", h.env);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "unfiled"), "not a folder");
  const out = await run(t, "user-prompt-submit", promptEvent(h, "/decide keep the cache", "p-1"), h.env);
  assert.match(
    out.reason,
    /^Not filed: .+\. Nothing reached the agent\. It was not kept to file again either \(.+\), so \/decisions retry cannot file it\.$/,
  );
  assert.doesNotMatch(out.reason, /Run \/decisions retry/);
});

test("a judged yes that cannot be filed or kept says so in its notice", async (t) => {
  const server = await standIn(() => 0.9);
  t.after(server.close);
  const h = home(t, { classifier: { url: server.url, model: "m" } });
  h.env.PI_DECISIONS_RETRY_DELAYS_MS = "0";
  breakRecords(h);
  const folder = stateFolder("s-1", h.env);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "unfiled"), "not a folder");
  write(h.transcript, [typed("drop the cache", "p-1")]);
  assert.equal(await judgeInBackground(promptEvent(h, "drop the cache", "p-1"), { env: h.env }), "failed");
  const [notice] = take(folder, "notices");
  assert.match(
    notice,
    /^pi-decisions: the decision model judged your message a decision, but it was not filed after retrying: .+\. It was not kept to file again either \(.+\), so \/decisions retry cannot file it\.$/,
  );
});

test("a retried record whose session list cannot be updated is reported filed, the list alone blamed", async (t) => {
  const h = home(t);
  const heal = breakRecords(h);
  await run(t, "user-prompt-submit", promptEvent(h, "/decide keep the cache", "p-1"), h.env);
  heal();
  listUnwritable(h);
  const retried = await run(t, "user-prompt-submit", promptEvent(h, "/decisions retry", "p-2"), h.env);
  assert.match(
    retried.reason,
    /^dec-[0-9a-f]{12} filed: .*\.md\. This session's list could not be updated \(.+\), so \/decisions does not show it\. The agent is told with your next message\. The record is saved: filing it again would make a second one\.$/,
  );
  assert.deepEqual(keptFiles(h), [], "the kept copy is dropped all the same");
});

test("a record claimed by a retry whose process is gone is filed by the next retry", async (t) => {
  const h = home(t);
  const heal = breakRecords(h);
  await run(t, "user-prompt-submit", promptEvent(h, "/decide keep the cache", "p-1"), h.env);
  const [name] = keptFiles(h);
  // The pid of a process that has exited.
  const gone = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  untilExit(t, gone);
  await new Promise((r) => gone.on("exit", r));
  const dir = join(stateFolder("s-1", h.env), "unfiled");
  renameSync(join(dir, name), join(dir, `${name}.${gone.pid}.claim`));
  const list = await run(t, "user-prompt-submit", promptEvent(h, "/decisions", "p-2"), h.env);
  assert.match(list.reason, /not filed: /, "a claim nobody holds is shown as waiting");
  heal();
  const retried = await run(t, "user-prompt-submit", promptEvent(h, "/decisions retry", "p-3"), h.env);
  assert.match(retried.reason, /^dec-[0-9a-f]{12} filed: /);
  assert.deepEqual(keptFiles(h), []);
});

test("two hook processes retrying at the same time file each kept record exactly once", {
  timeout: 60_000,
}, async (t) => {
  const h = countedHome(t);
  writeFileSync(h.fails, "-1");
  const count = 12;
  for (let i = 0; i < count; i++) {
    const out = /** @type {any} */ (await onPrompt(promptEvent(h, `/decide choice ${i}`, `p-${i}`), { env: h.env }));
    assert.match(String(out?.reason), /^Not filed: /);
  }
  assert.equal(keptFiles(h).length, count);
  rmSync(h.fails);
  const [a, b] = await Promise.all([
    run(t, "user-prompt-submit", promptEvent(h, "/decisions retry", "p-a"), h.env),
    run(t, "user-prompt-submit", promptEvent(h, "/decisions retry", "p-b"), h.env),
  ]);
  const saves = h.saves();
  assert.equal(saves.length, count, "each record saved once");
  assert.equal(new Set(saves).size, count);
  const filedLines = [a.reason, b.reason]
    .flatMap((r) => r.split("\n"))
    .filter((l) => / filed: /.test(l) && !/still not/.test(l));
  assert.equal(filedLines.length, count, "each reported filed once, by one of the two");
  assert.equal(filedIds(h).length, count);
  assert.deepEqual(keptFiles(h), []);
  const told = take(stateFolder("s-1", h.env), "agent");
  assert.equal(told.length, count, "one note for the agent per record");
});

test("a record deleted or replaced after its save is listed as missing and never moved, by Pi's check", async (t) => {
  const server = await standIn(() => 0.7);
  t.after(server.close);
  const h = home(t, { classifier: { url: server.url, model: "m" } });
  write(h.transcript, [typed("drop the cache", "p-1"), typed("ship it", "p-2")]);
  assert.equal(await judgeInBackground(promptEvent(h, "drop the cache", "p-1"), { env: h.env }), "filed");
  assert.equal(await judgeInBackground(promptEvent(h, "ship it", "p-2"), { env: h.env }), "filed");
  await run(t, "user-prompt-submit", promptEvent(h, "/decide keep the logs", "p-3"), h.env);
  const [deleted, replaced, typedOne] = filedIds(h);
  rmSync(deleted.location);
  writeFileSync(replaced.location, "someone else's file\n");
  rmSync(typedOne.location);
  const list = await run(t, "user-prompt-submit", promptEvent(h, "/decisions", "p-4"), h.env);
  const lines = list.reason.split("\n");
  assert.equal(
    lines[0],
    `judged 1 (0.70): ${deleted.id}  ->  not filed: the record at ${deleted.location} is missing or changed`,
  );
  assert.equal(
    lines[1],
    `judged 2 (0.70): ${replaced.id}  ->  not filed: the record at ${replaced.location} is missing or changed`,
  );
  assert.equal(lines[2], `${typedOne.id}  ->  not filed: the record at ${typedOne.location} is missing or changed`);
  const one = await run(t, "user-prompt-submit", promptEvent(h, "/decisions remove 1", "p-5"), h.env);
  assert.equal(one.reason, `${deleted.id} is not saved where pi-decisions can see it (missing), so it was not moved.`);
  const two = await run(t, "user-prompt-submit", promptEvent(h, "/decisions remove 2", "p-6"), h.env);
  assert.equal(two.reason, `${replaced.id} is not saved where pi-decisions can see it (missing), so it was not moved.`);
  assert.equal(readFileSync(replaced.location, "utf8"), "someone else's file\n", "the replacement stays where it is");
  assert.equal(existsSync(join(h.records, "removed")), false);
});

test("queued messages stay where they were when a later one cannot be read, and come with the next response", async (t) => {
  const h = home(t);
  const folder = stateFolder("s-1", h.env);
  leave(folder, "notices", "a notice for the person");
  leave(folder, "agent", "a note for the agent");
  // A message that cannot be read, taken after the other two.
  mkdirSync(join(folder, "agent", "999999999999999-1-ffffff.txt"));
  assert.equal(await run(t, "user-prompt-submit", promptEvent(h, "carry on", "p-1"), h.env), null);
  const names = (/** @type {string} */ q) => readdirSync(join(folder, q)).sort();
  assert.equal(names("notices").length, 1);
  assert.match(names("notices")[0], /\.txt$/, "the notice is back under its name");
  assert.deepEqual(
    names("agent").map((n) => n.endsWith(".txt")),
    [true, true],
    "the note and the unreadable entry are back under their names",
  );
  rmSync(join(folder, "agent", "999999999999999-1-ffffff.txt"), { recursive: true });
  const next = await run(t, "user-prompt-submit", promptEvent(h, "go on", "p-2"), h.env);
  assert.equal(next.systemMessage, "a notice for the person");
  assert.equal(next.hookSpecificOutput.additionalContext, "a note for the agent");
  assert.equal(await run(t, "user-prompt-submit", promptEvent(h, "and on", "p-3"), h.env), null, "shown once");
});

test("a queued message claimed by a process that is gone is shown; one a running process holds is left to it", async (t) => {
  const h = home(t);
  const folder = stateFolder("s-1", h.env);
  const dir = join(folder, "notices");
  mkdirSync(dir, { recursive: true });
  const gone = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  untilExit(t, gone);
  await new Promise((r) => gone.on("exit", r));
  writeFileSync(join(dir, `000000000000001-1-aaaaaa.txt.${gone.pid}.claim`), "left by a hook that ended");
  writeFileSync(join(dir, `000000000000002-1-bbbbbb.txt.${process.pid}.claim`), "held by a running process");
  const shown = await run(t, "stop", { session_id: "s-1", hook_event_name: "Stop" }, h.env);
  assert.equal(shown.systemMessage, "left by a hook that ended");
  assert.deepEqual(readdirSync(dir), [`000000000000002-1-bbbbbb.txt.${process.pid}.claim`]);
});

test("a response that cannot be written leaves every message it carried; one written removes them", async (t) => {
  const h = home(t);
  const folder = stateFolder("s-1", h.env);
  leave(folder, "notices", "a notice for the person");
  leave(folder, "agent", "a note for the agent");
  const names = () => [...readdirSync(join(folder, "notices")), ...readdirSync(join(folder, "agent"))];
  const before = names().sort();
  const failing = await answerPrompt(promptEvent(h, "carry on", "p-1"), { env: h.env });
  assert.equal(failing.out.systemMessage, "a notice for the person");
  await deliver(failing, () => Promise.reject(new Error("the pipe closed")));
  assert.deepEqual(names().sort(), before, "both back under their names");
  /** @type {string[]} */
  const written = [];
  const working = await answerPrompt(promptEvent(h, "go on", "p-2"), { env: h.env });
  await deliver(working, async (text) => {
    written.push(text);
  });
  assert.equal(JSON.parse(written[0]).hookSpecificOutput.additionalContext, "a note for the agent");
  assert.deepEqual(names(), [], "removed once written");
});

/** The session's list file. @param {{ env: Record<string, string | undefined> }} h @param {string} name */
const listFile = (h, name) => join(stateFolder("s-1", h.env), name);

test("a torn last line of the session's list is skipped, the next record starts its own line, and both records are listed", async (t) => {
  const h = home(t);
  await run(t, "user-prompt-submit", promptEvent(h, "/decide keep the cache", "p-1"), h.env);
  // A write cut off part way: the line has no end.
  writeFileSync(listFile(h, "filed.jsonl"), '{"id":"dec-', { flag: "a" });
  await run(t, "user-prompt-submit", promptEvent(h, "/decide drop the logs", "p-2"), h.env);
  const list = await run(t, "user-prompt-submit", promptEvent(h, "/decisions", "p-3"), h.env);
  /** @type {string[]} */
  const lines = list.reason.split("\n");
  assert.equal(lines.filter((l) => /^dec-[0-9a-f]{12} {2}-> {2}.*records\//.test(l)).length, 2, list.reason);
  assert.equal(
    lines.at(-1),
    `1 line of this session's list in ${listFile(h, "filed.jsonl")} could not be read, so /decisions leaves it out.`,
  );
});

test("a broken line in the middle of the session's lists loses no other line, and is told once", async (t) => {
  const server = await standIn(() => 0.9);
  t.after(server.close);
  const h = home(t, { classifier: { url: server.url, model: "m" } });
  await run(t, "user-prompt-submit", promptEvent(h, "/decide keep the cache", "p-1"), h.env);
  write(h.transcript, [typed("drop the logs", "p-2")]);
  assert.equal(await judgeInBackground(promptEvent(h, "drop the logs", "p-2"), { env: h.env }), "filed");
  const moved = await run(t, "user-prompt-submit", promptEvent(h, "/decisions remove 1", "p-3"), h.env);
  assert.match(moved.reason, /^Moved /);
  await run(t, "user-prompt-submit", promptEvent(h, "/decide ship on friday", "p-4"), h.env);
  // A line that is not JSON, and one that is JSON but no entry, between good lines of each list.
  for (const name of ["filed.jsonl", "removed.jsonl"]) {
    const [first, ...rest] = readFileSync(listFile(h, name), "utf8").split("\n");
    writeFileSync(listFile(h, name), [first, "{not json", "7", ...rest].join("\n"));
  }
  const list = await run(t, "user-prompt-submit", promptEvent(h, "/decisions", "p-5"), h.env);
  /** @type {string[]} */
  const lines = list.reason.split("\n");
  assert.equal(
    lines.filter((l) => /^dec-/.test(l)).length,
    2,
    "both records the person filed; the removed one stays out",
  );
  assert.ok(!lines.some((l) => l.startsWith("judged")), list.reason);
  assert.deepEqual(lines.slice(-2), [
    `2 lines of this session's list in ${listFile(h, "filed.jsonl")} could not be read, so /decisions leaves them out.`,
    `2 lines of this session's list in ${listFile(h, "removed.jsonl")} could not be read, so /decisions leaves them out.`,
  ]);
  const again = await run(t, "user-prompt-submit", promptEvent(h, "/decisions", "p-6"), h.env);
  assert.ok(!again.reason.includes("could not be read"), "told once per session");
  assert.equal(again.reason.split("\n").length, 2);
});

test("a prompt without a prompt id is never judged: nothing older in the transcript is filed in its place", async (t) => {
  const server = await standIn(() => 0.9);
  t.after(server.close);
  const h = home(t, { classifier: { url: server.url, model: "m" } });
  // Older messages the person typed, written without a prompt id.
  /** @type {any} */
  const older = { ...typed("use the old cache", "x"), uuid: "u-old" };
  delete older.promptId;
  write(h.transcript, [older]);
  /** @type {any} */
  const event = promptEvent(h, "approved", "p-1");
  delete event.prompt_id;
  assert.equal(await judgeInBackground(event, { env: h.env }), "unidentified");
  assert.equal(server.got.length, 0, "no message reaches the model");
  assert.deepEqual(recordsIn(h.records), []);
  /** @type {any[]} */
  const started = [];
  const out = await onPrompt(event, { env: h.env, spawnJudge: (e) => started.push(e) });
  assert.equal(started.length, 0, "the judge is not started");
  assert.equal(
    out?.systemMessage,
    "pi-decisions: Claude Code gave a message no prompt id, so the decision model cannot find it in the transcript and does not judge it.",
  );
  assert.equal(await onPrompt(event, { env: h.env, spawnJudge: (e) => started.push(e) }), null, "told once");
  assert.equal(started.length, 0);
  // With its id, the message is found by that id alone and filed once.
  write(h.transcript, [typed("approved", "p-2")]);
  assert.equal(await judgeInBackground(promptEvent(h, "approved", "p-2"), { env: h.env }), "filed");
  const records = recordsIn(h.records);
  assert.equal(records.length, 1);
  assert.equal(/** @type {any} */ (readFront(records[0])).source_message, "u-p-2");
});

test("a judge's event file that is not JSON files nothing, says nothing, and is removed", async (t) => {
  const server = await standIn(() => 0.9);
  t.after(server.close);
  const h = home(t, { classifier: { url: server.url, model: "m" } });
  write(h.transcript, [typed("approved", "p-1")]);
  const dir = join(stateFolder("s-1", h.env), "judge");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "p-1.json");
  writeFileSync(path, '{"session_id":"s-1","prompt_id":"p-1","transcript_pa');
  const child = spawn(process.execPath, [HOOK, "judge", path], { env: h.env, stdio: "ignore" });
  untilExit(t, child);
  assert.equal(await new Promise((r) => child.on("close", r)), 0);
  assert.equal(existsSync(path), false, "the broken file does not stay in the state folder");
  assert.equal(server.got.length, 0);
  assert.deepEqual(recordsIn(h.records), []);
  assert.equal(await run(t, "stop", { session_id: "s-1" }, h.env), null);
});

test("a kept record that cannot be read is listed as not filed, and a retry leaves it in place", async (t) => {
  const h = home(t);
  const dir = join(stateFolder("s-1", h.env), "unfiled");
  mkdirSync(dir, { recursive: true });
  const id = "dec-abcdefabcdef";
  writeFileSync(join(dir, `${id}.json`), '{"sent":{"id":"dec-abc');
  const list = await run(t, "user-prompt-submit", promptEvent(h, "/decisions", "p-1"), h.env);
  assert.equal(list.reason, `${id}  ->  not filed: its kept copy cannot be read`);
  const retried = await run(t, "user-prompt-submit", promptEvent(h, "/decisions retry", "p-2"), h.env);
  assert.match(retried.reason, new RegExp(`^${id} still not filed: .+`));
  assert.deepEqual(readdirSync(dir), [`${id}.json`], "kept under its own name, for the person to see");
  assert.deepEqual(recordsIn(h.records), []);
});

test("started through a linked checkout folder, the hook files /decide and keeps the words from the agent", async (t) => {
  const h = home(t);
  const linked = join(h.dir, "linked checkout");
  symlinkSync(repo, linked, "dir");
  const hook = join(linked, "lib", "claude-hook.mjs");
  const out = await run(
    t,
    "user-prompt-submit",
    promptEvent(h, "/decide keep the cache", "p-1"),
    h.env,
    undefined,
    hook,
  );
  assert.equal(out?.decision, "block");
  assert.match(out.reason, /^Filed as dec-/);
  assert.equal(recordsIn(h.records).length, 1);
});

/**
 * Replaces one of Node's file functions for this test, in this process, with one built around the real one.
 * @param {import("node:test").TestContext} t
 * @param {"openSync" | "readdirSync" | "readFileSync" | "renameSync" | "writeFileSync"} name
 * @param {(real: any) => any} make
 */
function replaceFs(t, name, make) {
  const real = fs[name];
  const set = (/** @type {any} */ f) => {
    /** @type {any} */ (fs)[name] = f;
    syncBuiltinESMExports();
  };
  set(make(real));
  t.after(() => set(real));
}

const unfiledFolder = (/** @type {{ env: Record<string, string | undefined> }} */ h) =>
  join(stateFolder("s-1", h.env), "unfiled");

/** The pid of a process that has ended. @param {import("node:test").TestContext} t */
async function endedPid(t) {
  const gone = spawn(process.execPath, ["-e", ""], { stdio: "ignore", signal: t.signal });
  untilExit(t, gone);
  await new Promise((r) => gone.on("exit", r));
  return gone.pid;
}

test("a retry that ends at any step leaves the decision listed once and filed once by the next retry", async (t) => {
  // A module loaded before the hook ends the process right after its Nth change to a file in the unfiled folder.
  const stopper = join(tempDir("pi-decisions-stop-", t), "stop.mjs");
  writeFileSync(
    stopper,
    `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
let left = Number(process.env.STOP_AFTER);
for (const name of ["renameSync", "rmSync", "unlinkSync"]) {
  const real = fs[name];
  fs[name] = (...args) => {
    const result = real(...args);
    if (args.some((a) => String(a).includes("/unfiled/")) && --left === 0) process.exit(0);
    return result;
  };
}
syncBuiltinESMExports();
`,
  );
  let steps = 0;
  for (let stopAfter = 1; ; stopAfter++) {
    const h = home(t);
    const heal = breakRecords(h);
    await run(t, "user-prompt-submit", promptEvent(h, "/decide keep the cache", "p-1"), h.env);
    const stopping = {
      ...h.env,
      NODE_OPTIONS: `--import=${pathToFileURL(stopper).href}`,
      STOP_AFTER: String(stopAfter),
    };
    const reply = await run(t, "user-prompt-submit", promptEvent(h, "/decisions retry", "p-2"), stopping);
    assert.equal(keptFiles(h).length, 1, `one kept copy, stopped after ${stopAfter}`);
    const list = await run(t, "user-prompt-submit", promptEvent(h, "/decisions", "p-3"), h.env);
    assert.match(list.reason, /^dec-[0-9a-f]{12} {2}-> {2}not filed: [^\n]+$/, `one line, stopped after ${stopAfter}`);
    heal();
    const retried = await run(t, "user-prompt-submit", promptEvent(h, "/decisions retry", "p-4"), h.env);
    assert.match(retried.reason, /^dec-[0-9a-f]{12} filed: [^\n]+$/, `filed once, stopped after ${stopAfter}`);
    const again = await run(t, "user-prompt-submit", promptEvent(h, "/decisions retry", "p-5"), h.env);
    assert.equal(again.reason, "No decision in this session is waiting to be filed again.");
    if (reply) break; // the retry made fewer changes than this, so every step has been tried
    steps++;
  }
  assert.ok(steps >= 2, "the retry was stopped at the claim and at the step that ends it");
});

test("a decision with two kept copies is listed once and filed once, and both copies go", async (t) => {
  const h = countedHome(t);
  writeFileSync(h.fails, "1");
  await run(t, "user-prompt-submit", promptEvent(h, "/decide keep the cache", "p-1"), h.env);
  const [name] = keptFiles(h);
  const dir = unfiledFolder(h);
  copyFileSync(join(dir, name), join(dir, `${name}.${await endedPid(t)}.claim`));
  const list = await run(t, "user-prompt-submit", promptEvent(h, "/decisions", "p-2"), h.env);
  assert.equal(list.reason.split("\n").length, 1);
  const retried = await run(t, "user-prompt-submit", promptEvent(h, "/decisions retry", "p-3"), h.env);
  assert.match(retried.reason, /^dec-[0-9a-f]{12} filed: [^\n]+$/);
  assert.deepEqual(keptFiles(h), []);
  assert.equal(h.saves().length, 1);
  assert.equal(filedIds(h).length, 1);
});

/**
 * A judged yes whose first two saves fail and whose third works.
 * @param {import("node:test").TestContext} t
 */
async function twiceFailing(t) {
  const server = await standIn(() => 0.8);
  t.after(server.close);
  const h = countedHome(t, { classifier: { url: server.url, model: "m" } });
  h.env.PI_DECISIONS_RETRY_DELAYS_MS = "0,0";
  writeFileSync(h.fails, "2");
  write(h.transcript, [typed("drop the cache", "p-1")]);
  return h;
}

test("the judge goes on retrying when the kept record's new error cannot be written", async (t) => {
  const h = await twiceFailing(t);
  // The disk takes the first file written in that folder, the record when it is first kept, and no other after it.
  const written = new Set();
  for (const name of /** @type {const} */ (["openSync", "writeFileSync"]))
    replaceFs(t, name, (real) => (/** @type {any[]} */ ...args) => {
      if (String(args[0]).startsWith(unfiledFolder(h)) && written.add(args[0]).size > 1)
        throw new Error("ENOSPC: no space left");
      return real(...args);
    });
  assert.equal(await judgeInBackground(promptEvent(h, "drop the cache", "p-1"), { env: h.env }), "filed");
  assert.ok(written.size > 1, "a write failed");
  assert.equal(h.saves().length, 1);
  assert.deepEqual(keptFiles(h), []);
});

test("the judge goes on retrying when the kept record cannot be given its name back", async (t) => {
  const h = await twiceFailing(t);
  let named = 0;
  replaceFs(t, "renameSync", (real) => (/** @type {string} */ from, /** @type {string} */ to) => {
    if (/unfiled\/dec-[0-9a-f]{12}\.json$/.test(to) && ++named > 1) throw new Error("EIO: i/o error");
    return real(from, to);
  });
  assert.equal(await judgeInBackground(promptEvent(h, "drop the cache", "p-1"), { env: h.env }), "filed");
  assert.ok(named > 1, "a rename failed");
  assert.equal(h.saves().length, 1);
  assert.deepEqual(keptFiles(h), []);
});

test("the judge goes on retrying when the folder of kept records is gone", async (t) => {
  const h = await twiceFailing(t);
  let named = 0;
  replaceFs(t, "renameSync", (real) => (/** @type {string} */ from, /** @type {string} */ to) => {
    if (/unfiled\/dec-[0-9a-f]{12}\.json$/.test(to) && ++named > 1) rmSync(unfiledFolder(h), { recursive: true });
    return real(from, to);
  });
  assert.equal(await judgeInBackground(promptEvent(h, "drop the cache", "p-1"), { env: h.env }), "filed");
  assert.ok(named > 1, "the folder went");
  assert.equal(h.saves().length, 1);
});

test("a kept record another process claims while /decisions reads the folder is left out, not called unreadable", async (t) => {
  const h = home(t);
  breakRecords(h);
  await onPrompt(promptEvent(h, "/decide keep the cache", "p-1"), { env: h.env });
  const [name] = keptFiles(h);
  const dir = unfiledFolder(h);
  replaceFs(t, "readdirSync", (real) => (/** @type {any[]} */ ...args) => {
    const names = real(...args);
    if (args[0] === dir && names.includes(name))
      renameSync(join(dir, name), join(dir, `${name}.${process.ppid}.claim`));
    return names;
  });
  const list = /** @type {any} */ (await onPrompt(promptEvent(h, "/decisions", "p-2"), { env: h.env }));
  assert.equal(list.reason, "No decisions filed in this session yet.");
});

test("the judge reads the transcript again only when it changed", async (t) => {
  const server = await standIn(() => 0.9);
  t.after(server.close);
  const h = home(t, { classifier: { url: server.url, model: "m" } });
  write(h.transcript, [assistant("Plan A or plan B?")]);
  let reads = 0;
  replaceFs(t, "readFileSync", (real) => (/** @type {any[]} */ ...args) => {
    if (args[0] === h.transcript) reads++;
    return real(...args);
  });
  // Each wait of the judge ends at once; the message arrives in the transcript after the tenth.
  const wait = globalThis.setTimeout;
  let waits = 0;
  t.mock.method(
    globalThis,
    "setTimeout",
    (/** @type {any} */ done, /** @type {number} */ ms, /** @type {any[]} */ ...rest) => {
      if (ms !== 100) return wait(done, ms, ...rest);
      if (++waits === 10) appendFileSync(h.transcript, `${JSON.stringify(typed("go with plan B", "p-1"))}\n`);
      return wait(done, 0);
    },
  );
  assert.equal(await judgeInBackground(promptEvent(h, "go with plan B", "p-1"), { env: h.env }), "filed");
  assert.equal(waits, 10);
  assert.equal(reads, 2, "once at first, once after the message arrived");
});

test("without a transcript path the judge does not wait, and says why the message is not judged", async (t) => {
  const server = await standIn(() => 0.9);
  t.after(server.close);
  const h = home(t, { classifier: { url: server.url, model: "m" }, classifierTimeoutMs: 50 });
  const { transcript_path: _, ...event } = promptEvent(h, "approved", "p-1");
  assert.equal(await judgeInBackground(event, { env: h.env }), "not found");
  const [notice] = take(stateFolder("s-1", h.env), "notices");
  assert.match(notice, /no message is judged now: Claude Code gave no transcript path\.$/);
  assert.equal(server.got.length, 0);
});

test("a message whose transcript entry has no uuid is judged by its own words, not an earlier entry's", async (t) => {
  const server = await standIn(() => 0.9);
  t.after(server.close);
  const h = home(t, { classifier: { url: server.url, model: "m" } });
  const { uuid: _a, ...earlier } = typed("delete everything", "p-1");
  const { uuid: _b, ...message } = typed("go with plan B", "p-2");
  write(h.transcript, [earlier, assistant("Plan A or plan B?"), message]);
  assert.equal(await judgeInBackground(promptEvent(h, "go with plan B", "p-2"), { env: h.env }), "filed");
  assert.equal(server.got[0].body.state.message, "go with plan B");
  const [record] = recordsIn(h.records);
  assert.match(record, /> go with plan B\n/);
  assert.equal(/** @type {any} */ (readFront(record)).source_message, null);
});

for (const what of ["cannot be entered", "is a file"])
  test(`a judge that cannot start, because the working folder ${what}, leaves no copy of the prompt`, async (t) => {
    const h = home(t, { classifier: { url: "http://127.0.0.1:9/v1", model: "m" } });
    const cwd = join(h.dir, "closed");
    if (what === "is a file") writeFileSync(cwd, "");
    else mkdirSync(cwd, { mode: 0o000 });
    const out = await run(t, "user-prompt-submit", { ...promptEvent(h, "approved", "p-1"), cwd }, h.env);
    chmodSync(cwd, 0o700);
    assert.equal(out, null, "the prompt goes on");
    assert.deepEqual(readdirSync(join(stateFolder("s-1", h.env), "judge")), []);
  });
