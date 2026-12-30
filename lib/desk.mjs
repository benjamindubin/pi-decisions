// The question forms of one Pi session: which are open, which wait their turn, which were answered, and the filing of
// each answer. It knows nothing about the terminal: `show` draws a form and resolves with what the person did.
//
// One form shows at a time. Forms are matched by the call that asked them, never by their words: a repeat of the same
// call while it is open returns the open form, and after the answer returns the recorded answers. The same words from
// another call are a new form, shown in turn, and each of its questions is that question's next revision. When the person submits, the answers are recorded in the session at once and filing
// starts, one record per answered question; delivery to whoever asked never waits for filing.
import { FilingError, file, payload, savedState } from "./backend.mjs";
import { msg } from "./messages.mjs";
import { fileName, newDecisionId, readFront, renderRecord, sha256 } from "./record.mjs";

export const ANSWER_ENTRY = "pi-decisions-answer";
export const FILED_ENTRY = "pi-decisions-filed";
/** A model's question shown and not yet answered, so a later instance can show it again. */
export const OPEN_ENTRY = "pi-decisions-open";
/** The asking agent closed this form without an owner answer. */
export const SETTLED_ENTRY = "pi-decisions-settled";
/** What a closure's `by` holds when `pi-decisions close` wrote it from outside the session. */
export const BY_COMMAND = "command";
/**
 * A question brought back with /question after its panel ended: `{ formId, indexes }` when its panel opens again, and
 * `{ formId, ended: true }` when that panel ends without being set aside. One whose last record has not ended is still
 * open, so a later instance shows it again.
 */
export const REOPEN_ENTRY = "pi-decisions-reopen";
/** Where a panel was left when it was set aside or Pi stopped, so a later instance brings it back the same. */
export const PANEL_ENTRY = "pi-decisions-panel";
/** A message to the model kept until the model reads it, so a reload or restart sends it again if it never did. */
export const OUTBOX_ENTRY = "pi-decisions-outbox";
/** A revision of a record, such as one with an interpretation added, so a later instance files and builds on it. */
export const REVISION_ENTRY = "pi-decisions-revision";
/**
 * The decision model's judgment of a message the person typed: `{ id, text, asked, model, state: "pending" }` when the
 * message is typed, `{ id, outcome, probability?, error? }` when the judgment ends, and `{ told: kind }` when a
 * notice about the judge was shown, so a later instance neither judges a message twice nor tells a notice twice.
 */
export const JUDGE_ENTRY = "pi-decisions-judge";
/** A record moved aside with /decisions remove N: `{ id, location }`, its new place. */
export const REMOVED_ENTRY = "pi-decisions-removed";
/** How long to wait before each retry of a failed save. */
const RETRY_DELAYS_MS = Object.freeze([2_000, 8_000]);

/**
 * The delays before each retry of a failed save: PI_DECISIONS_RETRY_DELAYS_MS (milliseconds, comma-separated), which is
 * for tests only, or else `RETRY_DELAYS_MS`. Pi's Desk and the Claude Code hook read them here.
 * @param {Record<string, string | undefined>} env
 * @returns {readonly number[]}
 */
export function retryDelaysFrom(env) {
  const raw = env.PI_DECISIONS_RETRY_DELAYS_MS;
  if (!raw) return RETRY_DELAYS_MS;
  const delays = raw.split(",").map((part) => Number(part.trim()));
  return delays.every((d) => Number.isFinite(d) && d >= 0) ? delays : RETRY_DELAYS_MS;
}

export class Desk {
  /**
   * @param {{
   *   show: (form: Form, waiting: () => number, turn: Turn) => Promise<FormResult>,
   *   append: (customType: string, data: unknown) => void,
   *   backend: () => import("./backend.mjs").Backend,
   *   cwd: () => string,
   *   source: () => Record<string, string | null>,
   *   version: string,
   *   now?: () => Date,
   *   newId?: () => string,
   *   onFiled?: (item: Answered, decision: Filed) => void,
   *   retryDelaysMs?: readonly number[],
   *   alive?: () => boolean,
   *   onStageable?: (folder: string, location: string, reasons: import("./backend.mjs").Stageable) => void,
   *   onSaving?: (saving: Promise<unknown>) => void,
   *   onOpen?: () => void,
   * }} io
   */
  constructor(io) {
    this.io = io;
    /** @type {Map<string, { form: Form, done: Promise<Answered> }>} open forms by form id */
    this.open = new Map();
    /** @type {Map<string, Answered>} answered forms by form id */
    this.answered = new Map();
    /** @type {Map<string, Filed>} each decision by its id */
    this.byDecision = new Map();
    /** Whether a panel has the screen. */
    this.running = false;
    /** @type {{ formId: string, start: () => void }[]} the panels waiting for the screen, in order */
    this.line = [];
    /** @type {Map<string, () => void>} forms whose next wait goes to the front, with what to call then, by form id */
    this.goesNext = new Map();
    /** @type {Map<string, () => void>} panels waiting for their turn, by form id */
    this.waitingTurns = new Map();
    /** @type {Map<string, FormResult>} answers given elsewhere to forms waiting for their turn, by form id */
    this.early = new Map();
    /** @type {Map<string, Form>} every form asked in this session, by form id, in the order they were first asked */
    this.asked = new Map();
    /** @type {Map<string, Settlement>} closed forms by form id */
    this.settled = new Map();
    /** @type {Map<string, { id: string, answer: string | string[] }>} each filed answer, by questionKey(form id, index) */
    this.answers = new Map();
  }

  /**
   * Asks a checked form.
   * @param {Form} form
   * @param {(form: Form) => void} [keep] records a new form before it gets a turn
   * @returns {{ status: "open" | "duplicate", formId: string, done: Promise<Answered> }
   *   | { status: "answered-before", formId: string, answered: Answered }
   *   | { status: "closed", formId: string, settlement: Settlement }}
   */
  ask(form, keep) {
    const settlement = this.settled.get(form.id);
    if (settlement) return { status: "closed", formId: form.id, settlement };
    const before = this.answered.get(form.id);
    if (before) return { status: "answered-before", formId: form.id, answered: before };
    const open = this.open.get(form.id);
    if (open) return { status: "duplicate", formId: form.id, done: open.done };
    for (const question of form.questions) question.revision ??= this.revisionsOf(question.id) + 1;
    keep?.(form);
    /** @type {Promise<Answered>} */
    const done = this.showInTurn(form).then((result) => this.submit(form, result));
    this.open.set(form.id, { form, done });
    if (!this.asked.has(form.id)) this.asked.set(form.id, form);
    this.io.onOpen?.();
    done
      .finally(() => {
        this.open.delete(form.id);
        this.io.onOpen?.();
      })
      .catch(() => {});
    return { status: "open", formId: form.id, done };
  }

  get waiting() {
    return this.waitingTurns.size;
  }

  /**
   * Waits for the panel on screen and those before this one. A cancelled wait ends immediately, and the others keep
   * their order.
   * @param {string} formId
   * @returns {Promise<() => void>}
   */
  waitTurn(formId) {
    return new Promise((resolve) => {
      let has = false;
      const release = () => {
        if (!has) return;
        has = false;
        this.running = false;
        this.nextTurn();
      };
      const place = {
        formId,
        start: () => {
          has = true;
          this.waitingTurns.delete(formId);
          resolve(release);
        },
      };
      this.waitingTurns.set(formId, () => {
        this.line = this.line.filter((p) => p !== place);
        this.waitingTurns.delete(formId);
        resolve(release);
      });
      const inLine = this.goesNext.get(formId);
      this.goesNext.delete(formId);
      if (inLine) this.line.unshift(place);
      else this.line.push(place);
      inLine?.();
      queueMicrotask(() => this.nextTurn());
    });
  }

  /** @private Gives the free screen to the first panel in line. */
  nextTurn() {
    if (this.running) return;
    const next = this.line.shift();
    if (!next) return;
    this.running = true;
    next.start();
  }

  /**
   * The next wait of this form goes to the front of the line, because the person asked for it.
   * @param {string} formId
   * @param {() => void} inLine called once it waits there
   */
  goNext(formId, inLine) {
    this.goesNext.set(formId, inLine);
  }

  /**
   * Ends a form that is waiting for its turn with an answer given elsewhere, so its panel does not open. False when the
   * form is not waiting.
   * @param {string} formId
   * @param {FormResult} result
   */
  answerWaiting(formId, result) {
    const stopWaiting = this.waitingTurns.get(formId);
    if (!stopWaiting) return false;
    this.early.set(formId, result);
    stopWaiting();
    return true;
  }

  /** The answer that ended a form's wait, once. @param {string} formId */
  takeEarly(formId) {
    const result = this.early.get(formId);
    this.early.delete(formId);
    return result;
  }

  /**
   * Shows a form in its turn. The show gets a Turn: `give()` gives the turn up while the form is set aside, so the next
   * panel shows, and `take()` waits for a turn again when it is brought back; it resolves with the form's answer when
   * one given elsewhere ended the wait. The turn ends when the show returns, even when it fails, so a failure in one
   * form never stops the next.
   * @param {Form} form
   * @returns {Promise<FormResult>}
   */
  async showInTurn(form) {
    /** @type {(() => void) | null} */
    let release = await this.waitTurn(form.id);
    /** @type {Turn} */
    const turn = {
      give: () => {
        release?.();
        release = null;
      },
      take: async () => {
        if (!release && !this.settled.has(form.id)) release = await this.waitTurn(form.id);
        return this.takeEarly(form.id);
      },
    };
    try {
      if (this.settled.has(form.id)) return { kind: "closed", answers: [] };
      const early = this.takeEarly(form.id);
      if (early) return early;
      return await this.io.show(form, () => this.waiting, turn);
    } finally {
      turn.give();
    }
  }

  /**
   * Closes the unanswered part of a form this session owns. For its own questions, on-screen and queued panels stay
   * with the person. A package can mark a still-pending form as closable in any state.
   * @param {string} formId
   * @param {string} reference
   * @param {(formId: string) => boolean} isAside
   */
  closeSettled(formId, reference, isAside) {
    const form = this.asked.get(formId);
    const named = reference.trim();
    if (!form || !named) return null;
    const requestId = sessionSettleRequest(form);
    if (requestId) {
      if (!this.open.has(formId) || this.answered.has(formId)) return null;
    } else if (!isAgentForm(form) || (this.open.has(formId) && !isAside(formId))) {
      return null;
    }
    const questions = this.unansweredOf(form).map((i) => form.questions[i].text);
    if (!questions.length) return null;
    /** @type {Settlement} */
    const settlement = { formId, reference: named, questions, ...(requestId ? { requestId } : {}) };
    this.io.append(SETTLED_ENTRY, settlement);
    this.settled.set(formId, settlement);
    this.waitingTurns.get(formId)?.();
    return settlement;
  }

  /** The indexes of a form's questions that can still be answered. @param {Form} form */
  unansweredOf(form) {
    if (this.settled.has(form.id)) return [];
    return form.questions.map((_, i) => i).filter((i) => !this.answers.has(questionKey(form.id, i)));
  }

  /**
   * The forms a person can still answer by command, most recently asked first, each with the indexes of its questions
   * that have no filed answer. A form is left out while its panel is on screen or waits its turn, since it shows on
   * its own. A form another package asked over the event bus counts only while it is set aside: once its panel has
   * closed, nothing waits on the bus for its answer. THE LAST QUESTION is the first of these, answered or not, so a
   * command never falls back to an older question after the last one is answered.
   * @param {(formId: string) => boolean} setAside  whether the form's panel is set aside
   * @returns {{ form: Form, unanswered: number[] }[]}
   */
  answerable(setAside) {
    /** @type {{ form: Form, unanswered: number[] }[]} */
    const out = [];
    for (const form of [...this.asked.values()].reverse()) {
      const open = this.open.has(form.id);
      if (open && !setAside(form.id)) continue;
      if (!open && form.callId?.startsWith("bus:")) continue;
      out.push({ form, unanswered: this.unansweredOf(form) });
    }
    return out;
  }

  /** The last question: the most recent form answerable by command, or null. @param {(formId: string) => boolean} setAside */
  lastQuestion(setAside) {
    return this.answerable(setAside)[0] ?? null;
  }

  /** The forms with a question still unanswered, most recent first. @param {(formId: string) => boolean} setAside */
  waitingQuestions(setAside) {
    return this.answerable(setAside).filter((c) => c.unanswered.length > 0);
  }

  /** The filed answer to a form's question, if any. @param {Form} form @param {number} index */
  answerOf(form, index) {
    return this.answers.get(questionKey(form.id, index)) ?? null;
  }

  /**
   * Files answers to questions of a form whose panel already went away: one typed with /answer, or several given in a
   * panel brought back by /question. `answers` follows `indexes`. A question already answered is never filed again.
   * @param {Form} form
   * @param {number[]} indexes
   * @param {import("./card.mjs").Answer[]} answers
   * @param {Record<string, string | null>} [source] where the answers were given, when not in this terminal
   */
  answerLate(form, indexes, answers, source) {
    const all = form.questions.map((q, i) => {
      const at = indexes.indexOf(i);
      return at >= 0 && answers[at]
        ? answers[at]
        : { questionId: q.id, kind: /** @type {const} */ ("none"), answer: null, note: "" };
    });
    return this.submit(form, { kind: "submitted", answers: all, source }, { only: indexes });
  }

  /**
   * Shows the panel again for a form's unanswered questions. It takes its turn on the screen like any panel, but not
   * behind a form set aside. Resolves with what was filed and which questions it answered; `item` is null when the
   * panel went away again without an answer, or was submitted with none, and the questions stay answerable.
   * @param {Form} form
   * @param {number[]} indexes
   * @returns {Promise<{ item: Answered | null, indexes: number[], answers: import("./card.mjs").Answer[] }>}
   */
  reask(form, indexes) {
    const view = { ...form, questions: indexes.map((i) => form.questions[i]) };
    const done = (async () => {
      const result = await this.showInTurn(view);
      const given = result.kind === "submitted" ? result.answers : [];
      // Only the questions given an answer are filed; one left unanswered on the review page stays answerable.
      const kept = indexes
        .map((index, k) => ({ index, answer: given[k] }))
        .filter((x) => x.answer && x.answer.kind !== "none");
      const answers = kept.map((x) => x.answer);
      const answered = kept.map((x) => x.index);
      const item = answered.length ? this.answerLate(form, answered, answers, result.source) : null;
      return { item, indexes: answered, answers };
    })();
    this.open.set(form.id, { form: view, done: /** @type {any} */ (done) });
    this.io.append(REOPEN_ENTRY, { formId: form.id, indexes });
    this.io.onOpen?.();
    done
      .finally(() => {
        this.open.delete(form.id);
        this.io.onOpen?.();
        this.io.append(REOPEN_ENTRY, { formId: form.id, ended: true });
      })
      .catch(() => {});
    return done;
  }

  /**
   * The questions brought back with /question whose panel had not ended when the session's last instance stopped:
   * set aside, or on screen. Each is the form, asked before, and the indexes of the questions that panel showed that
   * still have no answer on record. A question with an answer on record is never asked again, whatever the reopen
   * records say: it can be answered without its panel's end recorded, by /answer in a session with no terminal, by a
   * late answer after a recover, or by a stop between the answer's record and the end's. A form already open again is
   * left to the panel it has.
   * @param {{ type: string, customType?: string, data?: any }[]} entries
   * @returns {{ form: Form, indexes: number[] }[]}
   */
  reopenedAtStop(entries) {
    /** @type {Map<string, number[] | null>} */
    const last = new Map();
    for (const entry of entries) {
      if (entry.type !== "custom" || entry.customType !== REOPEN_ENTRY || !entry.data?.formId) continue;
      last.set(entry.data.formId, entry.data.ended ? null : (entry.data.indexes ?? []));
    }
    /** @type {{ form: Form, indexes: number[] }[]} */
    const out = [];
    for (const [formId, indexes] of last) {
      const form = this.asked.get(formId);
      if (!form || !indexes || this.open.has(formId)) continue;
      const unanswered = this.unansweredOf(form);
      const left = indexes.filter((i) => unanswered.includes(i));
      if (left.length) out.push({ form, indexes: left });
    }
    return out;
  }

  /**
   * What /answer YOUR WORDS would do now, decided once so /answer and the hint /decisions prints cannot disagree:
   * answer the last question's one unanswered question, or say there is no question, that it is answered, or that its
   * form has several questions left.
   * @param {(formId: string) => boolean} setAside
   * @returns {{ kind: "none" } | { kind: "answered" | "several", last: { form: Form, unanswered: number[] } }
   *   | { kind: "closed", last: { form: Form, unanswered: number[] }, settlement: Settlement }
   *   | { kind: "one", last: { form: Form, unanswered: number[] }, index: number }}
   */
  answerTarget(setAside) {
    const last = this.lastQuestion(setAside);
    if (!last) return { kind: "none" };
    const settlement = this.settled.get(last.form.id);
    if (settlement) return { kind: "closed", last, settlement };
    if (last.unanswered.length === 0) return { kind: "answered", last };
    if (last.unanswered.length > 1) return { kind: "several", last };
    return { kind: "one", last, index: last.unanswered[0] };
  }

  /** How many times a question with this content id was asked in this session, by its highest revision. */
  revisionsOf(/** @type {any} */ questionId) {
    let most = 0;
    for (const form of this.asked.values())
      for (const q of form.questions) if (q.id === questionId) most = Math.max(most, q.revision ?? 1);
    return most;
  }

  /**
   * Records what the person did and starts filing each answered question. Returns without waiting for the filing.
   * @param {Form | null} form  null for a decision typed at the prompt or with /decide
   * @param {FormResult & { typed?: TypedDecision, volunteered?: boolean,
   *   judged?: { model: string, probability: number } }} result
   * @param {{ only?: number[] }} [late]  the questions answered after the form's panel went away
   */
  submit(form, result, { only } = {}) {
    const answeredAt = (this.io.now?.() ?? new Date()).toISOString();
    /** @type {Answered} */
    const item = { form, result, answeredAt, decisions: [], filed: Promise.resolve([]), only };
    if (form && this.settled.has(form.id)) return item;
    if (result.kind === "submitted" && form) {
      form.questions.forEach((question, i) => {
        const answer = result.answers[i];
        if (!answer || answer.kind === "none") return;
        // A question is filed once: an answer to a question already answered is dropped.
        if (this.answers.has(questionKey(form.id, i))) return;
        const decision = this.decide({
          question,
          context: form.context,
          project: form.project,
          vault: form.vault ?? null,
          work: form.work,
          formId: form.id,
          position: form.questions.length > 1 ? `${i + 1} of ${form.questions.length}` : null,
          kind: answer.kind,
          answer: answer.answer,
          note: answer.note,
          answeredAt,
          source: { ...callSource(form), ...(result.source ?? {}) },
        });
        decision.index = i;
        this.answers.set(questionKey(form.id, i), { id: decision.id, answer: answer.answer ?? "" });
        item.decisions.push(decision);
      });
    }
    if (result.typed) {
      const t = result.typed;
      item.decisions.push(
        this.decide({
          question: null,
          asked: t.asked ?? null,
          title: t.title,
          context: "",
          project: t.project ?? null,
          vault: t.vault ?? null,
          work: t.work ?? null,
          formId: null,
          position: null,
          kind: result.volunteered ? "volunteered" : "typed",
          answer: t.answer,
          note: "",
          answeredAt,
          source: result.source,
          judged: result.judged,
        }),
      );
    }
    this.io.append(ANSWER_ENTRY, entryData(item));
    item.filed = Promise.all(item.decisions.map((d) => this.fileDecision(item, d)));
    // A late answer leaves the form's first outcome in place, which a repeat of the same tool call returns.
    if (form && !(only && this.answered.has(form.id))) this.answered.set(form.id, item);
    if (form && !this.asked.has(form.id)) this.asked.set(form.id, form);
    return item;
  }

  /** Builds one decision and its record. */
  decide(/** @type {any} */ d) {
    const id = (this.io.newId ?? newDecisionId)();
    const decision = {
      ...d,
      id,
      note: d.note ?? "",
      source: { ...this.io.source(), ...(d.source ?? {}) },
      capturedBy: `pi-decisions ${this.io.version}`,
    };
    const markdown = renderRecord(decision);
    /** @type {Filed} */
    const filed = {
      id,
      questionId: d.question?.id ?? null,
      record: { id, fileName: fileName(decision), markdown, front: readFront(markdown) },
      filing: null,
    };
    this.byDecision.set(id, filed);
    return filed;
  }

  /**
   * Files one decision and records the receipt, or the failure, in the session. A failed save is recorded at once and
   * tried again after each delay in `retryDelaysMs`; whoever waits on the filing hears once, with the final outcome.
   * Retrying stops when this instance is no longer current; the next instance files the answer again from the session.
   * The save sends the record as it is now: a revision made while it waits belongs to the save that revision asks for.
   * @param {Answered | null} item
   * @param {Filed} decision
   * @param {"write" | "interpret" | "revise"} [op]  "revise" is settled when its turn comes: an interpretation of a
   *   record saved by then, else the whole record
   */
  fileDecision(item, decision, op = "write") {
    const { record } = decision;
    // Saves of one record run one at a time, so a later save never overtakes an earlier one still running.
    decision.inFlight = (decision.inFlight ?? 0) + 1;
    const run = (decision.saving ?? Promise.resolve()).then(() =>
      this.fileOnce(item, decision, op === "revise" ? (decision.saved ? "interpret" : "write") : op, record),
    );
    decision.saving = run.then(
      () => {
        decision.inFlight = (decision.inFlight ?? 1) - 1;
      },
      () => {
        decision.inFlight = (decision.inFlight ?? 1) - 1;
      },
    );
    // Every save, whatever started it (an answer, the decision model, a start filing again, a retry, an
    // interpretation), is handed to the one set a quit waits on.
    this.io.onSaving?.(decision.saving);
    return run;
  }

  /**
   * Whether a decision's record is saved. A save still running is "pending"; otherwise `savedState` in
   * lib/backend.mjs decides from the saved record, as the Claude Code hook does.
   * @param {Filed | undefined} decision
   * @returns {{ state: "saved" | "pending" | "failed" | "missing", location?: string, error?: string }}
   */
  saveState(decision) {
    const filing = decision?.filing;
    if (!decision || (decision.inFlight ?? 0) > 0 || !filing) return { state: "pending" };
    // A failed save has no backend to ask about, and wrong settings may be what made it fail.
    if (filing.ok === false) return { state: "failed", error: filing.error };
    return savedState(filing, filing.backend);
  }

  /**
   * One filing of a decision, after any earlier one has ended.
   * @param {Answered | null} item
   * @param {Filed} decision
   * @param {"write" | "interpret"} op
   * @param {Filed["record"]} record  the revision this save sends, on every attempt
   */
  async fileOnce(item, decision, op, record) {
    const delays = op === "interpret" ? [] : (this.io.retryDelaysMs ?? RETRY_DELAYS_MS);
    decision.op = op;
    // Yield first, so the answer is returned before any disk work starts: the folder backend writes synchronously.
    await new Promise((resolve) => setImmediate(resolve));
    for (let attempt = 1; ; attempt += 1) {
      try {
        const backend = this.io.backend();
        const receipt = await file(payload(op, record), backend, this.io.cwd(), {
          onStageable: this.io.onStageable,
        });
        // The kind of backend that saved it stays with the receipt, so a later change of setting misleads nothing.
        decision.filing = { ok: true, ...receipt, backend: backend.kind };
        decision.saved = true;
        break;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (attempt > delays.length || this.io.alive?.() === false) {
          decision.filing = { ok: false, id: decision.id, error: message, attempts: attempt };
          break;
        }
        try {
          this.io.append(FILED_ENTRY, { ok: false, id: decision.id, error: message, attempt, retrying: true });
        } catch {
          // a replaced session; the retry below still runs while this instance is current
        }
        await new Promise((resolve) => setTimeout(resolve, delays[attempt - 1]));
        // An instance shut down while it waited makes no further attempt; the next one files from the session.
        if (this.io.alive?.() === false) {
          decision.filing = { ok: false, id: decision.id, error: message, attempts: attempt };
          break;
        }
      }
    }
    // Recording the receipt and telling of the outcome are two steps, each with its own outcome: one failing never
    // keeps the other from happening. Recording can fail once Pi has replaced the session; the filing itself stands, and
    // the next instance files an answer with no receipt again, which changes nothing for a record already saved.
    try {
      this.io.append(FILED_ENTRY, decision.filing);
    } catch {
      // the session could not keep the receipt; the outcome is still told below
    }
    try {
      if (item) this.io.onFiled?.(item, decision);
    } catch {
      // nothing more to do here
    }
    return decision.filing;
  }

  /** Files again, under the same ids, every decision of this session whose filing failed. */
  retryFailed() {
    const failed = [...this.byDecision.values()].filter((d) => d.filing && !d.filing.ok && d.record);
    // Each is retried as what failed: a write, or an interpretation that the backend saves over the earlier record.
    return Promise.all(
      // A record never saved has nothing to add an interpretation to, so it is written whole.
      failed.map(async (d) => ({
        decision: d,
        filing: await this.fileDecision(null, d, d.saved && d.op === "interpret" ? "interpret" : "write"),
      })),
    );
  }

  /**
   * Rebuilds the session's answers from its entries and files again every decision with no successful receipt.
   * @param {{ type: string, customType?: string, data?: any }[]} entries
   */
  recover(entries) {
    /** @type {Map<string, Map<string, any>>} each record's receipts, by the SHA-256 of the version saved */
    const saved = new Map();
    /** @type {Map<string, string>} each record's newest revision */
    const newest = new Map();
    for (const entry of entries) {
      if (entry.type !== "custom" || !entry.data) continue;
      if (entry.customType === FILED_ENTRY && entry.data.ok) {
        if (!saved.has(entry.data.id)) saved.set(entry.data.id, new Map());
        saved.get(entry.data.id)?.set(entry.data.sha256, entry.data);
      }
      if (entry.customType === REVISION_ENTRY && typeof entry.data.markdown === "string") {
        newest.set(entry.data.id, entry.data.markdown);
      }
    }
    // The order the forms were asked in: each model question and each bus request is kept in the session when asked.
    for (const entry of entries) {
      const form = entry.type === "custom" && entry.data?.form;
      if (!form?.id || this.asked.has(form.id)) continue;
      if (entry.customType === OPEN_ENTRY || entry.customType === ANSWER_ENTRY) this.asked.set(form.id, form);
    }
    for (const entry of entries) {
      if (entry.type !== "custom" || entry.customType !== SETTLED_ENTRY) continue;
      const { formId, reference, questions, by } = entry.data ?? {};
      const outside = by === BY_COMMAND;
      const form = this.asked.get(formId);
      const requestId = form && sessionSettleRequest(form);
      if (
        form &&
        (outside || requestId || isAgentForm(form)) &&
        typeof reference === "string" &&
        reference.trim() &&
        Array.isArray(questions) &&
        questions.length &&
        questions.every((q) => typeof q === "string") &&
        !this.settled.has(formId)
      )
        this.settled.set(formId, {
          formId,
          reference,
          questions,
          ...(requestId ? { requestId } : {}),
          ...(outside ? { by } : {}),
        });
    }
    /** @type {Filed[]} */
    const retried = [];
    for (const entry of entries) {
      if (entry.type !== "custom" || entry.customType !== ANSWER_ENTRY || !entry.data) continue;
      const data = entry.data;
      /** @type {Answered} */
      const item = {
        form: data.form ?? null,
        result: data.result,
        answeredAt: data.answeredAt,
        decisions: (data.decisions ?? []).map((/** @type {any} */ d) => {
          const markdown = newest.get(d.id);
          const record = markdown ? { ...d.record, markdown } : d.record;
          // Filed when a receipt saved exactly this version.
          const receipt = record ? saved.get(d.id)?.get(sha256(record.markdown)) : undefined;
          // Some version of the record was saved: a newer revision is added to it; otherwise it is written whole.
          const wasSaved = (saved.get(d.id)?.size ?? 0) > 0;
          return { ...d, record, revised: Boolean(markdown) && wasSaved, saved: wasSaved, filing: receipt ?? null };
        }),
        filed: Promise.resolve([]),
      };
      if (item.form && !(data.only && this.answered.has(item.form.id))) this.answered.set(item.form.id, item);
      for (const d of item.decisions) {
        if (item.form) {
          const index = d.index ?? -1;
          const given = item.result?.answers?.[index]?.answer;
          if (index >= 0) this.answers.set(questionKey(item.form.id, index), { id: d.id, answer: given ?? "" });
        }
        this.byDecision.set(d.id, d);
      }
      const unfiled = item.decisions.filter((d) => !d.filing && d.record);
      item.recovered = true;
      item.filed = Promise.all(unfiled.map((d) => this.fileDecision(item, d, d.revised ? "interpret" : "write")));
      retried.push(...unfiled);
    }
    // A closure from outside can reach the file of a session still showing the form. An answer the person then gives
    // there wins: a form with every question answered is answered, not closed. So does any outcome of a form another
    // package asked, a chat included, since the package was told of it then. `pi-decisions close` leaves those alone too.
    for (const [formId, { by }] of this.settled) {
      if (by !== BY_COMMAND) continue;
      const questions = this.asked.get(formId)?.questions ?? [];
      const heard = this.answered.get(formId)?.form?.callId?.startsWith("bus:");
      if (heard || questions.every((_, i) => this.answers.has(questionKey(formId, i)))) this.settled.delete(formId);
    }
    return retried;
  }

  /** Adds an agent's interpretation to a filed record, leaving the person's answer as it is. */
  async interpret(/** @type {any} */ decisionId, /** @type {string} */ markdown) {
    const decision = this.byDecision.get(decisionId);
    if (!decision) throw new FilingError(msg("files", "noDecision", { id: decisionId }));
    decision.record = { ...decision.record, markdown };
    // Kept in the session first, so a later instance builds on this revision and files it if this save fails.
    this.io.append(REVISION_ENTRY, { id: decisionId, markdown });
    // It waits for any save still running. A record never saved by then has nothing to add to: it is written whole, with
    // the interpretation in it.
    return this.fileDecision(null, decision, "revise");
  }
}

/**
 * Where a form came from: the tool call that asked it in Pi, or the request id on the event bus, and the session
 * entry it was asked from.
 * @param {Form} form
 */
function callSource(form) {
  /** @type {Record<string, string | null>} */
  const out = {};
  if (form.callId?.startsWith("bus:")) out.request_id = form.callId.slice(4);
  else if (form.callId) out.tool_call_id = form.callId;
  if (form.entryId) out.entry_id = form.entryId;
  return out;
}

/** A tool call by this session's agent, not a request from another package. @param {Form} form */
function isAgentForm(form) {
  return form.from === "model" && Boolean(form.callId) && !form.callId?.startsWith("bus:");
}

/** The original request ID when its package opted in. @param {Form} form */
function sessionSettleRequest(form) {
  return form.settleBySession === true && form.callId?.startsWith("bus:") ? form.callId.slice(4) : null;
}

/** The key of one question of one form. @param {string} formId @param {number} index */
const questionKey = (formId, index) => `${formId}#${index}`;

/**
 * @param {any} item
 */
function entryData(item) {
  return {
    form: item.form,
    result: { kind: item.result.kind, answers: item.result.answers ?? [] },
    typed: item.result.typed?.answer ?? null,
    volunteered: Boolean(item.result.volunteered),
    judged: item.result.judged ?? null,
    only: item.only ?? null,
    answeredAt: item.answeredAt,
    decisions: item.decisions.map((/** @type {any} */ d) => ({
      id: d.id,
      questionId: d.questionId,
      index: d.index ?? null,
      record: d.record,
    })),
  };
}

/**
 * @typedef {{ formId: string, reference: string, questions: string[], requestId?: string, by?: string }} Settlement
 * @typedef {{ give: () => void, take: () => Promise<FormResult | undefined> }} Turn
 * @typedef {import("./question.mjs").Form} Form
 * @typedef {import("./card.mjs").FormResult & { source?: Record<string, string | null> }} FormResult
 * @typedef {{ answer: string, title?: string, project?: string | null, vault?: string | null, work?: string | null,
 *   asked?: string | null }} TypedDecision
 * @typedef {{ id: string, questionId: string | null,
 *   record: { id: string, fileName: string, markdown: string, front: Record<string, unknown> }, filing: any,
 *   revised?: boolean, saved?: boolean, op?: "write" | "interpret", saving?: Promise<void>,
 *   inFlight?: number, index?: number }} Filed
 * @typedef {{ form: Form | null, result: FormResult, answeredAt: string, decisions: Filed[], filed: Promise<any[]>,
 *   repeat?: boolean, recovered?: boolean, only?: number[] }} Answered
 */
