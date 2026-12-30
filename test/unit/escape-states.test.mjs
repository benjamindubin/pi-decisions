// Escape is one thing in every state of the panel: it closes the panel, never stops the agent's turn, files nothing and
// sends the agent nothing. The question stays open and set aside, behind its line above the prompt, and whatever the
// person had typed stays with it. Bringing it back, by Option+D or after a reload, shows it on the row and in the field
// the person left, with their words; Enter then does what it did before Escape. Each state below is reached as a person
// reaches it, and runs against Escape, then the bring-back, then Enter.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHECKS, REGION, STORAGE } from "../helpers/fixtures.mjs";
import { instance, records, session, settle } from "../helpers/pi-session.mjs";

const ESC_PRESS = "\x1b[27u";
const ESC_RELEASE = "\x1b[27;1:3u";
const DOWN = "\x1b[B";
const RIGHT = "\x1b[C";
const OPTION_D = "\x1b[100;3u";
let calls = 0;

/**
 * Each state of an open panel: the questions asked, the keys that reach it, what the panel shows there (and shows again
 * when it comes back), and what Enter files from there, as a pattern each record must hold. `enter` is the keys that
 * finish from there; a state whose Enter finishes nothing has no records.
 * @type {Record<string, { questions: any[], keys: string[], shows: RegExp[], enter: string[], files: RegExp[] }>}
 */
const STATES = {
  "on the recommended option": {
    questions: [STORAGE],
    keys: [],
    shows: [/→ 1\. Memory/],
    enter: ["\r"],
    files: [/\n> Memory\n/],
  },
  "on another option": {
    questions: [STORAGE],
    keys: [DOWN],
    shows: [/→ 2\. Disk/],
    enter: ["\r"],
    files: [/\n> Disk\n/],
  },
  "on the typed-answer row, empty": {
    questions: [STORAGE],
    keys: [DOWN, DOWN],
    shows: [/Answer: ▏/],
    enter: ["\r"],
    files: [],
  },
  "typing an answer, with words": {
    questions: [STORAGE],
    keys: [DOWN, DOWN, "d", "b"],
    shows: [/Answer: db▏/],
    enter: ["\r"],
    files: [/\n> db\n/],
  },
  "typing a note on an option": {
    questions: [STORAGE],
    keys: ["2", "\t", "n", "b"],
    shows: [/Note: nb▏/],
    // Enter first stops typing the note, then answers with the row.
    enter: ["\r", "\r"],
    files: [/\n> Disk\n\nNote: nb\n/],
  },
  "typing a note on a typed answer": {
    questions: [STORAGE],
    keys: [DOWN, DOWN, "d", "b", "\t", "n"],
    shows: [/Note: n▏/, /Answer: db/],
    enter: ["\r", "\r"],
    files: [/\n> db\n\nNote: n\n/],
  },
  "several choices, options marked": {
    questions: [CHECKS],
    keys: [DOWN, " "],
    shows: [/→ 2\. \[x\] Lint/],
    enter: ["\r"],
    files: [/## Owner's answer \(verbatim, captured\)\n\n> [^\n]*Lint/],
  },
  "a form's second question": {
    questions: [STORAGE, REGION],
    keys: [RIGHT, DOWN],
    shows: [/→ 2\. West/],
    // West, then submit on the review page; the storage question stays unanswered.
    enter: ["\r", "\r"],
    files: [/\n> West\n/],
  },
  "the review page": {
    questions: [STORAGE, REGION],
    keys: ["\r", "2", "\r"],
    shows: [/Memory/, /West/, /Submit|submit/],
    enter: ["\r"],
    files: [/\n> Memory\n/, /\n> West\n/],
  },
};

/** Opens a panel and reaches the state, while a turn runs. */
async function reach(/** @type {string} */ state, s = session()) {
  const f = instance(s, { idle: false });
  void f.tools
    .get("decision_ask")
    .execute(`escape-state-${++calls}`, { questions: STATES[state].questions }, undefined, undefined, f.ctx);
  await f.type([]);
  for (const key of STATES[state].keys) await f.type([key]);
  await settle();
  for (const shown of STATES[state].shows) assert.match(f.screen(), shown, `${state}, before Escape:\n${f.screen()}`);
  return f;
}

/** Sent to the agent: answers, closings, anything. */
const toAgent = (/** @type {any} */ f) =>
  f.messages.filter((/** @type {any} */ m) => /^pi-decisions/.test(m.message.customType));

/** Escape on the panel: the press and release are the panel's, it is set aside, nothing is filed or sent. */
async function pressEscape(/** @type {any} */ f, /** @type {string} */ state) {
  const said = await f.type([ESC_PRESS, ESC_RELEASE]);
  await settle();
  assert.deepEqual(
    said,
    [{ consume: true }, { consume: true }],
    `${state}: Pi's Escape gets neither press nor release`,
  );
  assert.equal(f.state.now, "streaming", `${state}: the turn goes on`);
  assert.doesNotMatch(f.screen(), /╭─DECISION/, `${state}: the panel is closed:\n${f.screen()}`);
  assert.match(f.screen(), /DECISION: .*to answer/, `${state}: the question waits on its line:\n${f.screen()}`);
  assert.deepEqual(records(f.s), [], `${state}: nothing is filed`);
  assert.deepEqual(toAgent(f), [], `${state}: the agent is sent nothing`);
  assert.equal(f.tui.getFocusedComponent(), f.editor, `${state}: Pi's prompt has the keys again`);
  const [next] = await f.type([ESC_PRESS]);
  assert.equal(next, undefined, `${state}: the next Escape is Pi's`);
}

/** The panel is back as it was left, and Enter does what it did. */
async function backAndEnter(/** @type {any} */ f, /** @type {string} */ state, /** @type {string} */ how) {
  for (const shown of STATES[state].shows)
    assert.match(f.screen(), shown, `${state}, brought back ${how}:\n${f.screen()}`);
  assert.match(f.screen(), /╭─DECISION/, `${state}: the panel is back ${how}`);
  for (const key of STATES[state].enter) await f.type([key]);
  await settle();
  const filed = records(f.s);
  assert.equal(
    filed.length,
    STATES[state].files.length,
    `${state}: records after Enter ${how}:\n${filed.join("\n---\n")}`,
  );
  for (const pattern of STATES[state].files)
    assert.ok(
      filed.some((/** @type {string} */ r) => pattern.test(r)),
      `${state}: a record holds ${pattern} ${how}:\n${filed.join("\n---\n")}`,
    );
}

for (const state of Object.keys(STATES)) {
  test(`${state} × Escape, then Option+D, then Enter`, async () => {
    const f = await reach(state);
    await pressEscape(f, state);
    f.send(OPTION_D);
    await settle();
    await backAndEnter(f, state, "by Option+D");
    f.stop();
  });

  test(`${state} × Escape, then a reload and Option+D, then Enter`, async () => {
    const f = await reach(state);
    await pressEscape(f, state);
    f.stop();
    const next = instance(f.s, { idle: false });
    await settle();
    assert.match(next.screen(), /DECISION: .*to answer/, `${state}: set aside after the reload:\n${next.screen()}`);
    next.send(OPTION_D);
    await settle();
    await backAndEnter(next, state, "after a reload");
    next.stop();
  });

  test(`${state} × Escape, then /question, then Enter`, async () => {
    const f = await reach(state);
    await pressEscape(f, state);
    await f.run("question");
    await backAndEnter(f, state, "by /question");
    f.stop();
  });
}

test("Escape on a panel brought back closes it again, set aside as it was left", async () => {
  const f = await reach("typing an answer, with words");
  await pressEscape(f, "typing an answer, with words");
  f.send(OPTION_D);
  await settle();
  await f.type(["s"]);
  await pressEscape(f, "brought back");
  f.send(OPTION_D);
  await settle();
  assert.match(f.screen(), /Answer: dbs▏/, f.screen());
  f.stop();
});

test("Escape while idle starts no turn", async () => {
  const f = instance();
  void f.tools.get("decision_ask").execute("escape-idle", { questions: [STORAGE] }, undefined, undefined, f.ctx);
  await f.type([DOWN, DOWN, "d", "b"]);
  await f.type([ESC_PRESS, ESC_RELEASE]);
  await settle();
  assert.deepEqual(toAgent(f), [], "nothing is sent, so no turn starts");
  assert.deepEqual(f.userMessages, []);
  f.stop();
});
