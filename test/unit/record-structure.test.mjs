// A record's structure is unambiguous whatever its text fields hold. No field can write a line that reads as a heading
// or a part of a section: multi-line question text, context and interpretations are quoted, and option, header and note
// continuation lines are indented. The reader walks the record's sections in their known order from the top, and
// counts every place an answer section could start: anything but exactly one is refused as ambiguous. Generated records
// put every heading and marker of the format, and a whole earlier record, on their own lines in every text field.
import assert from "node:assert/strict";
import { test } from "node:test";
import { payload, writeFolder } from "../../lib/backend.mjs";
import {
  ANSWER_HEADING,
  addInterpretation,
  answerSection,
  INTERPRETATION_HEADING,
  onlyAddsInterpretation,
  quote,
  renderRecord,
} from "../../lib/record.mjs";
import { tempDir } from "../helpers/fixtures.mjs";

const base = {
  id: "dec-abcdefabcdef",
  project: "example",
  note: "",
  answeredAt: "2026-11-09T15:04:05.123Z",
  source: { harness: "pi" },
  capturedBy: "pi-decisions 1.0.0",
};
/** @param {string} text  @param {any} [extra] */
const q = (text, extra = {}) => ({
  id: "q-abcdefabcdefabcd",
  header: "",
  text,
  options: [
    { label: "Memory", description: "fast", preview: "" },
    { label: "Disk", description: "", preview: "" },
  ],
  recommended: ["Memory"],
  multiSelect: false,
  ...extra,
});
const EARLIER = addInterpretation(renderRecord({ ...base, question: q("Old?"), kind: "option", answer: "Disk" }), {
  text: "speed",
  by: "m",
  at: "t",
});

/** The answer section the writer must produce for this answer and note. */
function expectedSection(/** @type {string | string[]} */ answer, /** @type {string} */ note) {
  const said = Array.isArray(answer) ? answer.map((a) => `- ${a}`).join("\n") : answer;
  // The writer stores a note without trailing whitespace, and an empty or whitespace-only note as "none".
  const [first, ...rest] = (note.replace(/\s+$/, "") || "none").split("\n");
  return [ANSWER_HEADING, "", quote(said), "", `Note: ${first}`, ...rest.map((l) => `  ${l}`)].join("\n");
}

/** Every byte of the answer's quoted lines can be changed, and each change must be refused. */
function assertAnswerLocked(/** @type {string} */ md, /** @type {string} */ label) {
  const section = answerSection(md);
  assert.ok(section, `${label}: no answer section`);
  const at = md.lastIndexOf(section);
  const quoted = section.indexOf("\n>");
  for (const offset of [quoted + 2, section.indexOf("\nNote: ") + 7]) {
    const i = at + offset;
    const changed = md.slice(0, i) + (md[i] === "x" ? "y" : "x") + md.slice(i + 1);
    const forged = addInterpretation(changed, { text: "x", by: "m", at: "t" });
    assert.equal(onlyAddsInterpretation(md, forged), false, `${label}: a change at ${i} passed`);
  }
}

test("a context quoting an earlier interpreted record cannot stand in for the answer", () => {
  const md = renderRecord({
    ...base,
    question: q("Which storage?"),
    context: `Last time:\n${EARLIER}`,
    kind: "option",
    answer: "Memory",
  });
  assert.equal(answerSection(md), expectedSection("Memory", ""));
  assertAnswerLocked(md, "reviewer");
  const dir = tempDir();
  const r = { id: base.id, fileName: "2026-11-09-t-dec-abcdefabcdef.md", markdown: md, front: {} };
  writeFolder(dir, payload("write", r));
  const real = md.lastIndexOf("> Memory");
  const forged = addInterpretation(`${md.slice(0, real)}> Disk\n\nNote: none\n`, { text: "x", by: "m", at: "t" });
  assert.throws(
    () => writeFolder(dir, payload("interpret", { ...r, markdown: forged })),
    /may not change the owner's answer/,
  );
  const real2 = addInterpretation(md, { text: "speed", by: "m", at: "t" });
  writeFolder(dir, payload("interpret", { ...r, markdown: real2 }));
});

// ---- generated records

/** A small deterministic random source, so a failure reproduces. */
function random(/** @type {number} */ seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
const MARKERS = [
  "---",
  "# A title",
  "## Question",
  ANSWER_HEADING,
  INTERPRETATION_HEADING,
  "",
  "> quoted",
  ">",
  "Note: none",
  "Note: ",
  "Written by m at t.",
  "```",
  "- **Memory** (recommended): fast",
  "  indented",
  "No question was asked. The owner typed this decision.",
  EARLIER,
];
/** Text with markers and an earlier record on lines of their own, between ordinary words. */
const ENDINGS = ["", "\n", "\n\n\n", "   ", "\t\t", " \t\n "];
const BLANK = [" ", "\t", "\n", " \t \n  ", "\n\n"];
function nasty(/** @type {() => number} */ next, /** @type {string} */ word) {
  if (next() < 0.1) return BLANK[Math.floor(next() * BLANK.length)];
  const parts = [word];
  const count = 1 + Math.floor(next() * 4);
  for (let i = 0; i < count; i += 1) parts.push(MARKERS[Math.floor(next() * MARKERS.length)]);
  parts.push(`${word} end`);
  return parts.join("\n") + ENDINGS[Math.floor(next() * ENDINGS.length)];
}

const RUNS = 600;
test(`${RUNS} generated records with headings in every text field keep exactly their own answer, locked`, () => {
  let interpretations = 0;
  for (let seed = 1; seed <= RUNS; seed += 1) {
    const next = random(seed);
    const typed = next() < 0.4;
    const multi = !typed && next() < 0.3;
    const labels = [nasty(next, "first"), nasty(next, "second"), nasty(next, "third")];
    const question = typed
      ? null
      : q(nasty(next, "question"), {
          header: nasty(next, "h"),
          options: labels.map((label) => ({
            label,
            description: nasty(next, "desc"),
            preview: next() < 0.5 ? nasty(next, "preview") : "",
          })),
          recommended: [labels[0]],
          multiSelect: multi,
        });
    const answer = typed ? nasty(next, "typed") : multi ? [labels[0], labels[2]] : labels[1];
    const note = next() < 0.5 ? nasty(next, "note") : "";
    const md = renderRecord({
      ...base,
      question,
      asked: typed && next() < 0.5 ? nasty(next, "asked") : null,
      title: typed ? nasty(next, "title") : undefined,
      context: typed ? "" : nasty(next, "context"),
      kind: typed ? "typed" : "option",
      answer,
      note,
    });
    const label = `seed ${seed}`;
    assert.equal(answerSection(md), expectedSection(answer, note), label);
    assertAnswerLocked(md, label);
    // Only an appended interpretation passes, however its text, author and time are written.
    const once = addInterpretation(md, { text: nasty(next, "reading"), by: nasty(next, "by"), at: nasty(next, "at") });
    assert.equal(onlyAddsInterpretation(md, once), true, `${label}: one interpretation`);
    assert.equal(answerSection(once), answerSection(md), `${label}: answer after one interpretation`);
    const twice = addInterpretation(once, { text: nasty(next, "again"), by: "m", at: "t" });
    assert.equal(onlyAddsInterpretation(once, twice), true, `${label}: a second interpretation`);
    assertAnswerLocked(twice, `${label} after interpretations`);
    interpretations += 2;
  }
  assert.equal(interpretations, RUNS * 2);
});

// ---- records written by earlier versions, with question text and context unquoted

const OLD_PLAIN =
  '---\nschema: "pi-decisions.record.v1"\ndecision_id: "dec-abcdefabcdef"\ndate: "2026-11-09"\nproject: "example"\nvault: null\nwork: null\nquestion_id: "q-abcdefabcdefabcd"\nquestion_revision: 1\nform_id: null\nposition: null\nanswer_kind: "option"\nanswered_at: "2026-11-09T15:04:05.123Z"\naffects: []\ncaptured_by: "pi-decisions 1.0.0"\nsource_harness: "pi"\n---\n\n# Which storage should the cache use?\n\n## Question\n\nWhich storage should the cache use?\n\nThe cache holds pages.\n\n- **Memory** (recommended): fast\n- **Disk**\n\n## Owner\'s answer (verbatim, captured)\n\n> Memory\n\nNote: none\n';
const OLD_AMBIGUOUS =
  '---\nschema: "pi-decisions.record.v1"\ndecision_id: "dec-abcdefabcdef"\ndate: "2026-11-09"\nproject: "example"\nvault: null\nwork: null\nquestion_id: "q-abcdefabcdefabcd"\nquestion_revision: 1\nform_id: null\nposition: null\nanswer_kind: "option"\nanswered_at: "2026-11-09T15:04:05.123Z"\naffects: []\ncaptured_by: "pi-decisions 1.0.0"\nsource_harness: "pi"\n---\n\n# Which storage?\n\n## Question\n\nWhich storage?\n\nLast time:\n---\nschema: "pi-decisions.record.v1"\ndecision_id: "dec-abcdefabcdef"\ndate: "2026-11-09"\nproject: "example"\nvault: null\nwork: null\nquestion_id: "q-abcdefabcdefabcd"\nquestion_revision: 1\nform_id: null\nposition: null\nanswer_kind: "option"\nanswered_at: "2026-11-09T15:04:05.123Z"\naffects: []\ncaptured_by: "pi-decisions 1.0.0"\nsource_harness: "pi"\n---\n\n# Old?\n\n## Question\n\nOld?\n\n- **Memory** (recommended): fast\n- **Disk**\n\n## Owner\'s answer (verbatim, captured)\n\n> Disk\n\nNote: none\n\n## Interpretation (agent-written, not the owner\'s words)\n\nWritten by m at t.\n\nspeed\n\n\n- **Memory** (recommended): fast\n- **Disk**\n\n## Owner\'s answer (verbatim, captured)\n\n> Memory\n\nNote: none\n';

test("an earlier version's record with ordinary text still reads, and takes an interpretation", () => {
  assert.equal(answerSection(OLD_PLAIN), expectedSection("Memory", ""));
  const later = addInterpretation(OLD_PLAIN, { text: "speed", by: "m", at: "t" });
  assert.equal(onlyAddsInterpretation(OLD_PLAIN, later), true);
});

test("an earlier version's record whose question quotes another record is reported as ambiguous and left alone", () => {
  assert.equal(answerSection(OLD_AMBIGUOUS), null);
  const dir = tempDir();
  const r = { id: base.id, fileName: "2026-11-09-t-dec-abcdefabcdef.md", markdown: OLD_AMBIGUOUS, front: {} };
  writeFolder(dir, payload("write", r));
  const later = addInterpretation(OLD_AMBIGUOUS, { text: "speed", by: "m", at: "t" });
  assert.throws(
    () => writeFolder(dir, payload("interpret", { ...r, markdown: later })),
    /answer section cannot be told apart/,
  );
});

test("a record whose every text field holds every heading, marker and an earlier record keeps its own answer", () => {
  const all = (/** @type {string} */ word) => [word, ...MARKERS, `${word} end`].join("\n");
  const labels = [all("first"), all("second")];
  for (const typed of [false, true]) {
    const answer = typed ? all("typed") : labels[1];
    const md = renderRecord({
      ...base,
      question: typed
        ? null
        : q(all("question"), {
            header: all("h"),
            options: labels.map((label) => ({ label, description: all("desc"), preview: all("preview") })),
            recommended: [labels[0]],
          }),
      asked: typed ? all("asked") : null,
      title: all("title"),
      context: typed ? "" : all("context"),
      kind: typed ? "typed" : "option",
      answer,
      note: all("note"),
    });
    assert.equal(answerSection(md), expectedSection(answer, all("note")), typed ? "typed" : "option");
    assertAnswerLocked(md, typed ? "typed" : "option");
    const later = addInterpretation(md, { text: all("reading"), by: all("by"), at: all("at") });
    assert.equal(onlyAddsInterpretation(md, later), true);
    assertAnswerLocked(later, "after an interpretation");
  }
});

for (const note of ["keep\n", "keep\n\n", "keep  ", "keep\t", "   ", "\t\n", "a\n  \nb  \n"]) {
  test(`a note of ${JSON.stringify(note)} is stored without trailing whitespace and survives interpretations`, () => {
    const md = renderRecord({ ...base, question: q("Which?"), kind: "option", answer: "Memory", note });
    assert.equal(answerSection(md), expectedSection("Memory", note));
    const once = addInterpretation(md, { text: "speed", by: "m", at: "t" });
    assert.equal(onlyAddsInterpretation(md, once), true);
    assert.equal(answerSection(once), answerSection(md));
    assert.ok(once.startsWith(md.replace(/\n+$/, "")), "the record before the interpretation is kept byte for byte");
  });
}

test("an earlier version's record whose note ends with spaces or tabs takes an interpretation, byte for byte", () => {
  for (const tail of ["keep  ", "keep\t", "   "]) {
    const old = OLD_PLAIN.replace("Note: none\n", `Note: ${tail}\n`);
    const before = answerSection(old);
    assert.ok(before?.endsWith(`Note: ${tail}`), JSON.stringify(tail));
    const once = addInterpretation(old, { text: "speed", by: "m", at: "t" });
    assert.equal(onlyAddsInterpretation(old, once), true, JSON.stringify(tail));
    assert.equal(answerSection(once), before, JSON.stringify(tail));
    const dir = tempDir();
    const r = { id: base.id, fileName: "2026-11-09-t-dec-abcdefabcdef.md", markdown: old, front: {} };
    writeFolder(dir, payload("write", r));
    writeFolder(dir, payload("interpret", { ...r, markdown: once }));
  }
});

test("an interpretation keeps the record byte for byte up to its final line breaks, which become one blank line", () => {
  for (const ending of ["\n", "\n\n", "\n\n\n"]) {
    const old = OLD_PLAIN.replace(/\n+$/, ending);
    const once = addInterpretation(old, { text: "speed", by: "m", at: "t" });
    const kept = OLD_PLAIN.replace(/\n+$/, "");
    assert.equal(once.slice(0, kept.length), kept, JSON.stringify(ending));
    assert.equal(
      once.slice(kept.length, kept.length + 2 + INTERPRETATION_HEADING.length),
      `\n\n${INTERPRETATION_HEADING}`,
    );
    assert.equal(onlyAddsInterpretation(old, once), true, JSON.stringify(ending));
    assert.equal(answerSection(once), answerSection(old), JSON.stringify(ending));
  }
  // A version that changes a byte before the final line breaks is refused, even only a space.
  const changed = addInterpretation(OLD_PLAIN.replace("Note: none", "Note: none "), { text: "x", by: "m", at: "t" });
  assert.equal(onlyAddsInterpretation(OLD_PLAIN, changed), false);
});
