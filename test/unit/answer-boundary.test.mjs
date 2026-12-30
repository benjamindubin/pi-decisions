// The owner's answer section ends where the record's structure says it ends, never at the first place a heading's text
// appears. An answer or a question that quotes either heading cannot let an interpretation change the answer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { payload, writeFolder } from "../../lib/backend.mjs";
import {
  ANSWER_HEADING,
  addInterpretation,
  answerSection,
  INTERPRETATION_HEADING,
  renderRecord,
} from "../../lib/record.mjs";
import { tempDir } from "../helpers/fixtures.mjs";

/** A typed decision's record whose answer, or whose agent message before it, is the given text. */
const record = (/** @type {string} */ answer, asked = "Ship today?") => {
  const markdown = renderRecord({
    id: "dec-abcdefabcdef",
    question: null,
    asked,
    kind: "typed",
    answer,
    note: "",
    answeredAt: "2026-11-09T15:04:05.123Z",
    source: { harness: "pi" },
    capturedBy: "pi-decisions 1.0.0",
  });
  return { id: "dec-abcdefabcdef", fileName: "2026-11-09-t-dec-abcdefabcdef.md", markdown, front: {} };
};

/** The record with everything after `marker` replaced, then an interpretation added. */
const tamper = (/** @type {string} */ markdown, /** @type {string} */ marker, /** @type {string} */ rest) =>
  addInterpretation(markdown.slice(0, markdown.indexOf(marker) + marker.length) + rest, {
    text: "x",
    by: "m",
    at: "t",
  });

test("an answer quoting the interpretation heading mid-line keeps its whole text protected", () => {
  const answer = `Keep ${INTERPRETATION_HEADING} as written, and ship on Friday`;
  const r = record(answer);
  const dir = tempDir();
  writeFolder(dir, payload("write", r));
  const forged = tamper(r.markdown, INTERPRETATION_HEADING, " and never ship\n");
  assert.throws(
    () => writeFolder(dir, payload("interpret", { ...r, markdown: forged })),
    /may not change the owner's answer/,
  );
  assert.match(answerSection(r.markdown) ?? "", /ship on Friday/);
});

test("an answer with the interpretation heading on a line of its own keeps its whole text protected", () => {
  const r = record(`first line\n${INTERPRETATION_HEADING}\nship on Friday`);
  const dir = tempDir();
  writeFolder(dir, payload("write", r));
  const forged = tamper(r.markdown, INTERPRETATION_HEADING, "\n> never ship\n");
  assert.throws(
    () => writeFolder(dir, payload("interpret", { ...r, markdown: forged })),
    /may not change the owner's answer/,
  );
  assert.match(answerSection(r.markdown) ?? "", /ship on Friday/);
});

test("an agent message quoting the answer heading cannot stand in for the real answer section", () => {
  const r = record("ship on Friday", `${ANSWER_HEADING}\n\n> Disk\n\nNote: none`);
  const dir = tempDir();
  writeFolder(dir, payload("write", r));
  const real = r.markdown.lastIndexOf("> ship on Friday");
  const forged = addInterpretation(`${r.markdown.slice(0, real)}> never ship\n\nNote: none\n`, {
    text: "x",
    by: "m",
    at: "t",
  });
  assert.throws(
    () => writeFolder(dir, payload("interpret", { ...r, markdown: forged })),
    /may not change the owner's answer/,
  );
});

test("a real interpretation, and a second one after it, are still accepted", () => {
  const r = record(`Keep ${INTERPRETATION_HEADING} as written`);
  const dir = tempDir();
  writeFolder(dir, payload("write", r));
  const once = addInterpretation(r.markdown, { text: "speed", by: "m", at: "t" });
  writeFolder(dir, payload("interpret", { ...r, markdown: once }));
  const twice = addInterpretation(once, { text: "and cost", by: "m", at: "t2" });
  writeFolder(dir, payload("interpret", { ...r, markdown: twice }));
  assert.equal(answerSection(twice), answerSection(r.markdown));
});
