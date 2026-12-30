// Setup's change to Claude Code's user settings: two hook groups that run this checkout's lib/claude-hook.mjs, one for
// UserPromptSubmit and one for Stop. The rule, which each function below keeps:
//
//   1. Setup's install record, written before the file is touched, holds the file's bytes before the change, the bytes
//      setup wrote, and each hook group setup added, exactly as written (`entries`). The record alone identifies
//      setup's hooks. The comment that ends each command names the package for a person; no decision reads it.
//   2. A revert writes back the earlier bytes when the file holds exactly the bytes setup wrote. Otherwise it removes,
//      by text edits that leave every other byte alone, each recorded group still present exactly as recorded. A group
//      no longer present exactly is decided from the record (`entryStates`): confirmed deleted when every group in the
//      file's hooks is accounted for, otherwise unresolved. An unresolved one is left, and what may be it is shown
//      with its event; a deleted one is only reported.
//   3. A revert that left anything it recorded fails, on every path that reverts, and the record stays until a revert
//      finishes clean.

import { homedir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { appendItem, nodeAt, parseSpans, removeAt, removeKey, setKey } from "./json-edit.mjs";
import { msg } from "./messages.mjs";

/** Ends every hook command setup writes, so a person reading the settings can tell whose hook it is. */
export const HOOK_MARK = "# pi-decisions";
/** The hooks setup registers: the Claude Code event and the hook script's action for it. */
export const HOOKS = Object.freeze([
  { event: "UserPromptSubmit", action: "user-prompt-submit" },
  { event: "Stop", action: "stop" },
]);

/** Claude Code's user folder: $CLAUDE_CONFIG_DIR, otherwise ~/.claude. */
export const claudeFolder = (env = process.env) => env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), ".claude");

/** Claude Code's user settings file: $CLAUDE_CONFIG_DIR/settings.json, otherwise ~/.claude/settings.json. */
export function claudeSettingsPath(env = process.env) {
  return join(claudeFolder(env), "settings.json");
}

/** @param {string} text */
const shellQuote = (text) => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * @param {string} nodePath
 * @param {string} script
 * @param {string} action
 */
export function hookCommand(nodePath, script, action) {
  return `${shellQuote(nodePath)} ${shellQuote(script)} ${action} ${HOOK_MARK}`;
}

/**
 * @typedef {{ event: string, group: any }} Entry  one hook group setup added, exactly as written
 * @typedef {{ path: string, hadFile: boolean, before: string | null, written: string | null, entries: Entry[],
 *   hadEvents: string[], hadHooks: boolean }} Change  what setup records before it writes
 */

const bomOf = (/** @type {string} */ text) => (text.startsWith("\uFEFF") ? "\uFEFF" : "");
/** @param {string} text */
const parse = (text) => JSON.parse(text.slice(bomOf(text).length));
const isObject = (/** @type {unknown} */ value) => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The change setup is about to make, to record before writing: the text it will write and each group it adds. Throws,
 * naming the file, when it holds JSON other than an object.
 * @param {string} path
 * @param {string | undefined} text  the file's text, or undefined when there is no file
 * @param {string} nodePath
 * @param {string} script
 * @returns {Change}
 */
export function plannedChange(path, text, nodePath, script) {
  const bom = text === undefined ? "" : bomOf(text);
  let next = text === undefined ? "{\n}\n" : text.slice(bom.length); // two lines, so what is added is indented
  const settings = parse(next);
  if (!isObject(settings)) {
    const kind =
      settings === null
        ? msg("files", "kindNull")
        : Array.isArray(settings)
          ? msg("files", "kindList")
          : msg("files", "kindOther", { type: typeof settings });
    throw new Error(msg("files", "settingsNotObject", { path, kind }));
  }
  const hadHooks = Boolean(settings.hooks && typeof settings.hooks === "object" && !Array.isArray(settings.hooks));
  const hadEvents = HOOKS.map((h) => h.event).filter((event) => Array.isArray(settings.hooks?.[event]));
  /** @type {Entry[]} */
  const entries = HOOKS.map(({ event, action }) => ({
    event,
    group: { hooks: [{ type: "command", command: hookCommand(nodePath, script, action) }] },
  }));
  if (nodeAt(parseSpans(next), ["hooks"])?.type !== "object") next = setKey(next, [], "hooks", {});
  for (const { event, group } of entries) {
    if (nodeAt(parseSpans(next), ["hooks", event])?.type !== "array") next = setKey(next, ["hooks"], event, []);
    next = appendItem(next, ["hooks", event], group);
  }
  return { path, hadFile: text !== undefined, before: text ?? null, written: bom + next, entries, hadEvents, hadHooks };
}

/** Whether a recorded text is that of a settings file: a JSON object. @param {unknown} text */
function holdsSettings(text) {
  try {
    return typeof text === "string" && isObject(parse(text));
  } catch {
    return false;
  }
}

/**
 * The change an install record describes, or null when it is not in the shape setup writes.
 * @param {any} recorded
 * @returns {Change | null}
 */
export function changeOf(recorded) {
  if (!isObject(recorded)) return null;
  const { path, hadFile, before, written, entries, hadEvents, hadHooks } = recorded;
  const whole =
    typeof path === "string" &&
    path !== "" &&
    // The earlier text is there exactly when the file was.
    (hadFile === true ? holdsSettings(before) : hadFile === false && before === null) &&
    (written === null || typeof written === "string") &&
    Array.isArray(entries) &&
    entries.length > 0 &&
    entries.every((e) => typeof e?.event === "string" && isObject(e.group)) &&
    Array.isArray(hadEvents) &&
    hadEvents.every((event) => typeof event === "string") &&
    typeof hadHooks === "boolean";
  return whole ? recorded : null;
}

/** Each event's hook groups in parsed settings, as fresh arrays; anything that is not an array of groups is none. */
const groupsOf = (/** @type {any} */ settings) => {
  /** @type {Record<string, any[]>} */
  const out = {};
  const hooks = settings?.hooks;
  if (hooks && typeof hooks === "object" && !Array.isArray(hooks))
    for (const [event, groups] of Object.entries(hooks)) if (Array.isArray(groups)) out[event] = [...groups];
  return out;
};
/** Takes the first group equal to `group` out of `groups`; true when one was there. */
const takeOut = (/** @type {any[]} */ groups, /** @type {any} */ group) => {
  const index = groups.findIndex((g) => isDeepStrictEqual(g, group));
  if (index >= 0) groups.splice(index, 1);
  return index >= 0;
};
/**
 * @typedef {{ event: string, group: any }} Found  a group in the file now, and the event that holds it
 * @typedef {{ entry: Entry, state: "present" } | { entry: Entry, state: "deleted" }
 *   | { entry: Entry, state: "unresolved", now: Found[] }} EntryState
 */

/**
 * Where each recorded group is now, decided from the record alone (rule 2):
 *   - present: a group in its event equals the recorded group exactly;
 *   - unresolved: it is not present, and some group in any event of the file's hooks is unaccounted for, so it may be
 *     it. A group is accounted for only when it is a recorded group present exactly, or equals a group that same event
 *     held before setup's change (one for one). Nothing else is presumed to be the person's own;
 *   - deleted: it is not present and every group in the file's hooks is accounted for.
 * Only the file's hooks are looked at: a hook rewritten to equal one the event held before, or moved out of the
 * file's hooks, is not recognized.
 * @param {any} settings  the file's settings now
 * @param {Change} change
 * @returns {EntryState[]}
 */
export function entryStates(settings, change) {
  const now = groupsOf(settings);
  const present = change.entries.map((entry) => takeOut(now[entry.event] ?? [], entry.group));
  const earlier = groupsOf(change.before === null ? {} : parse(change.before));
  for (const [event, groups] of Object.entries(earlier)) for (const group of groups) takeOut(now[event] ?? [], group);
  return change.entries.map((entry, i) => {
    if (present[i]) return { entry, state: "present" };
    /** @type {Found[]} */
    const found = [];
    for (const [event, groups] of Object.entries(now)) for (const group of groups) found.push({ event, group });
    return found.length ? { entry, state: "unresolved", now: found } : { entry, state: "deleted" };
  });
}

/**
 * Takes setup's change back out of the file's text, by rule 2 above.
 * @param {string} text  the file's text now
 * @param {Change} change
 * @returns {{ text: string | null, left: { entry: Entry, now: Found[] }[], gone: Entry[] }}  `text` null: delete the file
 */
export function revertText(text, change) {
  if (change.written !== null && text === change.written)
    return { text: change.hadFile ? change.before : null, left: [], gone: [] };
  if (change.before !== null && text === change.before) return { text, left: [], gone: [] };
  const bom = bomOf(text);
  let next = text.slice(bom.length);
  const states = entryStates(parse(next), change);
  for (const { entry, state } of states) {
    if (state !== "present") continue;
    const array = nodeAt(parseSpans(next), ["hooks", entry.event]);
    if (array?.type !== "array") continue;
    const index = array.items.findIndex((item) =>
      isDeepStrictEqual(JSON.parse(next.slice(item.start, item.end)), entry.group),
    );
    if (index >= 0) next = removeAt(next, array, index);
  }
  for (const { event } of HOOKS) {
    const array = nodeAt(parseSpans(next), ["hooks", event]);
    if (array?.type === "array" && array.items.length === 0 && !change.hadEvents.includes(event))
      next = removeKey(next, ["hooks"], event);
  }
  const hooks = nodeAt(parseSpans(next), ["hooks"]);
  if (hooks?.type === "object" && hooks.members.length === 0 && !change.hadHooks) next = removeKey(next, [], "hooks");
  /** @type {{ entry: Entry, now: Found[] }[]} */
  const left = [];
  /** @type {Entry[]} */
  const gone = [];
  for (const s of states) {
    if (s.state === "unresolved") left.push({ entry: s.entry, now: s.now });
    else if (s.state === "deleted") gone.push(s.entry);
  }
  const rest = parse(next);
  if (!change.hadFile && left.length === 0 && isObject(rest) && Object.keys(rest).length === 0)
    return { text: null, left, gone };
  return { text: bom + next, left, gone };
}

/**
 * What --check reports missing: each recorded group not present exactly as recorded.
 * @param {any} settings
 * @param {Change} change
 */
export function hookProblems(settings, change) {
  return entryStates(settings, change)
    .filter((s) => s.state !== "present")
    .map((s) =>
      s.state === "unresolved"
        ? msg("files", "hookChanged", { event: s.entry.event })
        : msg("files", "noHook", { event: s.entry.event }),
    );
}
