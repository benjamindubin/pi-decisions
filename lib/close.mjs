// Closes a form of questions from outside its session, for `pi-decisions close`. The question is kept in the session files of
// the session that asked it, so the closure goes there too, as the entry `decision_close` writes. Files no answer and
// changes no line already in a file.
//
// Every saved session that holds the question is closed, since a fork carries a copy of it. A session open in Pi at
// that moment has already read its file: it goes on showing the question until it reloads or starts again, which reads
// every entry of the file whichever branch it is on (`Desk.recover`). An answer the person gives there first wins, and
// so does a chat they choose there about another package's question.
import { randomUUID } from "node:crypto";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { ANSWER_ENTRY, BY_COMMAND, OPEN_ENTRY, SETTLED_ENTRY } from "./desk.mjs";
import { atLineStart, readLines } from "./lines.mjs";

/**
 * Where Pi keeps its sessions: PI_CODING_AGENT_SESSION_DIR, else `sessionDir` in Pi's settings, else the sessions
 * folder in Pi's agent folder.
 * @param {Record<string, string | undefined>} env
 */
export function sessionsFolder(env) {
  const home = env.HOME || homedir();
  const agent = env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent");
  let named = env.PI_CODING_AGENT_SESSION_DIR;
  if (!named) {
    try {
      named = JSON.parse(readFileSync(join(agent, "settings.json"), "utf8")).sessionDir;
    } catch {
      // no settings, or none that can be read: Pi's own folder
    }
  }
  return typeof named === "string" && named ? resolve(named.replace(/^~(?=\/|$)/, home)) : join(agent, "sessions");
}

/**
 * The words of a form's questions that have no filed answer in these entries. Null when the session never asked it or
 * closed it already. A form another package asked over the event bus is closed for good by its first outcome, a chat
 * included, since the package was told of it then.
 * @param {any[]} entries
 * @param {string} formId
 * @returns {string[] | null}
 */
function unanswered(entries, formId) {
  /** @type {import("./question.mjs").Form | null} */
  let form = null;
  const done = new Set();
  for (const entry of entries) {
    if (entry?.type !== "custom" || !entry.data) continue;
    const { customType, data } = entry;
    if (customType === SETTLED_ENTRY && data.formId === formId) return null;
    if (data.form?.id !== formId) continue;
    if (customType === OPEN_ENTRY || customType === ANSWER_ENTRY) form ??= data.form;
    if (customType === ANSWER_ENTRY && data.form.callId?.startsWith("bus:")) return null;
    if (customType === ANSWER_ENTRY) for (const d of data.decisions ?? []) done.add(d.index);
  }
  return form ? form.questions.filter((_, i) => !done.has(i)).map((q) => q.text) : null;
}

/**
 * Closes the unanswered part of a form in every saved session where it is still open.
 * @param {string} folder
 * @param {string} formId
 * @param {string} reference
 * @param {Date} [now]
 * @returns {{ closed: { session: string, file: string, questions: string[] }[], failed: { file: string, error: string }[],
 *   found: boolean }} `failed` names each session file that could not be read or written, and `found` says whether any
 *   session holds the form at all
 */
export function closeEverywhere(folder, formId, reference, now = new Date()) {
  const mark = Buffer.from(JSON.stringify(formId));
  const closed = [];
  const failed = [];
  let found = false;
  for (const name of readdirSync(folder, { recursive: true, encoding: "utf8" }).sort()) {
    if (!name.endsWith(".jsonl")) continue;
    const file = join(folder, name);
    try {
      if (!readFileSync(file).includes(mark)) continue; // session files are large, so most are never parsed
      const entries = readLines(file).entries.map(({ entry }) => entry);
      found ||= entries.some((e) => e?.type === "custom" && e.data?.form?.id === formId);
      const questions = unanswered(entries, formId);
      if (!questions?.length) continue;
      const line = JSON.stringify(closure(entries, { formId, reference, questions, by: BY_COMMAND }, now));
      appendFileSync(file, `${atLineStart(file) ? "" : "\n"}${line}\n`);
      closed.push({ session: entries[0]?.id ?? name, file, questions });
    } catch (error) {
      failed.push({ file, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { closed, failed, found };
}

/** The session entry that closes a form, after the last of these entries. @param {any[]} entries @param {import("./desk.mjs").Settlement} data @param {Date} now */
function closure(entries, data, now) {
  const ids = new Set(entries.map((e) => e?.id));
  let id;
  do id = randomUUID().slice(0, 8);
  while (ids.has(id));
  const last = entries.findLast((e) => e?.type !== "session" && typeof e?.id === "string");
  return {
    type: "custom",
    id,
    parentId: last?.id ?? null,
    timestamp: now.toISOString(),
    customType: SETTLED_ENTRY,
    data,
  };
}
