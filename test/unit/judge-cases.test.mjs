// One table of cases, and both ends run against it: the Pi extension in a stand-in for Pi, and the Claude Code hook run
// exactly as Claude Code runs it, with a real transcript file. A stand-in decision-model endpoint answers. Each case
// says what the person does and what must follow: the records filed, the requests the decision model gets, what the
// person is shown and what the agent is told.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readFront } from "../../lib/record.mjs";
import { tempDir, until, untilExit, WAIT_LIMIT_MS } from "../helpers/fixtures.mjs";
import { ask, chatOn, instance, session } from "../helpers/pi-session.mjs";
import { standIn } from "../helpers/stand-in.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const HOOK = join(repo, "lib", "claude-hook.mjs");
const QUESTION = {
  question: "Ship today, or wait for review?",
  options: [{ label: "Ship today" }, { label: "Wait" }],
  recommended: "Wait",
};

/**
 * @typedef {{ text: string, typed?: boolean, filed?: boolean }} Step  `filed`: the model files it; the next step waits for it
 * @typedef {{ records?: number, judged?: number, removed?: number, requests?: number, kind?: string,
 *   answer?: string, asked?: RegExp, notice?: RegExp, agent?: RegExp, reply?: RegExp }} Expect
 * @typedef {{ name: string, steps: Step[], answer?: number | "silent" | "unreachable", settings?: any,
 *   question?: boolean, expect: Expect }} Case
 */

/** @type {Case[]} */
export const CASES = [
  {
    name: "a typed message the model judges yes is filed with its probability",
    steps: [{ text: "go with plan B", filed: true }],
    answer: 0.9,
    expect: { records: 1, judged: 1, requests: 1, answer: "go with plan B", agent: /^$/ },
  },
  {
    name: "a typed message the model judges no is not filed",
    steps: [{ text: "is it built?" }],
    answer: 0.2,
    expect: { records: 0, requests: 1, agent: /^$/ },
  },
  {
    name: "a model that cannot be reached files nothing and is shown once",
    steps: [{ text: "approved" }, { text: "ship it" }],
    answer: "unreachable",
    expect: { records: 0, notice: /could not be reached/, agent: /^$/ },
  },
  {
    name: "a model that does not answer in time files nothing and is shown once",
    steps: [{ text: "approved" }],
    answer: "silent",
    // classifierTimeoutMs, the documented setting this case is about. The limit starts before the request is sent, in
    // Claude Code before the transcript is read too, so a short one can end the judgment before the model has the
    // question. The request is waited for like anything else a test waits for, so the limit is the same wait.
    settings: { classifierTimeoutMs: WAIT_LIMIT_MS },
    expect: { records: 0, requests: 1, notice: /could not be reached/, agent: /^$/ },
  },
  {
    name: "/decide files the words verbatim and tells the agent",
    steps: [{ text: "/decide use the disk cache\n  and keep this" }],
    answer: 0.9,
    expect: {
      records: 1,
      judged: 0,
      requests: 0,
      kind: "volunteered",
      answer: "use the disk cache\n  and keep this",
      agent: /filed a decision with \/decide/,
    },
  },
  {
    name: "/answer files the words with the question they answer",
    steps: [{ text: "/answer wait for review" }],
    question: true,
    answer: 0.9,
    expect: {
      records: 1,
      judged: 0,
      requests: 0,
      kind: "typed",
      answer: "wait for review",
      asked: /Ship today, or wait for review\?/,
    },
  },
  {
    name: "/decisions lists and files nothing",
    steps: [{ text: "/decisions" }],
    answer: 0.9,
    expect: { records: 0, requests: 0, reply: /decisions/i, agent: /^$/ },
  },
  {
    name: "/decisions remove N moves a judged record aside",
    steps: [{ text: "go with plan B", filed: true }, { text: "/decisions remove 1" }],
    answer: 0.9,
    expect: { records: 0, removed: 1, requests: 1, reply: /^Moved dec-[0-9a-f]{12} to .*removed\/.*\.md/ },
  },
  {
    name: "a message already filed by command is not put to the model",
    steps: [{ text: "/decide approved" }],
    answer: 0.9,
    expect: { records: 1, judged: 0, requests: 0 },
  },
  {
    name: "a message that starts with a slash is not judged",
    steps: [{ text: "/review it" }],
    answer: 0.9,
    expect: { records: 0, requests: 0 },
  },
  {
    name: "an empty message is not judged",
    steps: [{ text: "   " }],
    answer: 0.9,
    expect: { records: 0, requests: 0 },
  },
  {
    name: "text the person did not type is not judged",
    steps: [{ text: "approved", typed: false }],
    answer: 0.9,
    expect: { records: 0, requests: 0 },
  },
];

/**
 * What one end produced for a case.
 * @typedef {{ records: string[], removed: number, requests: number, notices: string[], agent: string, replies: string[] }} Outcome
 */

/** The records in a folder, as text. @param {string} folder */
const recordsIn = (folder) =>
  existsSync(folder)
    ? readdirSync(folder)
        .filter((n) => n.endsWith(".md"))
        .map((n) => readFileSync(join(folder, n), "utf8"))
    : [];

/**
 * The stand-in endpoint for a case.
 * @param {Case} c
 */
async function endpoint(c) {
  if (c.answer === "unreachable") return { url: "http://127.0.0.1:9/v1", got: [], close: async () => {} };
  return standIn(() => (c.answer === "silent" ? new Promise(() => {}) : /** @type {number} */ (c.answer)));
}

/**
 * How long a case waits for something that comes only after the model's time limit: the wait limit, after that limit.
 * @param {Case} c
 */
const pastTimeLimit = (c) => WAIT_LIMIT_MS + (c.settings?.classifierTimeoutMs ?? 0);

/** How long a case's last step settles before nothing more is expected to happen. */
const SETTLE_MS = 300;

/**
 * The Pi end: the extension in a stand-in for Pi.
 * @param {Case} c
 * @param {import("node:test").TestContext} t
 * @returns {Promise<Outcome>}
 */
async function piEnd(c, t) {
  const server = await endpoint(c);
  t.after(server.close);
  const s = session();
  const config = join(s.cwd, "config.json");
  writeFileSync(
    config,
    JSON.stringify({
      backend: { kind: "cwd" },
      classifier: { url: server.url, model: "example-decider" },
      ...c.settings,
    }),
  );
  process.env.PI_DECISIONS_CONFIG = config;
  const f = instance(s);
  if (c.question) {
    const running = ask(f, { questions: [QUESTION] });
    await f.type(chatOn(QUESTION));
    await running;
  }
  const folder = join(s.cwd, "decisions");
  const replies = [];
  for (const step of c.steps) {
    const before = recordsIn(folder).length;
    const command = /^\/(decide|answer|decisions)(?:\s([\s\S]*))?$/.exec(step.text);
    if (command) {
      // Pi runs its own commands before the input event, with the words after the name.
      await f.run(command[1], command[2] ?? "");
      replies.push(f.notes.at(-1) ?? "");
    } else f.emit("input", { source: step.typed === false ? "extension" : "interactive", text: step.text });
    if (step.filed) await until(() => recordsIn(folder).length > before, "the judged record");
    if (step.filed)
      await until(
        () =>
          s.entries.filter((/** @type {any} */ e) => e.customType === "pi-decisions-filed" && e.data?.ok).length > 0,
        "its receipt",
      );
  }
  await until(() => server.got.length >= (c.expect.requests ?? 0), "the requests to the decision model");
  if (c.expect.notice)
    await until(() => f.notes.some((n) => c.expect.notice?.test(n) ?? false), "the notice", pastTimeLimit(c));
  await new Promise((r) => setTimeout(r, SETTLE_MS));
  const agent = [...f.messages.map((m) => String(m.message.content)), ...f.userMessages.map((m) => String(m.content))]
    .filter((text) => !/picked|chose to talk/.test(text))
    .join("\n");
  return {
    records: recordsIn(folder),
    removed: recordsIn(join(folder, "removed")).length,
    requests: server.got.length,
    notices: f.notes,
    agent,
    replies,
  };
}

/**
 * Runs the hook as Claude Code does and returns its parsed output, or null.
 * @param {import("node:test").TestContext} t
 * @param {string} action
 * @param {any} event
 * @param {Record<string, string | undefined>} env
 */
async function hook(t, action, event, env) {
  const child = spawn(process.execPath, [HOOK, action], { env, stdio: ["pipe", "pipe", "ignore"] });
  untilExit(t, child);
  let out = "";
  child.stdout.on("data", (chunk) => {
    out += chunk;
  });
  child.stdin.end(JSON.stringify(event));
  await new Promise((r) => child.on("close", r));
  return out ? JSON.parse(out) : null;
}

/**
 * The Claude Code end: the hook, run as Claude Code runs it, with a transcript Claude Code would write.
 * @param {Case} c
 * @param {import("node:test").TestContext} t
 * @returns {Promise<Outcome>}
 */
async function claudeEnd(c, t) {
  const server = await endpoint(c);
  t.after(server.close);
  const dir = tempDir("pi-decisions-cases-", t);
  const folder = join(dir, "records");
  const config = join(dir, "config.json");
  writeFileSync(
    config,
    JSON.stringify({
      backend: { kind: "folder", path: folder },
      classifier: { url: server.url, model: "example-decider" },
      ...c.settings,
    }),
  );
  const env = { ...process.env, PI_DECISIONS_CONFIG: config, XDG_STATE_HOME: join(dir, "state") };
  const transcript = join(dir, "session.jsonl");
  /** @param {any} entry */
  const write = (entry) => writeFileSync(transcript, `${JSON.stringify(entry)}\n`, { flag: "a" });
  if (c.question)
    write({
      type: "assistant",
      uuid: "a-q",
      message: { role: "assistant", content: [{ type: "text", text: QUESTION.question }] },
    });
  const replies = [];
  const notices = [];
  let agent = "";
  let n = 0;
  /** @param {string} text */
  const event = (text) => ({
    session_id: "s-cases",
    transcript_path: transcript,
    cwd: dir,
    prompt_id: `p-${++n}`,
    prompt: text,
  });
  for (const step of c.steps) {
    const before = recordsIn(folder).length;
    const e = event(step.text);
    const out = await hook(t, "user-prompt-submit", e, env);
    if (out?.decision === "block") replies.push(out.reason);
    if (out?.systemMessage) notices.push(out.systemMessage);
    if (out?.hookSpecificOutput?.additionalContext) agent += out.hookSpecificOutput.additionalContext;
    // Claude Code writes the prompt's entry after the hook returns: a typed prompt, or a tool result when not typed.
    if (out?.decision !== "block")
      write(
        step.typed === false
          ? {
              type: "user",
              uuid: `u-${n}`,
              promptId: e.prompt_id,
              origin: { kind: "human" },
              toolUseResult: {},
              message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: step.text }] },
            }
          : {
              type: "user",
              uuid: `u-${n}`,
              promptId: e.prompt_id,
              origin: { kind: "human" },
              message: { role: "user", content: step.text },
            },
      );
    // The judge lists the record for /decisions after it has saved it.
    const listed = join(dir, "state", "pi-decisions", "claude-code", "s-cases", "filed.jsonl");
    if (step.filed) await until(() => recordsIn(folder).length > before && existsSync(listed), "the judged record");
  }
  /** Notices from the Stop hook. */
  const stop = async () => {
    const out = await hook(t, "stop", { session_id: "s-cases" }, env);
    if (out?.systemMessage) notices.push(out.systemMessage);
  };
  // The detached judge sends each request after the hook has returned.
  await until(() => server.got.length >= (c.expect.requests ?? 0), "the requests to the decision model");
  if (c.expect.notice) {
    const end = Date.now() + pastTimeLimit(c);
    while (!notices.some((x) => c.expect.notice?.test(x))) {
      if (Date.now() > end) assert.fail(`waited ${pastTimeLimit(c)} ms for the notice`);
      await stop();
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  await new Promise((r) => setTimeout(r, SETTLE_MS));
  await stop();
  // The next prompt, which nothing judges, carries what the agent is told.
  const next = await hook(t, "user-prompt-submit", event("   "), env);
  if (next?.systemMessage) notices.push(next.systemMessage);
  agent += next?.hookSpecificOutput?.additionalContext ?? "";
  return {
    records: recordsIn(folder),
    removed: recordsIn(join(folder, "removed")).length,
    requests: server.got.length,
    notices,
    agent,
    replies,
  };
}

/**
 * Checks one end's outcome against the case.
 * @param {Case} c
 * @param {Outcome} o
 */
function check(c, o) {
  const x = c.expect;
  if (x.records !== undefined) assert.equal(o.records.length, x.records, "records");
  if (x.judged !== undefined)
    assert.equal(
      o.records.filter((r) => readFront(r).filed_by === "decision model").length,
      x.judged,
      "records the model filed",
    );
  if (x.removed !== undefined) assert.equal(o.removed, x.removed, "records moved aside");
  if (x.requests !== undefined) assert.equal(o.requests, x.requests, "requests to the decision model");
  if (x.kind) assert.equal(readFront(o.records[0]).answer_kind, x.kind);
  if (x.answer !== undefined)
    assert.ok(
      o.records[0].includes(
        `## Owner's answer (verbatim, captured)\n\n${x.answer
          .split("\n")
          .map((l) => `> ${l}`)
          .join("\n")}\n`,
      ),
      o.records[0],
    );
  if (x.asked) assert.match(o.records[0], x.asked);
  if (x.notice)
    assert.equal(o.notices.filter((n) => x.notice?.test(n)).length, 1, `one notice: ${o.notices.join(" | ")}`);
  if (x.agent) assert.match(o.agent, x.agent);
  if (x.reply) assert.match(o.replies.at(-1) ?? "", x.reply);
}

for (const c of CASES) {
  test(`Pi: ${c.name}`, async (t) => check(c, await piEnd(c, t)));
  test(`Claude Code: ${c.name}`, async (t) => check(c, await claudeEnd(c, t)));
}
