// The lifecycle of every judgment of a message the person typed in Pi, from the moment it is typed until its record's
// save ends. extensions/decisions.ts hands this module Pi's events and four callbacks and decides nothing about a
// judgment itself.
//
// A message is known by the random id its pending session entry carries (JUDGE_ENTRY, state "pending"); its outcome
// entry carries the same id, and so does the record the Desk files for a yes (`source_judge_id`). Judgments and saves
// are kept on globalThis under a shared symbol, so they outlive a reload: the instance that starts next takes over
// what the last one left, and a quit, from whichever instance is current, waits for all of them.
//
// What crosses a reload is plain data and plain functions only. Pi loads the extension again at a reload, and a module
// loaded again makes new classes, so nothing kept on globalThis may depend on which class made it (no private members
// reached from another instance, no instanceof). A judgment reaches its instance through
// `deliver`, a plain function that instance installs when it starts or takes over the judgment. Change KEY whenever
// the registry's shape changes.
//
// States of one message:
//   pending   a pending entry in the session with no outcome, and nothing in the registry
//   running   in the registry, its decision model still judging
//   ready     in the registry with its verdict, not yet recorded in the session
//   recorded  in the session as ended: its outcome entry, or for a yes the Desk's answer entry for its record
//   saving    a yes whose record the Desk is saving; the save is in the set a quit waits for
//   saved     the save ended with its receipt in the session
//   failed    the save ended without one, after the Desk's retries; the failure is in the session, `/decisions retry`
//             files it again, and so does the next start (the Desk's recover)
//
// Transitions, one rule each. "Its instance" is the instance that typed the message or took it over last.
//   T1  typed, with a decision model that can judge, whether or not it answers: the pending entry, naming that model,
//       then running. When the session cannot keep the pending entry, the message is not judged.
//   T2  typed, no decision model that can judge (none set, settings not valid, or a model Pi cannot use): nothing is
//       kept; a model Pi cannot use is told once per session.
//   T3  start, whatever the settings, a pending message running: taken over; it keeps the model that started it.
//   T4  start, whatever the settings, a pending message ready: recorded at once (T7), naming the model that judged it.
//   T5  start with a decision model that can judge, a pending message not in the registry: running, by the model set
//       now.
//   T6  start with no decision model that can judge, a pending message not in the registry: it stays pending.
//   T7  verdict while its instance is current: recorded. A yes is handed to the Desk first; when the handover fails, the
//       judgment stays ready and the next start of its session records it. Once handed over, it leaves the registry and
//       its outcome entry follows; the Desk's answer entry alone already marks it recorded, so a failed outcome entry
//       leaves nothing ready and files nothing twice. A no or an unreachable model gets its outcome entry, and an
//       unreachable model is told once per session; when that entry fails, the judgment stays ready, and the next start
//       of its session records it.
//   T8  verdict while its instance is not current (a reload under way, another session open): ready. It is recorded
//       when its session starts again in this Pi (T4), or stopped by a quit (T10).
//   T9  quit: waits up to quitWaitMs until no judgment is running and no save is in the set, saves that start during
//       the wait included; a verdict in that time follows T7 or T8. With nothing in the registry and no save, it does
//       not wait.
//   T10 the quit's wait ends, everything ended or quitWaitMs passed: every judgment still in the registry, running or
//       ready, is stopped and leaves it, so its message is pending and the next start of its session judges it again;
//       a save still running is left, and the next start files its record again (the Desk's recover).
//   T11 save ends: saved, or failed; either way it leaves the set a quit waits for.
//   T12 start after a quit: T5 or T6, with nothing in the registry. Every save the start begins, a record filed again
//       included, joins the set a quit waits for.
//   A recorded, saved or failed message is never judged again: a start judges only messages with no outcome, and a
//   stopped judgment ("aborted") records nothing.

import { randomBytes } from "node:crypto";
import { ANSWER_ENTRY, JUDGE_ENTRY } from "./desk.mjs";
import { judge } from "./judge.mjs";
import { after } from "./long-timer.mjs";
import { readFront } from "./record.mjs";
import { noneJudged, unreachable } from "./replies.mjs";

const KEY = Symbol.for("pi-decisions.judgments.v3");

/**
 * @typedef {{ id: string, text: string, asked: string | null }} Message
 * @typedef {{ outcome: "file" | "skip", probability: number } | { outcome: "unreachable", error: string }
 *   | { outcome: "aborted" }} Verdict
 * @typedef {{ message: Message, model: string, controller: AbortController, verdict: Verdict | null,
 *   done: Promise<void>, deliver: () => void }} Judgment  `model` is fixed when the judgment starts; `done` ends when
 *   the verdict has been handled; `deliver` hands the verdict to its instance
 * @typedef {{ classify: import("./judge.mjs").Classify | null, label?: string, problem?: string, cutoff: number }}
 *   Settings  the decision model as this instance's settings give it; `classify` is null when none can judge, and
 *   `problem` says why a decision model set cannot be used
 */

/** @returns {{ judgments: Map<string, Judgment>, saving: Set<Promise<unknown>> }} */
function registry() {
  const g = /** @type {any} */ (globalThis);
  g[KEY] ??= { judgments: new Map(), saving: new Set() };
  return g[KEY];
}

/**
 * Where a message's judgment is in the registry: "running", "ready", or undefined when it is not there.
 * @param {string} id
 */
export function phase(id) {
  const found = registry().judgments.get(id);
  if (!found) return undefined;
  return found.verdict ? "ready" : "running";
}

/**
 * The messages typed in this session whose judgment has not ended: a pending entry with neither an outcome entry nor
 * a record the Desk holds for it.
 * @param {readonly any[]} entries
 * @returns {Map<string, Message>}
 */
function pendingMessages(entries) {
  /** @type {Map<string, Message>} */
  const pending = new Map();
  for (const entry of entries) {
    if (entry?.type !== "custom") continue;
    const data = entry.data;
    if (entry.customType === JUDGE_ENTRY) {
      if (data?.id && data.state === "pending" && typeof data.text === "string")
        pending.set(data.id, { id: data.id, text: data.text, asked: data.asked ?? null });
      else if (data?.id) pending.delete(data.id);
    } else if (entry.customType === ANSWER_ENTRY) {
      for (const decision of data?.decisions ?? []) {
        const id = readFront(String(decision?.record?.markdown ?? "")).source_judge_id;
        if (typeof id === "string") pending.delete(id);
      }
    }
  }
  return pending;
}

/** One extension instance's side of the lifecycle. */
export class Judgments {
  /**
   * @param {{
   *   append: (data: object) => void,
   *   tell: (kind: string, text: string) => void,
   *   file: (message: Message, verdict: { probability: number }, model: string) => void,
   *   current: () => boolean,
   * }} io  `append` adds a JUDGE_ENTRY to the session, `tell` gives a notice once per session by its kind, `file`
   *   submits a judged record to the Desk, `current` says whether this instance is still Pi's
   */
  constructor(io) {
    this.io = io;
    /** @type {Settings} */
    this.settings = { classify: null, cutoff: 1 };
  }

  /**
   * A session starts or reloads with these settings (T3 to T6, T12).
   * @param {readonly any[]} entries  the session's entries
   * @param {Settings} settings
   */
  start(entries, settings) {
    this.settings = settings;
    const { judgments } = registry();
    for (const message of pendingMessages(entries).values()) {
      const found = judgments.get(message.id);
      if (found) {
        found.deliver = this.#deliverer(found);
        if (found.verdict) found.deliver();
      } else if (settings.classify) this.#begin(message);
    }
  }

  /**
   * The person typed a message that can be judged (T1, T2).
   * @param {string} text
   * @param {string | null} asked  the question it answers: the assistant's last text, or null
   */
  typed(text, asked) {
    const { classify, label, problem } = this.settings;
    if (!classify) {
      if (problem) this.#tell("classifier", noneJudged(problem));
      return;
    }
    const message = { id: randomBytes(8).toString("hex"), text, asked };
    try {
      this.io.append({ ...message, model: modelName(label), state: "pending" });
    } catch {
      return;
    }
    this.#begin(message);
  }

  /**
   * A save started for any record, which a quit waits for until it ends, saved or failed (T11).
   * @param {Promise<unknown>} saving
   */
  track(saving) {
    const { saving: all } = registry();
    const kept = saving.catch(() => {});
    all.add(kept);
    kept.finally(() => all.delete(kept));
  }

  /**
   * Pi quits (T9, T10). Returns undefined when nothing is in the registry and no save is running, so the quit goes on
   * at once; otherwise a promise that ends when everything has ended or `ms` has passed, whichever comes first.
   * @param {number} ms  quitWaitMs
   * @returns {Promise<void> | undefined}
   */
  quit(ms) {
    const { judgments, saving } = registry();
    if (judgments.size === 0 && saving.size === 0) return undefined;
    let callOff = () => {};
    let over = false;
    const limit = new Promise((resolve) => {
      callOff = after(() => resolve(undefined), ms);
    });
    // Until the set is empty: a save that ends can start another, as an interpretation waiting on its record's save.
    const all = async () => {
      while (!over) {
        await Promise.all([...judgments.values()].map((j) => j.done));
        await new Promise((resolve) => setImmediate(resolve));
        if (saving.size === 0) return;
        await Promise.all([...saving]);
      }
    };
    return Promise.race([all(), limit]).then(() => {
      over = true;
      callOff();
      for (const j of judgments.values()) j.controller.abort();
      judgments.clear();
    });
  }

  /**
   * Starts judging a message with the decision model set now (T1, T5).
   * @param {Message} message
   */
  #begin(message) {
    const { classify, cutoff, label } = this.settings;
    if (!classify) return;
    const controller = new AbortController();
    /** @type {Judgment} */
    const found = {
      message,
      model: modelName(label),
      controller,
      verdict: null,
      done: Promise.resolve(),
      deliver: () => {},
    };
    found.deliver = this.#deliverer(found);
    const { judgments } = registry();
    judgments.set(message.id, found);
    // Runs in whichever module instance started the judgment, so it reaches the current one only through `deliver`.
    found.done = judge({
      message: message.text,
      assistantBefore: message.asked,
      classify,
      cutoff,
      signal: controller.signal,
    }).then((verdict) => {
      // Stopped by a quit (T10): it has left the registry already, and its pending entry stays.
      if (verdict.outcome === "aborted" || judgments.get(message.id) !== found) return;
      found.verdict = verdict;
      try {
        found.deliver();
      } catch {
        // it stays ready (T7)
      }
    });
  }

  /**
   * The plain function a judgment reaches this instance through: it records the verdict while this instance is
   * current, and otherwise leaves it ready (T7, T8).
   * @param {Judgment} found
   */
  #deliverer(found) {
    return () => {
      if (this.io.current()) this.#record(found);
    };
  }

  /**
   * Records a verdict once, through this instance (T4, T7). For a yes, a failed handover to the Desk leaves it ready;
   * after the handover it leaves the registry, and a failed outcome entry changes nothing, since the Desk's answer entry
   * marks it recorded. For a no or an unreachable model, a failed outcome entry leaves it ready.
   * @param {Judgment} found
   */
  #record(found) {
    const { message, model } = found;
    const verdict = /** @type {Exclude<Verdict, { outcome: "aborted" }>} */ (found.verdict);
    const { judgments } = registry();
    if (judgments.get(message.id) !== found) return;
    if (verdict.outcome === "file") {
      try {
        this.io.file(message, verdict, model);
      } catch {
        return;
      }
      judgments.delete(message.id);
      try {
        this.io.append({ id: message.id, ...verdict });
      } catch {
        // the Desk's answer entry marks it recorded
      }
      return;
    }
    try {
      this.io.append({ id: message.id, ...verdict });
    } catch {
      return;
    }
    judgments.delete(message.id);
    if (verdict.outcome === "unreachable") this.#tell("unreachable", unreachable(verdict.error));
  }

  /**
   * A notice once per session; one the session cannot keep is not given.
   * @param {string} kind
   * @param {string} text
   */
  #tell(kind, text) {
    try {
      this.io.tell(kind, text);
    } catch {
      // nothing more to do
    }
  }
}

/**
 * The decision model as a record names it.
 * @param {string | undefined} label
 */
const modelName = (label) => label ?? "a decision model";
