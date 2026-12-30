// `pi-decisions close` closes a question from outside its session: in the session's own file, for every copy of it,
// and as nobody's answer. The session files are written as Pi writes them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../../lib/cli.mjs";
import { EVENTS, REQUEST_SCHEMA, SETTLED_SCHEMA } from "../../lib/contract.mjs";
import { ANSWER_ENTRY, SETTLED_ENTRY } from "../../lib/desk.mjs";
import { REGION, STORAGE, tempDir } from "../helpers/fixtures.mjs";
import { chatOn, ENTER, ESC, instance, RIGHT, records, settle } from "../helpers/pi-session.mjs";

const reference = "decisions/use-disk.md";

/** Pi's agent folder with a sessions folder, and the environment that names it. @param {any} t */
function agentFolder(t) {
  const agent = tempDir(undefined, t);
  const folder = join(agent, "sessions", "--example--");
  mkdirSync(folder, { recursive: true });
  return { folder, env: { HOME: agent, PI_CODING_AGENT_DIR: agent } };
}

/** Writes a session's entries to a file as Pi does. @param {string} file @param {string} id @param {any[]} entries */
function saveSession(file, id, entries) {
  const lines = [{ type: "session", version: 3, id, timestamp: "2026-01-02T03:04:05.000Z", cwd: "/example" }];
  /** @type {string | null} */
  let parentId = null;
  entries.forEach((entry, i) => {
    const own = `e${String(i).padStart(7, "0")}`;
    lines.push({ ...entry, id: own, parentId, timestamp: "2026-01-02T03:04:05.000Z" });
    parentId = own;
  });
  writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
}

const linesOf = (/** @type {string} */ file) =>
  readFileSync(file, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));

/** Runs the command. @param {string[]} args @param {Record<string, string>} env */
async function run(args, env) {
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const err = [];
  const code = await main(
    args,
    env,
    (/** @type {string} */ text) => out.push(text),
    (/** @type {string} */ text) => err.push(text),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}
const close = (/** @type {string} */ form, /** @type {Record<string, string>} */ env) =>
  run(["close", "--form", form, "--reference", reference], env);

/** A session in which the agent asked one question and the person set it aside. */
async function asked(callId = "ask-cache") {
  const f = instance();
  const { details } = await f.tools
    .get("decision_ask")
    .execute(callId, { questions: [STORAGE] }, undefined, undefined, f.ctx);
  await f.type([ESC]);
  await settle();
  return { f, formId: details.formId };
}

test("a question is closed in its session's file and stays closed when that session starts again", async (t) => {
  const { folder, env } = agentFolder(t);
  const { f, formId } = await asked();
  const file = join(folder, "one.jsonl");
  saveSession(file, "s-one", f.s.entries);
  const before = readFileSync(file, "utf8");
  const done = await close(formId, env);
  assert.equal(done.code, 0, done.err);
  assert.deepEqual(JSON.parse(done.out), {
    formId,
    closed: [{ session: "s-one", file, questions: [STORAGE.question] }],
  });
  assert.ok(readFileSync(file, "utf8").startsWith(before), "no line already there changed");
  const [previous, last] = linesOf(file).slice(-2);
  assert.equal(last.customType, SETTLED_ENTRY);
  assert.equal(last.parentId, previous.id, "it follows the last entry");
  assert.deepEqual(last.data, { formId, reference, questions: [STORAGE.question], by: "command" });
  f.stop("quit");
  f.s.entries.splice(0, Infinity, ...linesOf(file).slice(1));
  const again = instance(f.s, { fresh: true });
  await settle();
  assert.doesNotMatch(again.screen(), /Which storage/);
  await again.run("decisions", "");
  assert.match(again.notes.at(-1) ?? "", /Closed from outside this session\. Settled in: decisions\/use-disk\.md/);
  assert.deepEqual(records(f.s), [], "no answer was filed");
});

test("a question another package asked is closed too, though the package never offered that", async (t) => {
  const { folder, env } = agentFolder(t);
  const f = instance();
  f.events.emit(EVENTS.request, { schema: REQUEST_SCHEMA, requestId: "r-1", from: "example-reviewer", ...STORAGE });
  await f.type([ESC]);
  await settle();
  const formId = f.events.seen.find((e) => e.channel === EVENTS.accepted)?.data.questionId;
  assert.ok(formId, "the package's question was shown");
  const file = join(folder, "one.jsonl");
  saveSession(file, "s-one", f.s.entries);
  const left = instance({ cwd: f.s.cwd, entries: linesOf(file).slice(1) }, { fresh: true });
  await settle();
  assert.match(left.screen(), /Which storage/, "left alone, the question comes back");
  left.stop("quit");
  assert.equal((await close(formId, env)).code, 0);
  f.stop("quit");
  f.s.entries.splice(0, Infinity, ...linesOf(file).slice(1));
  const again = instance(f.s, { fresh: true });
  await settle();
  assert.doesNotMatch(again.screen(), /Which storage/);
  // The package sends the same request again and hears the closure; a new request id is a new question.
  const request = { schema: REQUEST_SCHEMA, from: "example-reviewer", ...STORAGE };
  again.events.emit(EVENTS.request, { ...request, requestId: "r-1" });
  assert.deepEqual(
    again.events.seen.slice(-1).map((e) => [e.channel, e.data]),
    [[EVENTS.settled, { schema: SETTLED_SCHEMA, requestId: "r-1", questionId: formId, reference }]],
  );
  again.events.emit(EVENTS.request, { ...request, requestId: "r-2" });
  const next = again.events.seen.at(-1);
  assert.equal(next?.channel, EVENTS.accepted);
  assert.notEqual(next?.data.questionId, formId);
  again.stop("quit");
});

test("a package's question the person ended with a chat stays as they left it, and the package gets the chat again", async (t) => {
  const { folder, env } = agentFolder(t);
  const f = instance();
  const request = { schema: REQUEST_SCHEMA, requestId: "r-1", from: "example-reviewer", settleBySession: true };
  f.events.emit(EVENTS.request, { ...request, ...STORAGE });
  await f.type(chatOn(STORAGE));
  await settle();
  const answer = f.events.seen.find((e) => e.channel === EVENTS.answer)?.data;
  assert.equal(answer?.kind, "chat");
  const file = join(folder, "one.jsonl");
  saveSession(file, "s-one", f.s.entries);
  const before = readFileSync(file, "utf8");
  const done = await close(answer.questionId, env);
  assert.equal(readFileSync(file, "utf8"), before, "nothing is added to the session");
  assert.deepEqual([done.code, done.out], [1, ""]);
  assert.match(done.err, /already answered or closed/);
  f.stop("quit");
  const again = instance({ cwd: f.s.cwd, entries: linesOf(file).slice(1) }, { fresh: true });
  await settle();
  again.events.emit(EVENTS.request, { ...request, ...STORAGE });
  await settle();
  assert.deepEqual(
    again.events.seen.filter((e) => e.channel === EVENTS.answer).map((e) => e.data),
    [answer],
  );
  assert.ok(!again.events.seen.some((e) => e.channel === EVENTS.settled));
});

test("a chat chosen in a session still open wins over the closure, for the package and the session", async (t) => {
  const { folder, env } = agentFolder(t);
  const f = instance();
  const request = { schema: REQUEST_SCHEMA, requestId: "r-1", from: "example-reviewer", settleBySession: true };
  f.events.emit(EVENTS.request, { ...request, ...STORAGE });
  const formId = f.events.seen.find((e) => e.channel === EVENTS.accepted)?.data.questionId;
  const file = join(folder, "one.jsonl");
  saveSession(file, "s-one", f.s.entries);
  assert.equal((await close(formId, env)).code, 0);
  const closure = linesOf(file).at(-1);
  await f.type(chatOn(STORAGE));
  await settle();
  const answer = f.events.seen.find((e) => e.channel === EVENTS.answer)?.data;
  assert.equal(answer?.kind, "chat");
  f.stop("quit");
  const at = f.s.entries.findIndex((e) => e.customType === ANSWER_ENTRY);
  const entries = [...f.s.entries.slice(0, at), closure, ...f.s.entries.slice(at)];
  const again = instance({ cwd: f.s.cwd, entries }, { fresh: true });
  await settle();
  again.events.emit(EVENTS.request, { ...request, ...STORAGE });
  await settle();
  assert.deepEqual(
    again.events.seen
      .filter((e) => e.channel === EVENTS.answer || e.channel === EVENTS.settled)
      .map((e) => [e.channel, e.data]),
    [[EVENTS.answer, answer]],
  );
  await again.run("decisions", "");
  assert.doesNotMatch(again.notes.at(-1) ?? "", /Closed from outside/);
});

test("the agent's own question left for a chat can still be closed", async (t) => {
  const { folder, env } = agentFolder(t);
  const f = instance();
  const {
    details: { formId },
  } = await f.tools.get("decision_ask").execute("ask", { questions: [STORAGE] }, undefined, undefined, f.ctx);
  await f.type(chatOn(STORAGE));
  await settle();
  const file = join(folder, "one.jsonl");
  saveSession(file, "s-one", f.s.entries);
  assert.deepEqual(JSON.parse((await close(formId, env)).out).closed[0].questions, [STORAGE.question]);
});

test("every session that holds a copy of the question is closed, and no other", async (t) => {
  const { folder, env } = agentFolder(t);
  const { f, formId } = await asked();
  const other = await asked("ask-other");
  const files = ["fork.jsonl", "one.jsonl", "other.jsonl"].map((name) => join(folder, name));
  saveSession(files[0], "s-fork", f.s.entries);
  saveSession(files[1], "s-one", f.s.entries);
  saveSession(files[2], "s-other", other.f.s.entries);
  const untouched = readFileSync(files[2], "utf8");
  const { closed } = JSON.parse((await close(formId, env)).out);
  assert.deepEqual(
    closed.map((/** @type {any} */ c) => c.session),
    ["s-fork", "s-one"],
  );
  assert.equal(readFileSync(files[2], "utf8"), untouched);
});

test("a question already answered or closed, or never asked, changes nothing and says which", async (t) => {
  const { folder, env } = agentFolder(t);
  const f = instance();
  const {
    details: { formId },
  } = await f.tools.get("decision_ask").execute("ask", { questions: [STORAGE] }, undefined, undefined, f.ctx);
  await f.type([ENTER]);
  await settle();
  assert.ok(f.s.entries.some((e) => e.customType === ANSWER_ENTRY));
  const file = join(folder, "one.jsonl");
  saveSession(file, "s-one", f.s.entries);
  const before = readFileSync(file, "utf8");
  const answered = await close(formId, env);
  assert.deepEqual([answered.code, answered.out], [1, ""]);
  assert.match(answered.err, /already answered or closed/);
  const unknown = await close("f-none", env);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /no session in .* asked f-none/);
  assert.equal(readFileSync(file, "utf8"), before);

  const open = await asked();
  const second = join(folder, "two.jsonl");
  saveSession(second, "s-two", open.f.s.entries);
  assert.equal((await close(open.formId, env)).code, 0);
  const closedOnce = readFileSync(second, "utf8");
  assert.equal((await close(open.formId, env)).code, 1);
  assert.equal(readFileSync(second, "utf8"), closedOnce, "closed once");
});

test("a form answered in part is closed for the rest, and the answer given stays", async (t) => {
  const { folder, env } = agentFolder(t);
  const f = instance();
  const {
    details: { formId },
  } = await f.tools.get("decision_ask").execute("ask", { questions: [STORAGE, REGION] }, undefined, undefined, f.ctx);
  await f.type([ENTER, RIGHT, ENTER]);
  await settle();
  const filed = records(f.s);
  assert.equal(filed.length, 1, "one of the two questions was answered");
  const file = join(folder, "one.jsonl");
  saveSession(file, "s-one", f.s.entries);
  assert.deepEqual(JSON.parse((await close(formId, env)).out).closed[0].questions, [REGION.question]);
  f.stop("quit");
  const again = instance({ cwd: f.s.cwd, entries: linesOf(file).slice(1) }, { fresh: true });
  await settle();
  await again.run("decisions", "");
  assert.match(again.notes.at(-1) ?? "", /dec-[\s\S]*Which region should serve it\?: Closed from outside this session/);
  assert.deepEqual(records(f.s), filed);
});

test("an answer the person gives in a session that was open wins over the closure", async (t) => {
  const { folder, env } = agentFolder(t);
  const f = instance();
  const {
    details: { formId },
  } = await f.tools.get("decision_ask").execute("ask", { questions: [STORAGE] }, undefined, undefined, f.ctx);
  const file = join(folder, "one.jsonl");
  saveSession(file, "s-one", f.s.entries);
  assert.equal((await close(formId, env)).code, 0);
  const closure = linesOf(file).at(-1);
  await f.type([ENTER]);
  await settle();
  assert.equal(records(f.s).length, 1, "the answer is filed");
  f.stop("quit");
  const at = f.s.entries.findIndex((e) => e.customType === ANSWER_ENTRY);
  const entries = [...f.s.entries.slice(0, at), closure, ...f.s.entries.slice(at)];
  const again = instance({ cwd: f.s.cwd, entries }, { fresh: true });
  await settle();
  await again.run("decisions", "");
  assert.match(again.notes.at(-1) ?? "", /dec-/);
  assert.doesNotMatch(again.notes.at(-1) ?? "", /Closed from outside/);
});

test("a session file that cannot be read is named, and the others are still closed", async (t) => {
  const { folder, env } = agentFolder(t);
  const { f, formId } = await asked();
  const [good, shut] = [join(folder, "a.jsonl"), join(folder, "b.jsonl")];
  saveSession(good, "s-good", f.s.entries);
  saveSession(shut, "s-shut", f.s.entries);
  chmodSync(shut, 0);
  const done = await close(formId, env);
  chmodSync(shut, 0o600);
  assert.equal(done.code, 1);
  assert.deepEqual(
    JSON.parse(done.out).closed.map((/** @type {any} */ c) => c.session),
    ["s-good"],
  );
  assert.match(done.err, /could not read or write .*b\.jsonl: .*EACCES/);
  assert.equal(linesOf(good).at(-1).customType, SETTLED_ENTRY);
});

test("when the only session with the form cannot be read or written, nothing else is claimed about it", async (t) => {
  for (const mode of [0o400, 0]) {
    const { folder, env } = agentFolder(t);
    const { f, formId } = await asked();
    const file = join(folder, "one.jsonl");
    saveSession(file, "s-one", f.s.entries);
    chmodSync(file, mode);
    const done = await close(formId, env);
    chmodSync(file, 0o600);
    assert.deepEqual([done.code, done.out], [1, ""]);
    assert.match(done.err, /^could not read or write .*one\.jsonl: .*EACCES.*$/, "one line, about the file");
  }
});

test("a line cut off at the end of the file does not join the closure", async (t) => {
  const { folder, env } = agentFolder(t);
  const { f, formId } = await asked();
  const file = join(folder, "one.jsonl");
  saveSession(file, "s-one", f.s.entries);
  writeFileSync(file, `${readFileSync(file, "utf8")}{"type":"mess`);
  assert.equal((await close(formId, env)).code, 0);
  assert.equal(JSON.parse(readFileSync(file, "utf8").trimEnd().split("\n").at(-1) ?? "").customType, SETTLED_ENTRY);
});

test("the sessions folder is the one Pi uses: its variable, its setting, then its own folder", async (t) => {
  const { env } = agentFolder(t);
  const { f, formId } = await asked();
  const [named, set] = [tempDir(undefined, t), tempDir(undefined, t)];
  saveSession(join(named, "one.jsonl"), "s-named", f.s.entries);
  saveSession(join(set, "one.jsonl"), "s-set", f.s.entries);
  writeFileSync(join(env.PI_CODING_AGENT_DIR, "settings.json"), JSON.stringify({ sessionDir: set }));
  const session = async (/** @type {Record<string, string>} */ e) =>
    JSON.parse((await close(formId, e)).out).closed[0].session;
  assert.equal(await session({ ...env, PI_CODING_AGENT_SESSION_DIR: named }), "s-named");
  assert.equal(await session(env), "s-set");
});

test("both options are required, and a wrong command names both commands", async () => {
  for (const args of [["close"], ["close", "--form", "f-1"], ["close", "--form", "f-1", "--reference", " "]]) {
    const { code, err } = await run(args, {});
    assert.equal(code, 2);
    assert.match(err, /^usage: pi-decisions close --form ID --reference TEXT$/);
  }
  const blankFile = await run(["file-transcript", "--transcript", " ", "--message", "u-1"], {});
  assert.deepEqual([blankFile.code, /cannot be read/.test(blankFile.err)], [1, true], "file-transcript is as it was");
  assert.match((await run(["nothing"], {})).err, /file-transcript[\s\S]*pi-decisions close/);
});

test("the command hands a long result to a pipe whole", async (t) => {
  const { folder, env } = agentFolder(t);
  const f = instance();
  const questions = [1, 2, 3, 4].map((n) => ({ ...STORAGE, question: `${n} ${"word ".repeat(98)}?` }));
  const { details } = await f.tools.get("decision_ask").execute("ask-long", { questions }, undefined, undefined, f.ctx);
  await f.type([ESC]);
  await settle();
  for (let i = 0; i < 40; i++) saveSession(join(folder, `${i}.jsonl`), `s-${i}`, f.s.entries);
  const command = fileURLToPath(new URL("../../bin/pi-decisions", import.meta.url));
  const ran = spawnSync(process.execPath, [command, "close", "--form", details.formId, "--reference", reference], {
    encoding: "utf8",
    env: { ...process.env, ...env },
    maxBuffer: 10_000_000,
  });
  assert.equal(ran.status, 0, ran.stderr);
  assert.ok(ran.stdout.length > 65_536, `more than a pipe holds at once: ${ran.stdout.length}`);
  assert.equal(JSON.parse(ran.stdout).closed.length, 40);
});
