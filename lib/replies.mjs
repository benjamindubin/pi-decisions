// The sentences Pi and Claude Code both say for the same outcome: `/decisions` and its list, `/decisions retry`,
// `/decisions remove N`, and the notices about the decision model. A few, marked, only Claude Code says. `extensions/decisions.ts`, `lib/judgments.mjs` and
// `lib/claude-hook.mjs` take them from here and hold no copy; `test/unit/replies.test.mjs` fails on a copy.

import { BY_COMMAND } from "./desk.mjs";
import { msg } from "./messages.mjs";

/** What `pi-decisions close` says when every session's copy of the form is done. @param {string} formId */
export const formAlreadyDone = (formId) => msg("replies", "formAlreadyDone", { formId });

/** @param {string} formId @param {string} folder */
export const formNotFound = (formId, folder) => msg("replies", "formNotFound", { folder, formId });

/** @param {string} path @param {string} error */
export const formNotClosed = (path, error) => msg("replies", "formNotClosed", { path, error });

/** What `/decisions retry` says when nothing waits. */
export const NOTHING_TO_RETRY = msg("replies", "nothingToRetry");

/** The sentence that points to `/decisions retry`. */
export const RETRY_HINT = msg("replies", "retryHint");

/** The last line of a `/decisions` list with records the decision model filed. */
export const REMOVE_HINT = msg("replies", "removeHint");

/** @param {string} reference @param {boolean} [packageForm] */
export const closedByAgent = (reference, packageForm = false) =>
  packageForm
    ? msg("replies", "closedBySessionAgent", { reference })
    : msg("replies", "closedByAskingAgent", { reference });

/**
 * How a question kept as closed was closed: by an agent in its session, or with `pi-decisions close` from outside it.
 * @param {import("./desk.mjs").Settlement} settlement
 * @param {string} [reference]  the reference as it can be shown
 */
export const closedHow = (settlement, reference = settlement.reference) =>
  settlement.by === BY_COMMAND
    ? msg("replies", "closedFromOutside", { reference })
    : closedByAgent(reference, Boolean(settlement.requestId));

/**
 * A record `/decisions retry` filed.
 * @param {string} id
 * @param {string} location
 */
export const retriedFiled = (id, location) => msg("replies", "retriedFiled", { id, location });

/**
 * A record `/decisions retry` could not file.
 * @param {string} id
 * @param {string} error
 */
export const stillNotFiled = (id, error) => msg("replies", "stillNotFiled", { id, error });

/**
 * One line of the `/decisions` list.
 * @param {string} id
 * @param {string} where  from `listedWhere`
 * @param {{ n: number, probability: number }} [judged]  its number among the decision model's records, and its
 *   probability
 */
export const listLine = (id, where, judged) =>
  judged
    ? msg("replies", "judgedListLine", {
        n: judged.n,
        probability: Number(judged.probability).toFixed(2),
        id,
        where,
      })
    : msg("replies", "listLine", { id, where });

/**
 * `/decisions remove N` with no such record.
 * @param {number} n
 */
export const noJudgedRecord = (n) =>
  Number.isNaN(n) ? msg("replies", "noJudgedRecord") : msg("replies", "noJudgedRecordNumbered", { n });

/**
 * `/decisions remove N` on a record not saved where it can be moved from.
 * @param {string} id
 * @param {string} state
 */
export const notSavedNotMoved = (id, state) => msg("replies", "notSavedNotMoved", { id, state });

/**
 * `/decisions remove N` on a record a backend script saved.
 * @param {string} id
 * @param {string} location
 */
export const savedByScript = (id, location) => msg("replies", "savedByScript", { id, location });

/** @param {unknown} error */
const text = (error) => (error instanceof Error ? error.message : String(error));

/**
 * `/decisions remove N` whose move failed.
 * @param {unknown} error
 */
export const notMoved = (error) => msg("replies", "notMoved", { error: text(error) });

/**
 * The words for this session's list that could not be updated after an action.
 * @param {unknown} error
 */
export const listNotUpdated = (error) => msg("replies", "listNotUpdated", { error: text(error) });

/**
 * `/decisions remove N` that moved the record, and whether this session's list noted it.
 * @param {string} id
 * @param {string} to
 * @param {unknown} [listError]  the error that kept the list from noting it
 */
export const moved = (id, to, listError) =>
  listError === undefined
    ? msg("replies", "moved", { id, to })
    : msg("replies", "movedStillListed", { id, to, listNotUpdated: listNotUpdated(listError) });

/**
 * The notice for a decision model that cannot judge with the settings as they are.
 * @param {string} problem
 */
export const noneJudged = (problem) => msg("replies", "noneJudged", { problem });

/**
 * Lines of one of this session's list files that could not be read, told once per session per file. Claude Code only:
 * Pi keeps its lists in the session.
 * @param {number} count
 * @param {string} path
 */
export const unreadableLines = (count, path) =>
  count === 1 ? msg("replies", "unreadableLine", { count, path }) : msg("replies", "unreadableLines", { count, path });

/**
 * The notice for a decision model that did not answer.
 * @param {string} reason
 */
export const unreachable = (reason) => msg("replies", "unreachable", { reason });

/**
 * The notice for a settings file that still names a decision model: nothing is judged, and how to stop the notice.
 * @param {string} path
 */
export const notJudged = (path) => msg("replies", "notJudged", { path });
