// A decision record as Markdown. The owner's answer is written only from what was captured from the owner. An
// interpretation, written by an agent, goes in its own section that names who wrote it, and never changes the answer.
//
// Front matter is one `key: value` line per field, with every value written as JSON: a string, a number, null, or a
// list of those, never an object. Those are valid YAML, so any YAML reader reads the same values, including readers
// that take no nested collections, and a title with a colon, a quote or a leading dash cannot break the block.
import { createHash, randomBytes } from "node:crypto";
import { changeLine, pickedChanges } from "./changes.mjs";
import { msg } from "./messages.mjs";

export const SCHEMA = "pi-decisions.record.v1";
export const ANSWER_HEADING = "## Owner's answer (verbatim, captured)";
export const INTERPRETATION_HEADING = "## Interpretation (agent-written, not the owner's words)";
const FIELDS = [
  "schema",
  "decision_id",
  "date",
  "project",
  "vault",
  "work",
  "question_id",
  "question_revision",
  "form_id",
  "position",
  "answer_kind",
  "answered_at",
  "affects",
  "captured_by",
];

export const newDecisionId = () => `dec-${randomBytes(6).toString("hex")}`;
export const sha256 = (/** @type {string} */ text) => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * The record's Markdown.
 * @param {Decision} decision
 */
export function renderRecord(decision) {
  const meta = {
    schema: SCHEMA,
    decision_id: decision.id,
    date: recordDate(decision.answeredAt),
    project: decision.project ?? null,
    vault: decision.vault ?? null,
    work: decision.work ?? null,
    question_id: decision.question?.id ?? null,
    question_revision: decision.question ? (decision.question.revision ?? 1) : null,
    form_id: decision.formId ?? null,
    position: decision.position ?? null,
    answer_kind: decision.kind,
    answered_at: decision.answeredAt,
    affects: decision.work ? [decision.work] : [],
    captured_by: decision.capturedBy,
  };
  // Where the answer came from, one flat field per part: front matter readers that take only scalars and lists of
  // scalars read every field.
  const source = Object.entries(decision.source ?? {})
    .filter(([key]) => /^[a-z_]+$/.test(key))
    .map(([key, value]) => `source_${key}: ${JSON.stringify(value === undefined ? null : value)}`);
  const front = [
    ...FIELDS.map((key) => `${key}: ${JSON.stringify(/** @type {Record<string, unknown>} */ (meta)[key])}`),
    ...links(decision),
    ...source,
  ].join("\n");
  const title = oneLine(decision.question?.text ?? decision.title ?? "A decision typed by the owner");
  const lines = ["---", front, "---", "", `# ${title}`, "", "## Question", ""];
  const q = decision.question;
  if (q) {
    if (q.header) lines.push(`**${continued(q.header)}**`, "");
    lines.push(quote(q.text), "");
    if (decision.context) lines.push(quote(decision.context), "");
    if (q.multiSelect) lines.push("Choose all that apply.", "");
    for (const option of q.options) {
      const mark = q.recommended.includes(option.label) ? " (recommended)" : "";
      const description = option.description ? `: ${continued(option.description)}` : "";
      lines.push(`- **${continued(option.label)}**${mark}${description}`);
      for (const change of option.changes ?? []) lines.push(`  - ${continued(changeLine(change))}`);
      if (option.preview) lines.push("", "  Preview:", "", ...fence(option.preview).map((l) => `  ${l}`), "");
    }
  } else if (decision.asked) {
    lines.push("The agent's message just before the owner's answer, verbatim:", "", quote(decision.asked));
  } else {
    lines.push("No question was asked. The owner typed this decision.");
  }
  const said = Array.isArray(decision.answer)
    ? decision.answer.map((a) => `- ${a}`).join("\n")
    : (decision.answer ?? "");
  lines.push("", ANSWER_HEADING, "", quote(said), "");
  // The note is stored without trailing whitespace, and an empty or whitespace-only note as "none", so the record ends
  // in bytes an interpretation added later keeps exactly.
  const note = String(decision.note ?? "").replace(/\s+$/, "");
  lines.push(`Note: ${continued(note || "none")}`, "");
  return lines.join("\n");
}

/**
 * The front matter lines for the older decisions that the picked option changes: none without a link. `amends` and
 * `amends_no_longer_valid` have the same order.
 * @param {Decision} decision
 */
function links(decision) {
  const changes = pickedChanges(decision.question, decision);
  const whole = changes.filter((c) => c.extent === "whole");
  const part = changes.filter((c) => c.extent === "part");
  const ids = (/** @type {typeof changes} */ some) => JSON.stringify(some.map((c) => c.decision));
  return [
    ...(whole.length ? [`supersedes: ${ids(whole)}`] : []),
    ...(part.length
      ? [`amends: ${ids(part)}`, `amends_no_longer_valid: ${JSON.stringify(part.map((c) => c.noLongerValid))}`]
      : []),
  ];
}

/**
 * Text in a Markdown code fence long enough that no line inside can close it.
 * @param {string} text
 */
function fence(text) {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const mark = "`".repeat(longest + 1);
  return [mark, ...text.split("\n"), mark];
}

/**
 * The text with every line after the first indented by two spaces, so a field that starts on a line of the record's own
 * (an option, a header, the note) can never put a later line at the start of a line, where it could read as a heading.
 * @param {string} text
 */
function continued(text) {
  return String(text).split("\n").join("\n  ");
}

/**
 * Each line of the text as a Markdown quote line, so the words keep their line breaks.
 * @param {string} text
 */
export function quote(text) {
  return text
    .split("\n")
    .map((/** @type {string} */ line) => (line ? `> ${line}` : ">"))
    .join("\n");
}

const oneLine = (/** @type {string} */ text) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 120 ? `${line.slice(0, 117)}...` : line;
};

/**
 * Reads the front matter this module writes.
 * @param {string} markdown
 */
export function readFront(markdown) {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(markdown);
  if (!block) return {};
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const line of block[1].split("\n")) {
    const pair = /^([a-z_]+): (.*)$/.exec(line);
    if (pair) out[pair[1]] = JSON.parse(pair[2]);
  }
  return out;
}

/**
 * The owner's answer section, exactly as written, so a later change can be checked against it, or null when the record
 * has none or more than one place where it could be.
 *
 * The record is walked in its known order from the top: the front matter between two "---" lines, the "# " title, the
 * "## Question" heading, then the answer section. The answer section is a line that is exactly the answer heading, a
 * blank line, the quoted answer (every line starts with ">"), a blank line, and the "Note: " line with any indented
 * continuation lines, followed by the end of the record or an interpretation heading. Every place after the question
 * heading where such a section could start is counted, and only exactly one is accepted.
 *
 * The writer quotes or indents every field that comes from a person, a tool call or a transcript, so a record written
 * by this version always has exactly one. A record written by an earlier version, whose question text and context were
 * not quoted, has more than one when its question quoted another record; it is reported as ambiguous instead of read
 * the wrong way.
 * @param {string} markdown
 */
export function answerSection(markdown) {
  const lines = markdown.split("\n");
  if (lines[0] !== "---") return null;
  const frontEnd = lines.indexOf("---", 1);
  if (frontEnd < 0) return null;
  let i = frontEnd + 1;
  const skipBlank = () => {
    while (lines[i] === "") i += 1;
  };
  skipBlank();
  if (!lines[i]?.startsWith("# ")) return null;
  i += 1;
  skipBlank();
  if (lines[i] !== "## Question") return null;
  /** @type {string[]} */
  const found = [];
  for (let k = i + 1; k < lines.length; k += 1) {
    if (lines[k] !== ANSWER_HEADING || lines[k + 1] !== "") continue;
    let m = k + 2;
    while (m < lines.length && lines[m].startsWith(">")) m += 1;
    if (m === k + 2 || lines[m] !== "" || !lines[m + 1]?.startsWith("Note: ")) continue;
    let n = m + 2;
    while (n < lines.length && lines[n].startsWith("  ")) n += 1;
    const after = lines.slice(n).find((line) => line !== "");
    if (after === undefined || after === INTERPRETATION_HEADING) found.push(lines.slice(k, n).join("\n"));
  }
  return found.length === 1 ? found[0] : null;
}

/**
 * Whether `next` is `previous` with one or more interpretations added after it, and nothing else changed: the earlier
 * record, its answer section included, must be kept byte for byte.
 * @param {string} previous
 * @param {string} next
 */
export function onlyAddsInterpretation(previous, next) {
  const kept = answerSection(previous);
  return (
    kept !== null &&
    next.startsWith(`${withoutFinalNewlines(previous)}\n\n${INTERPRETATION_HEADING}\n`) &&
    answerSection(next) === kept
  );
}

/**
 * The record with an interpretation added at the end. The answer section stays byte for byte the same.
 * @param {string} markdown
 * @param {{ text: string, by: string, at: string }} interpretation
 */
export function addInterpretation(markdown, { text, by, at }) {
  const body = `${INTERPRETATION_HEADING}\n\nWritten by ${oneLine(by)} at ${oneLine(at)}.\n\n${quote(text.trim())}\n`;
  return `${withoutFinalNewlines(markdown)}\n\n${body}`;
}

/**
 * The record without the line breaks at its end. Only line breaks go: spaces and tabs at the end are part of the
 * record's bytes, which an interpretation keeps exactly.
 * @param {string} markdown
 */
function withoutFinalNewlines(markdown) {
  return markdown.replace(/\n+$/, "");
}

/** The ids this package gives decisions. */
export const DECISION_ID = /^dec-[0-9a-f]{12}$/;

/**
 * One part of a record's file name: lower-case letters, digits and single hyphens only, so no value can add a path
 * component.
 * @param {unknown} value
 */
export function namePart(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * The day of a timestamp for the person, such as "2026-11-09": the day it was on this computer, or the date as written
 * when the timestamp has no time with a zone. Null when it does not start with a real date.
 * @param {unknown} answeredAt
 */
export function recordDate(answeredAt) {
  const m = typeof answeredAt === "string" ? /^(\d{4})-(\d{2})-(\d{2})(T|$)/.exec(answeredAt) : null;
  if (!m) return null;
  const [year, month, date] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // A Date rolls an impossible date over (February 31 becomes March 3), so the date it lands on must be the one
  // written.
  const landed = new Date(0);
  landed.setUTCFullYear(year, month - 1, date);
  const real = landed.getUTCFullYear() === year && landed.getUTCMonth() === month - 1 && landed.getUTCDate() === date;
  if (!real) return null;
  // World time (UTC) can already have the next day while it is evening for the person.
  const time = /T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(m.input) ? new Date(m.input) : null;
  const day = time && localDay(time);
  return day ?? `${m[1]}-${m[2]}-${m[3]}`;
}

/** The day of a moment on this computer, or null when a date cannot write it. @param {Date} time */
function localDay(time) {
  const parts = [time.getFullYear(), time.getMonth() + 1, time.getDate()].map((part) => String(part).padStart(2, "0"));
  const day = parts.join("-");
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

/**
 * A file name for the record: the day of the answer, a short slug of the title, and the id. The date, title and id can come
 * from a transcript, a tool call or a session entry, so each goes through namePart or a strict pattern: a timestamp
 * that does not start with a real date gives "undated", and an id this package did not make is refused.
 * @param {any} decision
 */
export function fileName(decision) {
  if (typeof decision.id !== "string" || !DECISION_ID.test(decision.id))
    throw new Error(msg("backend", "badId", { id: String(JSON.stringify(decision.id)) }));
  const date = recordDate(decision.answeredAt) ?? "undated";
  const slug = namePart(decision.question?.text ?? decision.title ?? "typed decision")
    .slice(0, 48)
    .replace(/-$/, "");
  return `${date}-${slug || "decision"}-${decision.id}.md`;
}

/**
 * @typedef {import("./question.mjs").Question} Question
 * @typedef {{ id: string, question: Question | null, asked?: string | null, title?: string, context?: string,
 *   project?: string | null, vault?: string | null, work?: string | null, formId?: string | null, position?: string | null,
 *   kind: "option" | "typed" | "volunteered", answer: string | string[], note: string, answeredAt: string,
 *   source: Record<string, string | null>, capturedBy: string }} Decision
 */
