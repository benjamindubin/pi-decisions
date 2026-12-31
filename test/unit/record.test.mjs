// The record holds the person's words exactly, keeps an agent's interpretation apart, and its front matter survives
// any title.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ANSWER_HEADING,
  addInterpretation,
  answerSection,
  fileName,
  INTERPRETATION_HEADING,
  readFront,
  renderRecord,
} from "../../lib/record.mjs";
import { question } from "../helpers/fixtures.mjs";

// A record is dated by the day on this computer, so these tests name one time zone for every computer.
process.env.TZ = "UTC";

const decision = (overrides = {}) => ({
  id: "dec-abcdefabcdef",
  question: question(),
  project: "example",
  context: "The cache holds rendered pages.",
  kind: /** @type {const} */ ("option"),
  answer: "Memory",
  note: "",
  answeredAt: "2026-11-09T15:04:05.123Z",
  source: { harness: "pi", session: "s-1", session_file: null },
  capturedBy: "pi-decisions 1.0.0",
  ...overrides,
});

test("the answer section quotes exactly what the person picked or typed, line breaks included", () => {
  const typed = 'Use disk.\n\nBut only for pages over 1 MB: "big" ones.';
  const md = renderRecord(decision({ kind: "typed", answer: typed, note: "keep it simple" }));
  assert.match(
    md,
    /## Owner's answer \(verbatim, captured\)\n\n> Use disk\.\n>\n> But only for pages over 1 MB: "big" ones\.\n/,
  );
  assert.match(md, /Note: keep it simple\n/);
  assert.doesNotMatch(
    md,
    new RegExp(INTERPRETATION_HEADING.replace(/[()]/g, "\\$&")),
    "no interpretation unless added",
  );
});

test("front matter survives titles and values with colons, quotes, hashes, leading dashes and new lines", () => {
  const nasty = '- "Ship": now? # yes\nor: no';
  const d = decision({
    question: question({
      questions: [{ question: nasty, options: [{ label: "A" }, { label: "B" }], recommended: "A" }],
    }),
  });
  const front = readFront(renderRecord(d));
  assert.equal(front.question_id, d.question.id);
  assert.equal(front.project, "example");
  assert.equal(front.answer_kind, "option");
  assert.equal(front.source_harness, "pi");
  assert.equal(front.source_session, "s-1");
  assert.equal(front.source_session_file, null);
  // Every value line is valid JSON, which YAML reads the same way.
  const block = /^---\n([\s\S]*?)\n---\n/.exec(renderRecord(d))?.[1] ?? "";
  for (const line of block.split("\n")) assert.doesNotThrow(() => JSON.parse(line.slice(line.indexOf(": ") + 2)), line);
});

/**
 * A strict front matter reader, as some record tools are: each line is a key and one value, and a value is a quoted
 * string, a number, true, false, null, or a flat list of those. Anything nested is refused.
 * @param {string} markdown
 */
function strictRead(markdown) {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(markdown)?.[1] ?? "";
  const scalar = /^(?:"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?|true|false|null)$/;
  /** @type {Record<string, any>} */
  const out = {};
  block.split("\n").forEach((line, i) => {
    const pair = /^([a-z_]+): (.*)$/.exec(line);
    if (!pair) throw new Error(`line ${i + 1}: not a key and a value`);
    const raw = pair[2];
    if (raw.startsWith("{")) throw new Error(`line ${i + 1}: nested collections are not supported`);
    if (raw.startsWith("[")) {
      const items = JSON.parse(raw);
      if (items.some((/** @type {any} */ item) => item !== null && typeof item === "object"))
        throw new Error(`line ${i + 1}: nested collections are not supported`);
      out[pair[1]] = items;
    } else if (scalar.test(raw)) out[pair[1]] = JSON.parse(raw);
    else throw new Error(`line ${i + 1}: not a scalar`);
  });
  return out;
}

test("every record reads in a reader that refuses nested collections, with affects naming the work", () => {
  const strict = strictRead(
    renderRecord(
      decision({ work: "ex-7", source: { harness: "pi", session: "s-1", session_file: null, entry_id: "e-9" } }),
    ),
  );
  assert.deepEqual(strict.affects, ["ex-7"]);
  assert.equal(strict.work, "ex-7");
  assert.equal(strict.source_entry_id, "e-9");
  assert.deepEqual(strictRead(renderRecord(decision())).affects, [], "no work, no affects");
  const transcript = renderRecord(
    decision({
      question: null,
      asked: "Ship?",
      kind: "typed",
      answer: "yes",
      source: { harness: "claude-code", session: null, transcript: "/t.jsonl", message: "u-1" },
    }),
  );
  assert.equal(strictRead(transcript).source_transcript, "/t.jsonl");
  assert.throws(
    () => strictRead('---\nsource: {"a":1}\n---\n'),
    /nested collections/,
    "the reader does refuse nesting",
  );
});

test("an interpretation goes in its own marked section, and the answer section stays byte for byte the same", () => {
  const md = renderRecord(decision());
  const later = addInterpretation(md, {
    text: "They want speed over durability.",
    by: "example/model",
    at: "2026-11-09T16:00:00Z",
  });
  assert.equal(answerSection(later), answerSection(md));
  assert.match(
    later,
    /## Interpretation \(agent-written, not the owner's words\)\n\nWritten by example\/model at 2026-11-09T16:00:00Z\./,
  );
  assert.ok(later.indexOf(INTERPRETATION_HEADING) > later.indexOf(ANSWER_HEADING));
});

test("a decision typed in another tool keeps the agent's message before it as the question, quoted", () => {
  const md = renderRecord(
    decision({ question: null, asked: "Should we ship?\nA or B", kind: "typed", answer: "A", title: "Shipping" }),
  );
  assert.match(md, /^# Shipping$/m);
  assert.match(md, /The agent's message just before the owner's answer, verbatim:\n\n> Should we ship\?\n> A or B/);
});

test("a multi-select answer is one quoted line per choice, and a preview is kept in a fence", () => {
  const q = question({
    questions: [
      {
        question: "Which checks?",
        options: [{ label: "Unit", preview: "run `npm test`\n```" }, { label: "Lint" }],
        recommended: ["Unit"],
        multiSelect: true,
      },
    ],
  });
  const md = renderRecord(decision({ question: q, answer: ["Unit", "Lint"], formId: "f-1", position: "2 of 3" }));
  assert.match(md, /> - Unit\n> - Lint\n/);
  assert.match(md, /Choose all that apply\./);
  assert.match(md, / {2}````\n {2}run `npm test`\n {2}```\n {2}````/);
  const front = readFront(md);
  assert.equal(front.form_id, "f-1");
  assert.equal(front.position, "2 of 3");
});

test("the file name carries the date, a slug and the id", () => {
  assert.equal(fileName(decision()), "2026-11-09-which-storage-should-the-cache-use-dec-abcdefabcdef.md");
});
