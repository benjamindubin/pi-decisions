// What an option would change is on screen before the person picks, here and on another display. The agent hears what a
// pick saved, and that words of the person's own saved no link.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Value } from "typebox/value";
import { explainText } from "../../extensions/decisions.ts";
import { PLAIN, questionCard, startState, visibleWidth } from "../../lib/card.mjs";
import { loadConfig } from "../../lib/config.mjs";
import { form, STORAGE, tempDir } from "../helpers/fixtures.mjs";
import { ask, chatOn, DOWN, ENTER, instance, records, session, settle } from "../helpers/pi-session.mjs";

const WHOLE = { decision: "dec-aaaaaaaaaaaa", date: "2026-11-24", about: "keep the cache on disk.", extent: "whole" };
const PART = {
  decision: "dec-bbbbbbbbbbbb",
  date: "2025-12-03",
  about: "clear the cache every night",
  extent: "part",
  noLongerValid: "the time of 2 AM",
};
const LINKED = {
  ...STORAGE,
  options: [
    { label: "Memory", description: "fastest, lost on restart", changes: [WHOLE, PART] },
    { label: "Disk", description: "survives a restart" },
  ],
};
const LINES = [
  "Replaces your decision of November 24, 2026: keep the cache on disk",
  "Changes part of your decision of December 3, 2025: clear the cache every night. No longer valid: the time of 2 AM",
];
const COMMAND = "records link NEWER OLDER";

/** A session whose settings name the command that links two decisions. */
function linking() {
  const s = session();
  const path = join(s.cwd, "settings.json");
  writeFileSync(path, JSON.stringify({ backend: { kind: "cwd" }, linkCommand: COMMAND }));
  process.env.PI_DECISIONS_CONFIG = path;
  return s;
}
/** What the agent was told last. */
const told = (/** @type {any} */ f) => f.messages.at(-1)?.message.content;

test("the panel shows the links under their option, selected or not, and never an id", () => {
  const f = form({ questions: [LINKED] });
  const atDisk = { ...startState(f), items: startState(f).items.map((i) => ({ ...i, index: 1 })) };
  for (const state of [startState(f), atDisk]) {
    const rows = questionCard(PLAIN, f, state, 140).map((row) => row.replace(/[│ ]+$/, "").replace(/^[│ ]+/, ""));
    const memory = rows.findIndex((row) => row.includes("1. Memory"));
    assert.deepEqual(rows.slice(memory + 1, memory + 3), LINES);
    assert.match(rows[memory + 3], /2\. Disk/);
    assert.doesNotMatch(rows.join("\n"), /dec-/);
  }
});

test("a link is whole in a narrow panel", () => {
  const f = form({ questions: [LINKED] });
  for (const width of [12, 40, 80]) {
    const rows = questionCard(PLAIN, f, startState(f), width);
    for (const row of rows) assert.ok(visibleWidth(row) <= width, `${width}: ${row}`);
    const text = rows.join("").replace(/[│\s]+/g, "");
    for (const line of LINES) assert.ok(text.includes(line.replace(/\s+/g, "")), `${width}: ${line}`);
  }
});

test("another display gets the links with the option's description", async () => {
  const f = instance();
  ask(f, LINKED).catch(() => {});
  await f.type([]);
  f.events.emit("decision-forms-request", { schema: "decision-forms-request.v1" });
  const sent = f.events.seen.filter((/** @type {any} */ e) => e.channel === "decision-forms").at(-1)?.data;
  assert.deepEqual(sent.forms[0].questions[0].options, [
    { label: "Memory", description: ["fastest, lost on restart", ...LINES].join("\n"), preview: "" },
    { label: "Disk", description: "survives a restart", preview: "" },
  ]);
});

test("Explain gives the agent the links of each option", () => {
  const text = explainText(form({ questions: [LINKED] }), 0);
  for (const line of LINES) assert.ok(text.includes(line), text);
  assert.ok(text.includes('"Disk" (survives a restart)'));
});

test("the agent hears what a pick saved, and the record holds it", async () => {
  const f = instance(linking());
  ask(f, LINKED).catch(() => {});
  await f.type([ENTER]);
  await settle();
  assert.match(told(f), /^The person picked: "Memory"/);
  assert.match(
    told(f),
    /The record names older decisions: it replaces dec-aaaaaaaaaaaa, changes part of dec-bbbbbbbbbbbb\./,
  );
  assert.ok(!told(f).includes(COMMAND), "nothing is left to link");
  assert.match(records(f.s).join("\n"), /^supersedes: \["dec-aaaaaaaaaaaa"\]$/m);
});

test("the agent hears nothing about links after another option", async () => {
  const f = instance(linking());
  ask(f, LINKED).catch(() => {});
  await f.type([DOWN, ENTER]);
  await settle();
  assert.match(told(f), /^The person picked: "Disk"/);
  assert.doesNotMatch(told(f), /dec-[ab]{12}|link/i);
});

test("after own words the agent is told how to link, and to tell the person in one line", async () => {
  for (const question of [LINKED, STORAGE]) {
    const f = instance(linking());
    ask(f, question).catch(() => {});
    await f.type([DOWN, DOWN, ..."Memory for a week", ENTER]);
    await settle();
    assert.match(told(f), /^The person typed: "Memory for a week"/);
    assert.ok(told(f).includes(COMMAND), told(f));
    assert.match(told(f), /one line/);
    assert.doesNotMatch(records(f.s).join("\n"), /^(supersedes|amends)/m);
  }
  const f = instance(linking());
  await f.commands.get("decide").handler("Keep it in memory", f.ctx);
  await settle();
  assert.ok(told(f).includes(COMMAND), told(f));
});

test("without a command in the settings, only a prepared link that was not saved is mentioned", async () => {
  for (const [question, said] of /** @type {[any, boolean][]} */ ([
    [LINKED, true],
    [STORAGE, false],
  ])) {
    const f = instance();
    ask(f, question).catch(() => {});
    await f.type([DOWN, DOWN, ..."Memory for a week", ENTER]);
    await settle();
    assert.equal(/no link/i.test(told(f)), said, told(f));
  }
});

test("a question brought back after a reload still shows and saves its links", async () => {
  const s = linking();
  const before = instance(s);
  ask(before, LINKED).catch(() => {});
  await before.type([]);
  before.stop("reload");
  const f = instance(s, { reason: "reload" });
  await settle();
  await f.run("question");
  assert.match(f.screen(), /Replaces your decision of November 24, 2026/);
  await f.type([ENTER]);
  await settle();
  assert.match(told(f), /replaces dec-aaaaaaaaaaaa/);
  assert.match(records(s).join("\n"), /^amends_no_longer_valid: \["the time of 2 AM"\]$/m);
});

test("talking about the question instead saves no link and mentions none", async () => {
  const f = instance(linking());
  ask(f, LINKED).catch(() => {});
  await f.type(chatOn(LINKED));
  await settle();
  assert.doesNotMatch(told(f), /link/i);
});

test("the tool takes links, and says when to name them", () => {
  const tool = instance().tools.get("decision_ask");
  const valid = (/** @type {any} */ changes) =>
    Value.Check(tool.parameters, {
      questions: [{ ...STORAGE, options: [{ label: "Memory", changes }, { label: "Disk" }] }],
    });
  assert.equal(valid([WHOLE, PART]), true);
  assert.equal(valid([{ ...WHOLE, extent: "half" }]), false);
  assert.match(tool.promptGuidelines.join("\n"), /search .*earlier decisions.*changes/i);
});

test("linkCommand is text or missing; anything else is reported and left out", () => {
  const path = join(tempDir(), "config.json");
  const env = { PI_DECISIONS_CONFIG: path };
  assert.equal(loadConfig(env).linkCommand, null);
  for (const [value, used, problem] of /** @type {[any, string | null, boolean][]} */ ([
    [COMMAND, COMMAND, false],
    [null, null, false],
    ["  ", null, true],
    [["records"], null, true],
  ])) {
    writeFileSync(path, JSON.stringify({ backend: { kind: "cwd" }, linkCommand: value, maxQuestionLength: 800 }));
    const config = loadConfig(env);
    assert.deepEqual([config.linkCommand, config.maxQuestionLength], [used, 800]);
    assert.equal(/linkCommand must be/.test(config.linkProblem ?? ""), problem);
  }
});
