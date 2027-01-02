// Checks a form before it is shown: one to four questions, each with two to four options, a recommended option, and
// the size limits below. Nothing that looks like an answer may come with it, so a model cannot answer its own question.
// Limits count Unicode code points, except the preview, custom answer and note, which count UTF-8 bytes.
import { createHash, randomBytes } from "node:crypto";
import { checkChanges } from "./changes.mjs";

export const LIMITS = Object.freeze({
  minQuestions: 1,
  maxQuestions: 4,
  minOptions: 2,
  maxOptions: 4,
  question: 500,
  label: 200,
  description: 500,
  header: 12,
  previewBytes: 8 * 1024,
  customBytes: 4 * 1024,
  noteBytes: 2 * 1024,
});

/** Field names that would carry an answer. A request that has any of them, at any level, is refused, and so is a request
 * nested more than 8 levels deep. */
export const ANSWER_FIELDS = Object.freeze([
  "answer",
  "answers",
  "selection",
  "selected",
  "choice",
  "response",
  "reply",
]);

const points = (/** @type {string} */ text) => [...text].length;
const bytes = (/** @type {string} */ text) => Buffer.byteLength(text, "utf8");
const text = (/** @type {any} */ value) => (typeof value === "string" ? value.trim() : "");
/** A tab's label, cut to fit with an ellipsis. The form shows the question whole, so a long label never refuses it. */
const shortened = (/** @type {string} */ label, /** @type {number} */ limit) =>
  points(label) > limit
    ? `${[...label]
        .slice(0, limit - 1)
        .join("")
        .trimEnd()}…`
    : label;

/**
 * The form in the shape the panel and the records use, or the reason it is refused. Accepts `questions` (a list) or,
 * for one question, the question's fields at the top level.
 * @param {Record<string, any>} input
 * @param {Partial<Record<keyof typeof LIMITS, number>>} [limits]
 * @returns {{ ok: true, form: Form } | { ok: false, reason: string }}
 */
export function checkForm(input, limits = LIMITS) {
  const lim = { ...LIMITS, ...limits };
  if (!input || typeof input !== "object") return { ok: false, reason: "the request is not an object" };
  const list = Array.isArray(input.questions) ? input.questions : [input];
  const answerField = findAnswerField(input);
  if (answerField) return { ok: false, reason: `a question cannot carry an answer (field "${answerField}")` };
  if (list.length < lim.minQuestions || list.length > lim.maxQuestions)
    return { ok: false, reason: `ask ${lim.minQuestions} to ${lim.maxQuestions} questions` };
  const project = text(input.project) || null;
  const vault = text(input.vault) || null;
  const work = text(input.work) || null;
  /** @type {Question[]} */
  const questions = [];
  for (const [n, item] of list.entries()) {
    const where = list.length > 1 ? `question ${n + 1}: ` : "";
    const checked = checkOne(item, lim, project);
    if (!checked.ok) return { ok: false, reason: `${where}${checked.reason}` };
    if (questions.some((q) => q.id === checked.question.id))
      return { ok: false, reason: `${where}the same question appears twice` };
    questions.push(checked.question);
  }
  // The call or request that asked is matched exactly as sent, never trimmed, so two ids that differ only in spaces
  // are two questions.
  const callId = typeof input.callId === "string" && input.callId.trim() ? input.callId : null;
  return {
    ok: true,
    form: {
      id: formId(callId),
      callId,
      questions,
      context: text(input.context),
      project,
      vault,
      work,
      entryId: null,
      from: text(input.from) || "model",
    },
  };
}

/**
 * @returns {{ ok: true, question: Question } | { ok: false, reason: string }}
 * @param {any} item
 * @param {any} limits
 * @param {any} project
 */
function checkOne(item, limits, project) {
  if (!item || typeof item !== "object") return { ok: false, reason: "the question is not an object" };
  const question = text(item.question);
  if (!question) return { ok: false, reason: "the question is empty" };
  const maxQuestion = limits.question ?? LIMITS.question;
  if (points(question) > maxQuestion)
    return {
      ok: false,
      reason: `the question is longer than ${maxQuestion} characters. Put background detail in context or change maxQuestionLength in the settings`,
    };
  const header = shortened(text(item.header), limits.header);
  if (!Array.isArray(item.options)) return { ok: false, reason: "options must be a list" };
  if (item.options.length < limits.minOptions || item.options.length > limits.maxOptions)
    return { ok: false, reason: `give ${limits.minOptions} to ${limits.maxOptions} options` };
  /** @type {Option[]} */
  const options = [];
  for (const option of item.options) {
    const label = text(option?.label);
    if (!label) return { ok: false, reason: "every option needs a label" };
    if (points(label) > limits.label)
      return { ok: false, reason: `an option label is longer than ${limits.label} characters` };
    if (options.some((o) => o.label === label)) return { ok: false, reason: `the option "${label}" appears twice` };
    const description = text(option.description);
    if (points(description) > limits.description)
      return { ok: false, reason: `an option description is longer than ${limits.description} characters` };
    const preview = typeof option.preview === "string" ? option.preview.replace(/\s+$/, "") : "";
    if (bytes(preview) > limits.previewBytes)
      return { ok: false, reason: `an option preview is larger than ${limits.previewBytes / 1024} KiB` };
    const linked = checkChanges(option.changes);
    if (!linked.ok) return { ok: false, reason: `the option "${label}": ${linked.reason}` };
    const { changes } = linked;
    options.push({ label, description, preview, ...(changes.length ? { changes } : {}) });
  }
  const multiSelect = item.multiSelect === true;
  const recommended = Array.isArray(item.recommended)
    ? item.recommended.map(text).filter(Boolean)
    : [text(item.recommended)].filter(Boolean);
  if (recommended.length === 0) return { ok: false, reason: "name the recommended option" };
  if (!multiSelect && recommended.length > 1)
    return { ok: false, reason: "recommend one option for a single-choice question" };
  if (!recommended.every((/** @type {any} */ r) => options.some((o) => o.label === r)))
    return { ok: false, reason: "the recommended option must be one of the options" };
  return {
    ok: true,
    question: { id: questionKey(project, question), header, text: question, options, recommended, multiSelect },
  };
}

/**
 * @param {any} item
 * @param {number} [depth]
 * @returns {string | undefined}
 */
function findAnswerField(item, depth = 0) {
  if (!item || typeof item !== "object") return undefined;
  if (depth > 8) return "a value nested more than 8 levels deep";
  if (Array.isArray(item)) {
    for (const value of item) {
      const found = findAnswerField(value, depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  const own = ANSWER_FIELDS.find((name) => name in item);
  if (own) return own;
  for (const value of Object.values(item)) {
    const found = findAnswerField(value, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/** Whether a custom answer or a note is within its byte limit. */
export const fitsCustom = (/** @type {any} */ value, limits = LIMITS) => bytes(value) <= limits.customBytes;
export const fitsNote = (/** @type {any} */ value, limits = LIMITS) => bytes(value) <= limits.noteBytes;

/**
 * The same text with case, spacing and closing punctuation ignored, so a repeat is recognized.
 * @param {any} value
 */
export function normalize(value) {
  return value
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[\s?.!:;]+$/, "")
    .trim();
}

/**
 * A question's content id: the same project and the same normalized text give the same id. It names the question in
 * records, and its revisions count re-asks; it never decides whether a question is shown.
 * @param {any} project
 * @param {any} question
 */
export function questionKey(project, question) {
  const digest = createHash("sha256")
    .update(`${project ?? ""}\n${normalize(question)}`)
    .digest("hex");
  return `q-${digest.slice(0, 16)}`;
}

/**
 * A form's id, from the call that asked it: a tool call's id in Pi, or a request id on the event bus. A repeat of the
 * same call is the same form; any other call is a new form, whatever its words. With no call identity the form is new.
 * @param {string | null} callId
 */
function formId(callId) {
  if (!callId) return `f-${randomBytes(8).toString("hex")}`;
  return `f-${createHash("sha256").update(callId).digest("hex").slice(0, 16)}`;
}

/**
 * @typedef {{ label: string, description: string, preview: string, changes?: import("./changes.mjs").Change[] }} Option
 * @typedef {{ id: string, header: string, text: string, options: Option[], recommended: string[], multiSelect: boolean,
 *   revision?: number }} Question
 * @typedef {{ id: string, callId: string | null, questions: Question[], context: string, project: string | null,
 *   vault: string | null, work: string | null, entryId: string | null, from: string, settleBySession?: true }} Form
 */
