// The Claude Code hook, run exactly as Claude Code runs it: `node lib/claude-hook.mjs <action>` with the event as JSON on
// standard input, against a real transcript file in a throwaway folder.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs, {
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
import { answerPrompt, deliver, leave, onPrompt, stateFolder, take } from "../../lib/claude-hook.mjs";
import { readFront } from "../../lib/record.mjs";
import { tempDir, untilExit } from "../helpers/fixtures.mjs";
import { savingBackend } from "../helpers/saving-backend.mjs";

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

test("/decide and /answer tell the agent the command that links two decisions, when the settings name one", async (t) => {
  for (const linkCommand of ["records link NEWER OLDER", null]) {
    const h = home(t, { linkCommand });
    write(h.transcript, [assistant("Which cache?")]);
    for (const [n, command] of ["/decide", "/answer"].entries()) {
      await run(t, "user-prompt-submit", promptEvent(h, `${command} keep the cache`, `p-${n}`), h.env);
      const next = await run(t, "user-prompt-submit", promptEvent(h, "go on", `q-${n}`), h.env);
      const told = next?.hookSpecificOutput?.additionalContext ?? "";
      assert.match(told, /in their words: "keep the cache"/);
      assert.equal(told.includes("records link NEWER OLDER"), linkCommand !== null, `${command}: ${told}`);
    }
  }
});

test("/decide passes on what the backend says about the saved record, to the person and to the agent", async (t) => {
  const h = home(t);
  const env = { ...h.env, PI_DECISIONS_CONFIG: savingBackend(h.dir, "It has no project yet.") };
  const out = await run(t, "user-prompt-submit", promptEvent(h, "/decide keep the cache", "p-1"), env);
  assert.match(
    out.reason,
    /^Filed as dec-[0-9a-f]{12}: .*\. It has no project yet\. The agent is told with your next message\.$/,
  );
  const next = await run(t, "user-prompt-submit", promptEvent(h, "carry on", "p-2"), env);
  assert.match(
    next.hookSpecificOutput.additionalContext,
    /You do not need to file it\.\n\nFor your information, .*\ndec-[0-9a-f]{12}: It has no project yet\.$/,
  );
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

test("an ordinary prompt passes through untouched", async (t) => {
  const h = home(t);
  assert.equal(await run(t, "user-prompt-submit", promptEvent(h, "go with plan B", "p-1"), h.env), null);
});

test("the hook lets everything through when its input is not JSON", async (t) => {
  const h = home(t);
  assert.equal(await run(t, "user-prompt-submit", null, h.env, "not json"), null);
  assert.equal(await run(t, "stop", null, h.env, ""), null);
});

test("a prompt far larger than a pipe holds reaches the hook whole and is filed whole", async (t) => {
  const h = home(t);
  const big = `approved: ${"x".repeat(2_000_000)} END`;
  const out = await run(t, "user-prompt-submit", promptEvent(h, `/decide ${big}`, "p-big"), h.env);
  assert.match(out.reason, /^Filed as dec-/);
  const [record] = recordsIn(h.records);
  assert.ok(record.includes(`> ${big}\n`), "the whole prompt is in the record");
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

test("a record deleted or replaced after its save is listed as missing, by Pi's check", async (t) => {
  const h = home(t);
  await run(t, "user-prompt-submit", promptEvent(h, "/decide drop the cache", "p-1"), h.env);
  await run(t, "user-prompt-submit", promptEvent(h, "/decide ship it", "p-2"), h.env);
  const [deleted, replaced] = filedIds(h);
  rmSync(deleted.location);
  writeFileSync(replaced.location, "someone else's file\n");
  const list = await run(t, "user-prompt-submit", promptEvent(h, "/decisions", "p-3"), h.env);
  assert.deepEqual(
    list.reason.split("\n"),
    [deleted, replaced].map((r) => `${r.id}  ->  not filed: the record at ${r.location} is missing or changed`),
  );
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
  const h = home(t);
  for (const [i, words] of ["keep the cache", "drop the logs", "ship on friday"].entries())
    await run(t, "user-prompt-submit", promptEvent(h, `/decide ${words}`, `p-${i}`), h.env);
  // The list version 1.0.0 kept of the records it moved aside.
  const moved = filedIds(h)[1];
  writeFileSync(listFile(h, "removed.jsonl"), `${JSON.stringify({ id: moved.id, location: "/elsewhere.md" })}\n`);
  // A line that is not JSON, and one that is JSON but no entry, between good lines of each list.
  for (const name of ["filed.jsonl", "removed.jsonl"]) {
    const [first, ...rest] = readFileSync(listFile(h, name), "utf8").split("\n");
    writeFileSync(listFile(h, name), [first, "{not json", "7", ...rest].join("\n"));
  }
  const list = await run(t, "user-prompt-submit", promptEvent(h, "/decisions", "p-5"), h.env);
  /** @type {string[]} */
  const lines = list.reason.split("\n");
  assert.equal(lines.filter((l) => /^dec-/.test(l)).length, 2, "every record but the one moved aside");
  assert.ok(!lines.some((l) => l.startsWith(moved.id)), list.reason);
  assert.deepEqual(lines.slice(-2), [
    `2 lines of this session's list in ${listFile(h, "filed.jsonl")} could not be read, so /decisions leaves them out.`,
    `2 lines of this session's list in ${listFile(h, "removed.jsonl")} could not be read, so /decisions leaves them out.`,
  ]);
  const again = await run(t, "user-prompt-submit", promptEvent(h, "/decisions", "p-6"), h.env);
  assert.ok(!again.reason.includes("could not be read"), "told once per session");
  assert.equal(again.reason.split("\n").length, 2);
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
 * A module loaded before the hook that makes the step after a failed retry fail: writing the new error over the claimed
 * copy ("write"), giving that copy its name back ("name"), or the same with the folder of kept records gone ("folder").
 */
const FAILING_STEP = `import fs from "node:fs";
import { dirname } from "node:path";
import { syncBuiltinESMExports } from "node:module";
const step = process.env.FAIL_STEP;
const { openSync, renameSync } = fs;
fs.openSync = (path, ...rest) => {
  if (step === "write" && String(path).includes("/unfiled/")) throw new Error("ENOSPC: no space left");
  return openSync(path, ...rest);
};
fs.renameSync = (from, to) => {
  if (step !== "write" && /unfiled\\/dec-[0-9a-f]{12}\\.json$/.test(to)) {
    if (step === "folder") fs.rmSync(dirname(to), { recursive: true });
    else throw new Error("EIO: i/o error");
  }
  return renameSync(from, to);
};
syncBuiltinESMExports();
`;

for (const { step, what } of [
  { step: "write", what: "its new error cannot be written" },
  { step: "name", what: "it cannot be given its name back" },
])
  test(`a kept record whose retry fails, and ${what}, is filed once by the next retry`, async (t) => {
    const h = countedHome(t);
    const failing = join(h.dir, "failing-step.mjs");
    writeFileSync(failing, FAILING_STEP);
    writeFileSync(h.fails, "2");
    await run(t, "user-prompt-submit", promptEvent(h, "/decide keep the cache", "p-1"), h.env);
    const env = { ...h.env, NODE_OPTIONS: `--import=${pathToFileURL(failing).href}`, FAIL_STEP: step };
    const failed = await run(t, "user-prompt-submit", promptEvent(h, "/decisions retry", "p-2"), env);
    assert.match(failed.reason, /^dec-[0-9a-f]{12} still not filed: [^\n]+$/);
    assert.equal(keptFiles(h).length, 1);
    assert.equal(keptFiles(h)[0].endsWith(".claim"), step === "name", "the step failed");
    const retried = await run(t, "user-prompt-submit", promptEvent(h, "/decisions retry", "p-3"), h.env);
    assert.match(retried.reason, /^dec-[0-9a-f]{12} filed: [^\n]+$/);
    assert.equal(h.saves().length, 1);
    assert.deepEqual(keptFiles(h), []);
  });

test("a retry that fails when the folder of kept records is gone says the record is not kept", async (t) => {
  const h = countedHome(t);
  const failing = join(h.dir, "failing-step.mjs");
  writeFileSync(failing, FAILING_STEP);
  writeFileSync(h.fails, "2");
  await run(t, "user-prompt-submit", promptEvent(h, "/decide keep the cache", "p-1"), h.env);
  const env = { ...h.env, NODE_OPTIONS: `--import=${pathToFileURL(failing).href}`, FAIL_STEP: "folder" };
  const failed = await run(t, "user-prompt-submit", promptEvent(h, "/decisions retry", "p-2"), env);
  assert.match(failed.reason, /still not filed: .+ It could not be kept for \/decisions retry either \(ENOENT.+\)\.$/);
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
