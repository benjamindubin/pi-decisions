// The older decisions that an option of a question would change. The agent names them when it asks, the panel shows them
// under their option, and only picking that option writes them into the record of the new decision.
import { msg } from "./messages.mjs";

export const CHANGE_LIMITS = Object.freeze({ count: 8, decision: 200, about: 200, noLongerValid: 300 });

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** Text on one line, so that no part of it can start a line of the record. @param {unknown} value */
const line = (value) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");
const points = (/** @type {string} */ text) => [...text].length;

/** @param {string} date  such as "2026-11-24" */
function isDay(date) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null;
  return day !== null && !Number.isNaN(day.getTime()) && day.toISOString().startsWith(date);
}

/**
 * The links of one option in the shape the panel and the records use, or the reason they are refused.
 * @param {unknown} given
 * @returns {{ ok: true, changes: Change[] } | { ok: false, reason: string }}
 */
export function checkChanges(given) {
  const refused = (/** @type {string} */ reason) => ({ ok: /** @type {const} */ (false), reason });
  if (given === undefined || given === null) return { ok: true, changes: [] };
  if (!Array.isArray(given)) return refused("changes must be a list");
  if (given.length > CHANGE_LIMITS.count)
    return refused(`an option can change at most ${CHANGE_LIMITS.count} decisions`);
  /** @type {Change[]} */
  const changes = [];
  for (const one of given) {
    const decision = line(one?.decision);
    const date = line(one?.date);
    const about = line(one?.about);
    const noLongerValid = line(one?.noLongerValid);
    if (!decision || /\s/.test(decision)) return refused("each entry of changes needs the id of a decision");
    if (!isDay(date)) return refused(`the date of ${decision} in changes must be a day such as 2026-11-24`);
    if (!about) return refused(`say in about what ${decision} decided, in plain words`);
    if (one.extent !== "whole" && one.extent !== "part") return refused("extent in changes must be whole or part");
    if (one.extent === "part" && !noLongerValid)
      return refused(`say in noLongerValid what is no longer valid in ${decision}`);
    if (one.extent === "whole" && noLongerValid)
      return refused(`noLongerValid belongs to a change with the extent part, and ${decision} has whole`);
    for (const [name, text] of Object.entries({ decision, about, noLongerValid })) {
      const limit = CHANGE_LIMITS[/** @type {"decision" | "about" | "noLongerValid"} */ (name)];
      if (points(text) > limit) return refused(`${name} in changes is longer than ${limit} characters`);
    }
    if (changes.some((c) => c.decision === decision)) return refused(`${decision} appears twice in changes`);
    changes.push({ decision, date, about, extent: one.extent, noLongerValid });
  }
  return { ok: true, changes };
}

/**
 * What picking the option does to one older decision, in plain words and without its id.
 * @param {Change} change
 */
export function changeLine({ date: written, about: words, extent, noLongerValid }) {
  const [year, month, day] = written.split("-").map(Number);
  const date = `${MONTHS[month - 1]} ${day}, ${year}`;
  const about = words.replace(/[.\s]+$/, "");
  return extent === "whole"
    ? msg("changes", "whole", { date, about })
    : msg("changes", "part", { date, about, noLongerValid });
}

/**
 * An option's description with a line for each older decision it would change, for whoever shows or reads the option.
 * @param {{ description: string, changes?: Change[] }} option
 */
export function describedWithChanges({ description, changes = [] }) {
  return [...(description ? [description] : []), ...changes.map(changeLine)].join("\n");
}

/**
 * The links that an answer saves: those of the picked options. Typed words save none, also beside picked options,
 * because the words can say something else. An older decision named by two picked options is there once, and as a whole
 * when one of them replaces it.
 * @param {{ options: { label: string, changes?: Change[] }[] } | null | undefined} question
 * @param {{ kind: string, answer: string | string[] | null }} answer
 * @returns {Change[]}
 */
export function pickedChanges(question, { kind, answer }) {
  if (!question || kind !== "option") return [];
  const picked = Array.isArray(answer) ? answer : [answer];
  /** @type {Map<string, Change>} */
  const found = new Map();
  for (const option of question.options.filter((o) => picked.includes(o.label))) {
    for (const change of option.changes ?? []) {
      const before = found.get(change.decision);
      if (!before || change.extent === "whole") found.set(change.decision, change);
      else if (before.extent === "part" && before.noLongerValid !== change.noLongerValid)
        found.set(change.decision, { ...before, noLongerValid: `${before.noLongerValid}; ${change.noLongerValid}` });
    }
  }
  return [...found.values()];
}

/**
 * @typedef {{ decision: string, date: string, about: string, extent: "whole" | "part", noLongerValid: string }} Change
 */
