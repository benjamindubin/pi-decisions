// This session's open questions, for a display the person reads somewhere else, such as a phone app, and the answers
// they give there. A display follows them over Pi's event bus without importing this package.
//
//   decision-forms-request  ->  decision-forms                { schema, sessionId, forms }
//   when the open forms change  decision-forms                the whole list again
//   decision-form-answer    ->  decision-form-answer-result   { schema, formId, ok, reason? }
//
// The answer must be the person's own: a display sends only what they chose or typed on it. No tool of the agent's
// reaches these events. Pi runs event handlers synchronously, so each reply arrives before the sender's emit returns.

import { describedWithChanges } from "./changes.mjs";
import { fitsCustom, LIMITS } from "./question.mjs";

const DISPLAY_EVENTS = Object.freeze({
  formsRequest: "decision-forms-request",
  forms: "decision-forms",
  answer: "decision-form-answer",
  result: "decision-form-answer-result",
});
const FORMS_REQUEST_SCHEMA = "decision-forms-request.v1";
const FORM_ANSWER_SCHEMA = "decision-form-answer.v1";

/**
 * A form as a display gets it: what the panel shows, and the ids an answer names.
 * @param {Form} form
 */
const shown = (form) => ({
  id: form.id,
  context: form.context,
  project: form.project,
  questions: form.questions.map((q) => ({
    id: q.id,
    header: q.header,
    text: q.text,
    options: q.options.map((o) => ({ label: o.label, description: describedWithChanges(o), preview: o.preview })),
    recommended: [...q.recommended],
    multiSelect: q.multiSelect,
  })),
});

/**
 * Sends the open forms, in the order asked. A display that fails never stops a question or its answer.
 * @param {Bus} bus
 * @param {string | null} sessionId
 * @param {Form[]} forms
 */
export function sendForms(bus, sessionId, forms) {
  try {
    bus.emit(DISPLAY_EVENTS.forms, { schema: "decision-forms.v1", sessionId, forms: forms.map(shown) });
  } catch {
    // the display's own fault; the question stays in the panel
  }
}

/** Why an answer to a form that is not open is refused: answered first somewhere else, closed, or never asked. */
const NOT_OPEN = "the question is no longer open";

/**
 * A display's answer in the shape the panel gives, or the reason it is refused. As on the panel, a question left out or
 * left blank stays unanswered, and at least one has to be answered. Labels match exactly.
 * @param {Form} form
 * @param {Record<string, any>} given
 * @returns {{ ok: true, result: DisplayResult } | { ok: false, reason: string }}
 */
function checkAnswer(form, given) {
  const answeredOn = typeof given.answeredOn === "string" ? given.answeredOn.trim() : "";
  if (!answeredOn) return refused("answeredOn must name the display");
  if (!Array.isArray(given.answers)) return refused("answers must be a list");
  /** @type {Map<string, any>} */
  const byQuestion = new Map();
  for (const one of given.answers) {
    if (!form.questions.some((q) => q.id === one?.questionId))
      return refused("an answer's question is not in the form");
    if (byQuestion.has(one.questionId)) return refused("a question is answered twice");
    byQuestion.set(one.questionId, one);
  }
  /** @type {import("./card.mjs").Answer[]} */
  const answers = [];
  for (const q of form.questions) {
    const { selected = [], typed: words = "" } = byQuestion.get(q.id) ?? {};
    if (!Array.isArray(selected)) return refused("selected must be a list of option labels");
    if (typeof words !== "string") return refused("typed must be text");
    if (!fitsCustom(words)) return refused(`a typed answer is longer than ${LIMITS.customBytes / 1024} KiB`);
    const labels = q.options.map((o) => o.label);
    const unknown = selected.findIndex((label) => !labels.includes(label));
    if (unknown >= 0) return refused(`${JSON.stringify(selected[unknown])} is not one of the options`);
    // The panel keeps the options' own order, each once, with the typed words last.
    const typed = words.trim();
    const all = [...labels.filter((label) => selected.includes(label)), ...(typed ? [typed] : [])];
    if (!q.multiSelect && all.length > 1) return refused("a single-choice question takes one answer");
    const kind = all.length === 0 ? "none" : typed ? "typed" : "option";
    answers.push({ questionId: q.id, kind, answer: q.multiSelect && all.length ? all : (all[0] ?? null), note: "" });
  }
  if (answers.every((a) => a.kind === "none")) return refused("no question is answered");
  return { ok: true, result: { kind: "submitted", answers, source: { answered_on: answeredOn } } };
}

const refused = (/** @type {string} */ reason) => ({ ok: /** @type {const} */ (false), reason });

/**
 * Listens for displays. `send` sends the list, `form` is an open form, and `answer` ends it with a checked answer: false
 * when something else ended it first. An instance Pi has shut down stays silent, so its successor alone replies.
 * @param {Bus} bus
 * @param {{ alive: () => boolean, send: () => void, form: (formId: string) => Form | undefined,
 *   answer: (formId: string, result: DisplayResult) => boolean }} session
 */
export function listenToDisplays(bus, session) {
  bus.on(DISPLAY_EVENTS.formsRequest, (data) => {
    if (/** @type {any} */ (data)?.schema === FORMS_REQUEST_SCHEMA) session.send();
  });
  bus.on(DISPLAY_EVENTS.answer, (data) => {
    if (!session.alive()) return;
    const given = /** @type {Record<string, any>} */ (data && typeof data === "object" ? data : {});
    const outcome = answerForm(session, given);
    bus.emit(DISPLAY_EVENTS.result, {
      schema: "decision-form-answer-result.v1",
      formId: given.formId ?? null,
      ok: outcome.ok,
      ...(outcome.ok ? {} : { reason: outcome.reason }),
    });
  });
}

/**
 * @param {Parameters<typeof listenToDisplays>[1]} session
 * @param {Record<string, any>} given
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
function answerForm(session, given) {
  if (given.schema !== FORM_ANSWER_SCHEMA) return refused(`unsupported schema ${String(given.schema)}`);
  const form = session.form(given.formId);
  if (!form) return refused(NOT_OPEN);
  const checked = checkAnswer(form, given);
  if (!checked.ok) return checked;
  return session.answer(form.id, checked.result) ? { ok: true } : refused(NOT_OPEN);
}

/**
 * @typedef {import("./question.mjs").Form} Form
 * @typedef {{ kind: "submitted", answers: import("./card.mjs").Answer[], source: Record<string, string> }} DisplayResult
 * @typedef {{ on: (channel: string, handler: (data: unknown) => void) => () => void,
 *   emit: (channel: string, data: unknown) => void }} Bus
 */
