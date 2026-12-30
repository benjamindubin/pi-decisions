#!/usr/bin/env node
// Install, check, reconfigure or uninstall pi-decisions. Safe to run more than once.
//
//   script/setup                  install, asking only what the person has not answered yet. Without a terminal,
//                                 the defaults apply (./decisions in the working folder), and setup says so
//   script/setup --check          change nothing, and report what is missing
//   script/setup --reconfigure    ask setup's questions again
//   script/setup --answers FILE   take the answers from a JSON file instead of asking
//   script/setup --uninstall      remove what setup installed (add --keep-settings to keep config.json)
//   script/setup --claude-code    add the Claude Code hooks and command files without asking
//   script/setup --restore-claude-code   take back only what setup added to Claude Code
//   script/setup --forget-claude-code    drop setup's record of the Claude Code hooks and command files, changing none
//   script/setup --help           print these options and change nothing (-h is the same)
//
// Setup installs the Pi package from this folder, links the pi-decisions command into ~/.local/bin, and saves where
// decision records go. It records what it installed in install.json, its working state under XDG_STATE_HOME, so
// uninstall removes only that. Decision records are never deleted.
//
// Claude Code is another application, so its settings change only with the person's yes (the second question, asked
// only when Claude Code is found and its hooks are not in place yet; without a terminal the answer is no). Setup then
// adds two hook groups to Claude Code's user settings file (lib/claude-settings.mjs), keeps the file's earlier text in
// install.json, and the revert gives that text back byte for byte when nothing else changed since. Under the same yes it
// adds a command file for each command to Claude Code's commands folder (lib/claude-commands.mjs states the rule), and
// the revert removes each one setup recorded writing that still holds the text setup wrote. A yes covers the command
// files its question named; a file it did not name is asked about again, and without a terminal it is not added.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { isLink, landing, writeFileAtomic } from "../lib/atomic.mjs";
import { claudeCommandsFolder, commandFiles } from "../lib/claude-commands.mjs";
import {
  changeOf,
  claudeSettingsPath,
  entryStates,
  HOOKS,
  hookProblems,
  plannedChange,
  revertText,
} from "../lib/claude-settings.mjs";
import { backendFrom, configPath, loadConfig, removeConfig, saveConfig, secretsPath } from "../lib/config.mjs";
import { classifierFor } from "../lib/judge.mjs";
import { msg } from "../lib/messages.mjs";
import { privateFolder } from "../lib/private.mjs";
import { findProgram, programEnv } from "../lib/programs.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const say = (line = "") => console.log(line);
/** The folder the person ran setup in: script/setup starts this program in the checkout, and passes theirs. */
const startedIn = process.env.PI_DECISIONS_SETUP_FROM || process.cwd();

/** The usage `--help` prints, one line for each flag setup knows. */
const USAGE = msg("setup", "usage").split("\n");
const FLAGS = USAGE.slice(1).flatMap((line) =>
  line
    .trim()
    .split(/\s{2,}/)[0]
    .split(", ")
    .map((flag) => flag.split(" ")[0]),
);

class Stop extends Error {}
let listError = "";
const unreadable = () => msg("setup", "packageListUnread", { error: listError });

const run = (/** @type {string} */ command, /** @type {string[]} */ list) => {
  const r = spawnSync(findProgram(command) ?? command, list, { encoding: "utf8", env: programEnv() });
  return { ok: r.status === 0, out: r.stdout ?? "", err: (r.stderr ?? "").trim() || (r.error?.message ?? "") };
};
const piInstalled = () => run("pi", ["--version"]).ok;
/** The line `pi list` prints for an npm install of this package, with or without a version. */
const NPM_INSTALL = /^ {2}npm:pi-decisions(@\S+)?( \(filtered\))?$/;
/**
 * Whether Pi lists this checkout, or this package from npm: true, false, or null when `pi list` failed and the answer
 * is unknown. Unknown is never read as "not installed".
 * @returns {boolean | null}
 */
const piListed = (path = repo) => {
  const list = run("pi", ["list"]);
  if (!list.ok) {
    listError = list.err || msg("setup", "piListFailed");
    return null;
  }
  const lines = stripVTControlCharacters(list.out).split(/\r?\n/);
  return lines.some((line, i) => {
    if (line === `    ${path}`) return true;
    if (path === repo && NPM_INSTALL.test(line)) return true;
    // A resolved path takes precedence over the source, whose name may itself end in " (filtered)".
    if (/^ {4}\S/.test(lines[i + 1] ?? "")) return false;
    return line === `  ${path}` || line === `  ${path} (filtered)`;
  });
};
const oldPackageLeft = (/** @type {string} */ path, /** @type {string} */ err) =>
  msg("setup", "oldPackageLeft", { path, error: err });
const binDir = () => join(process.env.HOME || homedir(), ".local", "bin");
const binLink = () => join(binDir(), "pi-decisions");
/**
 * Setup's record of what it installed: its working state, so under $XDG_STATE_HOME/pi-decisions, else
 * ~/.local/state/pi-decisions, beside nothing the person sets.
 */
const recordPath = () =>
  join(
    process.env.XDG_STATE_HOME && isAbsolute(process.env.XDG_STATE_HOME)
      ? process.env.XDG_STATE_HOME
      : join(process.env.HOME || homedir(), ".local", "state"),
    "pi-decisions",
    "install.json",
  );
/**
 * The object a JSON file of setup's holds, or undefined when there is no file. A file that is there and cannot be read
 * as one stops setup: written over, it would lose the person's settings or the way back for Claude Code.
 * @param {string} path
 * @returns {Record<string, any> | undefined}
 */
function readObject(path) {
  let problem = msg("setup", "notAnObject");
  try {
    const data = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
    if (isObject(data)) return data;
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return undefined;
    problem = /** @type {Error} */ (error).message;
  }
  throw new Stop(msg("setup", "fileUnread", { path, error: problem }));
}
const isObject = (/** @type {unknown} */ value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
/** Setup's record, or {} when there is none. A change to Claude Code recorded in another shape stops setup. */
const readRecord = () => {
  const record = readObject(recordPath()) ?? {};
  if ("claudeCode" in record && !changeOf(record.claudeCode))
    throw new Stop(msg("setup", "fileUnread", { path: recordPath(), error: msg("setup", "recordShape") }));
  return record;
};
const writeRecord = (/** @type {any} */ record) => {
  // The record holds Claude Code's settings as they were, so its folder is private to the user (lib/private.mjs).
  privateFolder(dirname(recordPath()));
  saveJson(recordPath(), record);
};
/**
 * @param {string} path
 * @param {any} value
 */
function saveJson(path, value) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  // saveConfig writes atomically; reuse it for the install record through its env override.
  saveConfig(value, { ...process.env, PI_DECISIONS_CONFIG: path });
}

/**
 * Saves the backend, keeping every other setting in the file, such as the decision model. A settings folder this makes
 * goes into the record at once, so uninstall may remove it once empty.
 * @param {any} backend
 * @param {any} record
 */
function saveBackend(backend, record) {
  const folder = dirname(configPath());
  const made = !existsSync(folder);
  saveConfig({ ...readObject(configPath()), backend });
  if (!made) return;
  record.configFolder = folder;
  writeRecord(record);
}

/** Whether a path typed at setup means a place under the folder setup was run from. @param {string} path */
const fromFolder = (path) => path !== "~" && !path.startsWith("~/") && !isAbsolute(path);

/**
 * The backend an answer asks for, with a relative folder, or a script given as a relative path, taken from the folder
 * the person ran setup in. A script named without a slash is left to be found through PATH.
 * @param {any} answer
 */
function backendFromStart(answer) {
  const path = String(answer.path ?? "").trim();
  const backend = backendFrom(path && fromFolder(path) ? { ...answer, path: resolve(startedIn, path) } : answer);
  if (backend.kind === "script") {
    const [program, ...rest] = /** @type {{ command: string[] }} */ (backend).command;
    if (program.includes("/") && fromFolder(program))
      return { ...backend, command: [resolve(startedIn, program), ...rest] };
  }
  return backend;
}

/**
 * The answers in the file the person named, checked before anything changes.
 * @param {string} file
 */
function readAnswers(file) {
  const path = resolve(startedIn, file);
  let answers;
  try {
    answers = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Stop(msg("setup", "answersUnread", { path, error: /** @type {Error} */ (error).message }));
  }
  if (!isObject(answers)) throw new Stop(msg("setup", "answersNotObject", { path }));
  if (answers.claudeCode !== undefined && typeof answers.claudeCode !== "boolean")
    throw new Stop(msg("setup", "answersClaudeCode", { path }));
  return answers;
}

const hookScript = join(repo, "lib", "claude-hook.mjs");
/**
 * The node Claude Code's hooks run: the one on PATH, such as a package manager's link, which keeps working when node is
 * upgraded; the running node's own path when none is found.
 */
function nodeForHooks() {
  return findProgram("node") ?? process.execPath;
}
/** Whether Claude Code is on this computer: its command runs, or its settings folder exists. */
const claudePresent = () => run("claude", ["--version"]).ok || existsSync(dirname(claudeSettingsPath()));
/** The settings file's text and parsed settings now, or null when there is no readable file. */
function claudeSettings() {
  try {
    const text = readFileSync(claudeSettingsPath(), "utf8");
    return { text, settings: JSON.parse(text.replace(/^\uFEFF/, "")) };
  } catch {
    return null;
  }
}

/**
 * Whether setup's recorded hooks are in Claude Code's settings now, each exactly as written.
 * @param {any} record
 */
function claudeHooked(record) {
  const now = claudeSettings();
  const change = changeOf(record.claudeCode);
  return Boolean(now && change && hookProblems(now.settings, change).length === 0);
}

/** Whether two paths name one place. */
const samePlace = (/** @type {string} */ a, /** @type {string} */ b) =>
  a === b || (existsSync(a) && existsSync(b) && realpathSync(a) === realpathSync(b));
/** A hook command as setup writes it: Node and the hook script, each quoted for the shell. */
const HOOK_PARTS = /^'((?:[^']|'\\'')*)' '((?:[^']|'\\'')*)' /;
const unquote = (/** @type {string} */ text) => text.replaceAll("'\\''", "'");

/**
 * What the hooks setup recorded no longer match: Claude Code's settings file, or the hook script of now. A Node counts
 * only when it is gone: a person may switch Node versions, and the one the hooks call goes on working.
 * @param {any} record
 */
function outOfDate(record) {
  const change = changeOf(record.claudeCode);
  if (!change) return [];
  /** @type {Set<string>} */
  const found = new Set();
  const settings = claudeSettingsPath();
  if (!samePlace(change.path, settings)) found.add(msg("setup", "hooksElsewhere", { path: change.path, settings }));
  for (const { group } of change.entries) {
    const parts = HOOK_PARTS.exec(group?.hooks?.[0]?.command ?? "");
    if (!parts) continue;
    const [node, script] = [unquote(parts[1]), unquote(parts[2])];
    if (!existsSync(node)) found.add(msg("setup", "nodeGone", { node }));
    if (!existsSync(script)) found.add(msg("setup", "scriptGone", { script }));
    else if (!samePlace(script, hookScript)) found.add(msg("setup", "otherCheckout", { script, current: hookScript }));
  }
  return [...found];
}

/**
 * Stops, naming the file, when a Claude Code settings file is there and cannot be read as settings. Called before
 * anything changes.
 * @param {string} path
 * @param {any} record
 */
function checkClaudeSettings(path, record) {
  let problem = msg("setup", "notAnObject");
  try {
    if (isObject(JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")))) return;
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return;
    problem = /** @type {Error} */ (error).message;
  }
  const forget = record.claudeCode ? msg("setup", "orForget") : "";
  throw new Stop(msg("setup", "claudeSettingsUnread", { path, problem, forget }));
}

/**
 * The command files a yes of the person's covers, in Claude Code's commands folder as it is now.
 * @param {any} record
 * @returns {string[]}
 */
function consentedFiles(record) {
  const { consented = [], folder } = record.claudeCommands ?? {};
  return consented.map((/** @type {string} */ path) =>
    folder && dirname(path) === folder ? join(claudeCommandsFolder(), basename(path)) : path,
  );
}

/**
 * The question about Claude Code's settings, in the words the standard asks for. With `files`, the hooks are already in
 * place by an earlier yes, and the question names only the command files that yes did not cover.
 * @param {number} number
 * @param {{ path: string }[]} [files]
 */
function claudeQuestion(number, files) {
  const head = msg("setup", "questionHead", { number });
  if (files)
    return [
      head,
      msg("setup", "yesAgain"),
      `     ${claudeSettingsPath()}`,
      msg("setup", "nowAdds"),
      msg("setup", "theseFiles"),
      ...files.map((f) => `     ${f.path}`),
      msg("setup", "undoBoth"),
    ];
  return [
    head,
    msg("setup", "yesFirst"),
    `     ${claudeSettingsPath()}`,
    msg("setup", "addsTwoHooks", { events: HOOKS.map((h) => h.event).join(msg("setup", "and")) }),
    msg("setup", "alsoAdds"),
    msg("setup", "theseFiles"),
    ...commandFiles().map((f) => `     ${f.path}`),
    msg("setup", "undoOnly"),
  ];
}

/**
 * Asks whether to change Claude Code's settings. Enter takes the suggested answer, yes.
 * @param {number} number
 * @param {{ path: string }[]} [files]  the command files to name when the hooks are already in place
 */
async function askClaude(number, files) {
  for (const line of claudeQuestion(number, files)) say(line);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return !/^n/i.test((await rl.question(msg("setup", "changePrompt"))).trim());
  } finally {
    rl.close();
  }
}

/** Test only: stops setup at a named step, to show that a setup stopped there leaves a record a revert can use. */
function stopAt(/** @type {string} */ step) {
  if (process.env.PI_DECISIONS_SETUP_STOP_AT === step) process.exit(9);
}

/**
 * Adds the hooks to Claude Code's settings. The record of the change is written first (lib/claude-settings.mjs states
 * the rule), so a setup stopped at any point leaves what a revert needs. Returns false when an earlier change could not
 * be taken back cleanly, and nothing was added.
 * @param {any} record
 * @param {string[]} named  the command files a yes in this run covers: those its question named
 */
function installClaude(record, named) {
  const stale = outOfDate(record);
  if (!stale.length && claudeHooked(record)) {
    say(msg("setup", "alreadyInPlace"));
    installCommands(record, named);
    return true;
  }
  // An earlier change that is no longer whole goes first; a hook the person edited stops the install. The command files
  // the person said yes to stay covered by that yes.
  const consented = record.claudeCommands?.consented && consentedFiles(record);
  const path = claudeSettingsPath();
  checkClaudeSettings(path, record);
  for (const reason of stale) say(msg("setup", "staleReason", { reason }));
  if (record.claudeCode && !revertClaude(record, true)) return false;
  if (consented) record.claudeCommands = { ...record.claudeCommands, consented, files: [] };
  const existing = existsSync(path) ? readFileSync(path, "utf8") : undefined;
  const change = plannedChange(path, existing, nodeForHooks(), hookScript);
  record.claudeCode = change;
  delete record.claudeDeclined;
  writeRecord(record);
  stopAt("before-write");
  writeFileAtomic(path, /** @type {string} */ (change.written), 0o600);
  stopAt("after-write");
  say(msg("setup", "changedSettings"));
  say(`  ${path}`);
  say(msg("setup", "hooksAdded", { events: HOOKS.map((h) => h.event).join(msg("setup", "and")) }));
  installCommands(record, named);
  return true;
}

/** A file's text, or null when there is none or it cannot be read. @param {string} path */
const textOf = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

/**
 * The command files setup would add that no yes of the person's has covered yet: a yes covers the files its question
 * named, which the install record keeps (`consented`). A file already there is the person's, so it is not asked about.
 * @param {any} record
 */
const newCommandFiles = (record) => {
  const consented = consentedFiles(record);
  return commandFiles().filter((f) => !consented.includes(f.path) && !taken(f.path));
};

/**
 * Adds the command files Claude Code's screen needs to know the commands, by the rule in lib/claude-commands.mjs: only
 * files a yes of the person's covers, only where no file is, each named in the install record before it is written.
 * Setup owns a file only when its record says setup wrote it; any other file there is the person's and is left.
 * @param {any} record
 * @param {string[]} named  the command files a yes in this run covers: those its question named
 */
function installCommands(record, named) {
  const folder = claudeCommandsFolder();
  const before = record.claudeCommands;
  const consented = [...new Set([...consentedFiles(record), ...named])];
  const madeFolder = before?.folder === folder ? Boolean(before.madeFolder) : !existsSync(folder);
  /** @type {{ path: string, text: string, previous?: string }[]} */
  const ours = [];
  /** The files to write, each with the text the record named before this run, or null for a new file. */
  /** @type {{ path: string, text: string, now: string | null }[]} */
  const toWrite = [];
  for (const f of commandFiles()) {
    const now = textOf(f.path);
    const recorded = before?.files?.find((/** @type {any} */ r) => r.path === f.path);
    if (now === null && !taken(f.path)) {
      // A file no yes covers is left for the question that names it (`newCommandFiles`).
      if (!consented.includes(f.path)) continue;
      ours.push({ path: f.path, text: f.text });
      toWrite.push({ path: f.path, text: f.text, now: null });
    } else if (recorded && now !== null && ownText(recorded).includes(now)) {
      // Setup's file from an earlier version, or from an update a stop cut short: written again with this version's
      // text. Until that write has succeeded the record names the text the file holds too, so the file is setup's
      // whichever of the two it holds.
      if (now === f.text) ours.push({ path: f.path, text: f.text });
      else {
        ours.push({ path: f.path, text: f.text, previous: now });
        toWrite.push({ path: f.path, text: f.text, now });
      }
    } else say(msg("setup", "commandIsYours", { path: f.path, name: f.name }));
  }
  record.claudeCommands = { folder, madeFolder, consented, files: ours };
  writeRecord(record);
  stopAt("commands-before-write");
  /** @type {string[]} */
  const written = [];
  try {
    for (const f of toWrite) {
      writeFileAtomic(f.path, f.text, 0o644);
      written.push(f.path);
    }
  } catch (error) {
    // A file not written still holds the text it held: the record says that text alone, and a new file is not named.
    record.claudeCommands.files = ours.flatMap((o) => {
      const left = toWrite.find((f) => f.path === o.path && !written.includes(f.path));
      if (!left) return [{ path: o.path, text: o.text }];
      return left.now === null ? [] : [{ path: o.path, text: left.now }];
    });
    writeRecord(record);
    throw error;
  }
  stopAt("commands-after-write");
  // Every write succeeded: the record names this version's text alone.
  if (ours.some((o) => o.previous !== undefined)) {
    record.claudeCommands.files = ours.map((o) => ({ path: o.path, text: o.text }));
    writeRecord(record);
  }
  const added = toWrite.filter((f) => f.now === null);
  const updated = toWrite.filter((f) => f.now !== null);
  if (added.length) {
    say(msg("setup", "commandsAdded"));
    for (const f of added) say(`  ${f.path}`);
  }
  if (updated.length) {
    say(msg("setup", "commandsUpdated"));
    for (const f of updated) say(`  ${f.path}`);
  }
}

/**
 * The texts setup's record says it wrote to a command file: the text, and during an update the text the file held
 * before it, either of which makes the file setup's.
 * @param {{ text: string, previous?: string }} recorded
 */
const ownText = (recorded) => [recorded.text, ...(recorded.previous === undefined ? [] : [recorded.previous])];

/**
 * Takes back the command files setup wrote: each one still holding exactly the text setup recorded, then the folder
 * when setup made it and it is empty. A file changed since is left, and named.
 * @param {any} record
 * @param {boolean} keepConsent keep prior permission while reinstalling, including when hook restoration stops
 */
function revertCommands(record, keepConsent = false) {
  const recorded = record.claudeCommands;
  if (!recorded) return;
  const paths = (recorded.files ?? []).map((/** @type {any} */ f) => f.path);
  for (const f of recorded.files ?? []) {
    const now = textOf(f.path);
    if (now !== null && ownText(f).includes(now)) {
      rmSync(f.path, { force: true });
      say(msg("setup", "removed", { path: f.path }));
    } else if (now !== null) say(msg("setup", "changedLeft", { path: f.path }));
  }
  for (const f of commandFiles())
    if (!paths.includes(f.path) && taken(f.path)) say(msg("setup", "yoursLeft", { path: f.path }));
  /** A folder setup made and could not remove yet: a later revert removes it once it is empty. */
  let remembered;
  if (recorded.madeFolder && recorded.folder) {
    try {
      rmdirSync(recorded.folder);
      say(msg("setup", "removedFolder", { path: recorded.folder }));
    } catch {
      // not there, or something else is in it
      if (existsSync(recorded.folder)) remembered = { folder: recorded.folder, madeFolder: true, files: [] };
    }
  }
  if (keepConsent && recorded.consented)
    record.claudeCommands = { ...remembered, consented: recorded.consented, files: [] };
  else if (remembered) record.claudeCommands = remembered;
  else delete record.claudeCommands;
}

/** What --check reports missing about the command files: each command with no file in Claude Code's folder. */
const commandProblems = () =>
  commandFiles()
    .filter((f) => !existsSync(f.path))
    .map((f) => msg("setup", "noCommandFile", { path: f.path, name: f.name }));

/**
 * Takes setup's hooks back out of Claude Code's settings, by the rule in lib/claude-settings.mjs. Returns true when
 * nothing setup recorded was left; the record then goes. Otherwise the record keeps what was left.
 * @param {any} record
 * @param {boolean} keepConsent preserve command-file permission for a reinstall, not an explicit restore
 */
function revertClaude(record, keepConsent = false) {
  revertCommands(record, keepConsent);
  const change = changeOf(record.claudeCode);
  if (!change) {
    say(msg("setup", "nothingChanged"));
    delete record.claudeCode;
    return true;
  }
  if (!existsSync(change.path)) {
    say(msg("setup", "settingsGone", { path: change.path }));
    delete record.claudeCode;
    record.claudeDeclined = true;
    return true;
  }
  const text = readFileSync(change.path, "utf8");
  const result = revertText(text, change);
  // Through a symbolic link, the file setup made goes and the link stays.
  if (result.text === null) rmSync(landing(change.path), { force: true });
  else if (result.text !== text) writeFileAtomic(change.path, result.text, 0o600);
  for (const entry of result.gone) say(msg("setup", "hookGone", { event: entry.event }));
  for (const { entry, now } of result.left) {
    say(msg("setup", "hookChanged", { event: entry.event, path: change.path }));
    for (const found of now) say(`  ${found.event}: ${JSON.stringify(found.group)}`);
  }
  if (result.left.length) {
    say(msg("setup", "removeByHand"));
    say(msg("setup", "orDropRecord"));
    // What was left stays recorded, so a revert after the person removes it finishes clean.
    record.claudeCode = { ...change, written: null, entries: result.left.map((l) => l.entry) };
    writeRecord(record);
    return false;
  }
  if (result.text === null) {
    say(msg("setup", "fileRemoved"));
    say(`  ${change.path}`);
  } else {
    say(msg("setup", "takenBack"));
    say(`  ${change.path}`);
    say(msg("setup", "restKept"));
  }
  delete record.claudeCode;
  record.claudeDeclined = true;
  return true;
}

/**
 * Drops setup's record of its change to Claude Code's settings, on purpose, for a person who handled the file by hand.
 * Nothing in that file changes; each recorded hook is named, so the person can remove any still there.
 */
function forgetClaude() {
  const record = readRecord();
  const change = changeOf(record.claudeCode);
  const files = record.claudeCommands?.files ?? [];
  if (!change && !files.length) {
    say(msg("setup", "nothingToForget"));
    delete record.claudeCommands;
    writeRecord(record);
    return 0;
  }
  if (change) {
    say(msg("setup", "forgetsHooks", { path: change.path }));
    for (const entry of change.entries) say(`  ${entry.event}: ${JSON.stringify(entry.group)}`);
    say(msg("setup", "removeAnyByHand", { path: change.path }));
  }
  if (files.length) {
    say(msg("setup", "forgetsFiles"));
    for (const f of files) say(`  ${f.path}`);
    say(msg("setup", "removeUnwanted"));
  }
  delete record.claudeCode;
  delete record.claudeCommands;
  record.claudeDeclined = true;
  writeRecord(record);
  return 0;
}

/**
 * --check's line about the hooks.
 * @param {any} record
 */
function hookStatus(record) {
  const change = changeOf(record.claudeCode);
  if (change && outOfDate(record).length) return msg("setup", "hooksOutOfDate", { path: change.path });
  if (claudeHooked(record)) return msg("setup", "hooksInPlace", { path: claudeSettingsPath() });
  const now = claudeSettings();
  if (change && now && entryStates(now.settings, change).some((s) => s.state === "unresolved"))
    return msg("setup", "hooksChanged", { path: claudeSettingsPath() });
  return msg("setup", "hooksNotAdded");
}

/** What --check says about the decision model setting. @param {any} config */
function judgeStatus(config) {
  const c = config.classifier;
  if (!c) return [msg("setup", "noModel")];
  const model = c.url ? msg("setup", "modelAt", { model: c.model, url: c.url }) : c.model;
  const lines = [msg("setup", "model", { model, cutoff: config.decisionCutoff })];
  if (c.url) {
    // Where the token the judge would send is read, found the way the judge finds it. Nothing of its value is shown.
    const chosen = classifierFor(config, { secretsPath: secretsPath() });
    lines.push(msg("setup", "token", { from: chosen.tokenFrom ?? msg("setup", "noToken") }));
    if (chosen.problem) lines.push(msg("setup", "tokenProblem", { problem: chosen.problem }));
  } else lines.push(msg("setup", "piModelOnly"));
  return lines;
}

/**
 * What every path that asks says first: how many questions follow and how to change the answers later. Each path
 * that asks calls this, so a new question cannot leave it out.
 * @param {number} questions
 */
function introduce(questions) {
  say(msg("setup", questions === 1 ? "oneQuestion" : "manyQuestions", { count: questions }));
  say();
}

async function ask(questions = 1) {
  introduce(questions);
  say(msg("setup", "where"));
  say(msg("setup", "choiceFolderHere"));
  say(msg("setup", "choiceFolder"));
  say(msg("setup", "choiceScript"));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const choice = (await rl.question(msg("setup", "choicePrompt"))).trim() || "1";
    if (choice === "2") return { choice, path: await rl.question(msg("setup", "folderPrompt")) };
    if (choice === "3") return { choice, command: await rl.question(msg("setup", "commandPrompt")) };
    return { choice };
  } finally {
    rl.close();
  }
}

const commandTarget = (checkout = repo) => join(checkout, "bin", "pi-decisions");

/** Whether the path is a link to this package's command, and that command exists. */
const isOurLink = (/** @type {string} */ path) => {
  try {
    return lstatSync(path).isSymbolicLink() && readlinkSync(path) === commandTarget() && existsSync(path);
  } catch {
    return false;
  }
};

/**
 * @param {any} record
 */
function linkCommand(record) {
  mkdirSync(binDir(), { recursive: true });
  const target = commandTarget();
  const link = binLink();
  if (isLeftLink(record, link)) rmSync(link);
  if (taken(link)) {
    if (!isOurLink(link)) throw new Stop(msg("setup", "commandExists", { link }));
    return;
  }
  symlinkSync(target, link);
  record.bin = link;
  record.binTarget = target;
}

/** Whether something is at the path, a symbolic link that leads nowhere included. */
const taken = (/** @type {string} */ path) => existsSync(path) || isLink(path);
/** Whether the path is the command link setup recorded making, leading where setup made it lead. */
const isOwnLink = (/** @type {any} */ record, /** @type {string} */ path) =>
  Boolean(path) && record.bin === path && isLink(path) && readlinkSync(path) === record.binTarget;
/** Whether that link is there and the file it leads to is gone. */
const isLeftLink = (/** @type {any} */ record, /** @type {string} */ path) =>
  isOwnLink(record, path) && !existsSync(path);

/**
 * Where a backend saves records, in words.
 * @param {any} backend
 */
function whereTo(backend) {
  if (backend.kind === "cwd") return msg("setup", "toWorkingFolder");
  if (backend.kind === "folder") return backend.path;
  return msg("setup", "toScript", { command: backend.command.join(" ") });
}

/** Where records go, or that none can be saved: with a problem in the settings file, Pi and Claude Code save nowhere. */
const savedWhere = (/** @type {ReturnType<typeof loadConfig>} */ config) =>
  config.problem ? msg("setup", "nothingSaved") : msg("setup", "savedTo", { where: whereTo(config.backend) });

function problems() {
  const found = [];
  const config = loadConfig();
  if (config.problem) found.push(config.problem);
  if (config.judgeProblem) found.push(config.judgeProblem);
  if (config.quitProblem) found.push(config.quitProblem);
  if (config.panelProblem) found.push(config.panelProblem);
  if (config.classifier?.url) {
    if (classifierFor(config, { secretsPath: secretsPath() }).problem) found.push(msg("setup", "tokenUnusable"));
  }
  if (!piInstalled()) found.push(msg("setup", "piMissing"));
  else {
    const listed = piListed();
    if (listed === null) found.push(msg("setup", "packageUnknown", { unread: unreadable() }));
    else if (!listed) found.push(msg("setup", "packageMissing"));
  }
  if (!isOurLink(binLink())) found.push(msg("setup", "commandNotLinked", { link: binLink() }));
  // The hooks count as missing only once the person said yes to them.
  const record = readRecord();
  const change = changeOf(record.claudeCode);
  if (change) {
    found.push(...outOfDate(record));
    // Hooks recorded for another settings file are reported as out of date, not looked for in this one.
    if (samePlace(change.path, claudeSettingsPath())) {
      const now = claudeSettings();
      if (now) found.push(...hookProblems(now.settings, change));
      else found.push(msg("setup", "settingsCannotBeRead", { path: claudeSettingsPath() }));
    }
    found.push(...commandProblems());
  }
  return { found, config };
}

async function main() {
  if (args.includes("--help") || args.includes("-h")) {
    for (const line of USAGE) say(line);
    return 0;
  }
  const answersAt = args.indexOf("--answers");
  if (answersAt >= 0 && (args[answersAt + 1] ?? "-").startsWith("-")) {
    console.error(msg("setup", "answersNeedsFile"));
    for (const line of USAGE) console.error(line);
    return 1;
  }
  // The value after --answers is a file name. Every other argument must be a flag setup knows.
  const unknown = args.filter((a, i) => !FLAGS.includes(a) && args[i - 1] !== "--answers");
  if (unknown.length) {
    const names = unknown.join(", ");
    console.error(msg("setup", unknown.length === 1 ? "unknownFlag" : "unknownFlags", { names }));
    for (const line of USAGE) console.error(line);
    return 1;
  }
  if (args.includes("--check")) {
    const { found, config } = problems();
    say(savedWhere(config));
    for (const line of judgeStatus(config)) say(line);
    say(hookStatus(readRecord()));
    if (readRecord().claudeCode && !commandProblems().length)
      say(msg("setup", "commandsIn", { folder: claudeCommandsFolder() }));
    for (const line of found) say(msg("setup", "missing", { what: line }));
    if (!found.length) say(msg("setup", "installed"));
    return found.length ? 1 : 0;
  }
  if (args.includes("--forget-claude-code")) return forgetClaude();
  if (args.includes("--restore-claude-code")) {
    const record = readRecord();
    const change = changeOf(record.claudeCode);
    if (change) checkClaudeSettings(change.path, record);
    const ok = revertClaude(record);
    writeRecord(record);
    return ok ? 0 : 1;
  }
  if (args.includes("--uninstall")) {
    const record = readRecord();
    const change = changeOf(record.claudeCode);
    if (change) checkClaudeSettings(change.path, record);
    // Uninstall reports success only when everything it recorded is gone. When Pi cannot be run, the Pi package it
    // installed cannot be removed: nothing is undone, so a later run can finish.
    if (record.pi && !piInstalled()) throw new Stop(msg("setup", "piCannotRun", { path: record.pi }));
    if (record.pi) {
      const removed = run("pi", ["remove", record.pi]);
      if (!removed.ok) {
        const listed = piListed(record.pi);
        if (listed === null)
          throw new Stop(msg("setup", "removeFailedUnknown", { error: removed.err, unread: unreadable() }));
        if (listed) throw new Stop(msg("setup", "removeFailed", { error: removed.err }));
        if (!existsSync(record.pi)) say(oldPackageLeft(record.pi, removed.err));
      }
    }
    // Claude Code's settings and command files come back before the record that knows how to take them back goes.
    let claudeBack = true;
    if (record.claudeCode) claudeBack = revertClaude(record);
    else revertCommands(record);
    // Only the link setup recorded is removed. One that leads anywhere else is left alone.
    if (isOwnLink(record, record.bin)) rmSync(record.bin);
    // A Claude Code change not fully taken back keeps its record, so a later revert can finish it.
    if (!claudeBack) writeRecord({ claudeCode: record.claudeCode });
    else rmSync(recordPath(), { force: true });
    // The state folder setup made for the record goes too, when nothing else is in it.
    try {
      rmdirSync(dirname(recordPath()));
    } catch {
      // not there, or something else is in it
    }
    if (!args.includes("--keep-settings")) {
      removeConfig();
      // The settings folder goes too when setup made it and nothing else is in it.
      if (record.configFolder === dirname(configPath()))
        try {
          rmdirSync(record.configFolder);
        } catch {
          // not there, or something else is in it
        }
    }
    say(msg("setup", "uninstalled"));
    return claudeBack ? 0 : 1;
  }
  const record = readRecord();
  /** @type {boolean | undefined} the person's answer about Claude Code, when given in this run */
  let claude = args.includes("--claude-code") ? true : undefined;
  // Asked only when Claude Code is here, its hooks are not in place, and the person has not answered before.
  const claudeOpen = () => claude === undefined && !record.claudeCode && !record.claudeDeclined && claudePresent();
  // With the hooks in place by an earlier yes, the command files that yes did not name need a yes of their own.
  const newFiles = () => (claude === undefined && record.claudeCode ? newCommandFiles(record) : []);
  /** The command files the person's yes in this run covers; a yes to the whole question covers every one. */
  let named = commandFiles().map((f) => f.path);
  let askedFiles = false;
  /** Asks the question about Claude Code that is open: the whole question, or the one naming only new files. */
  const askOpen = async (/** @type {number} */ number) => {
    const files = newFiles();
    if (!files.length) return askClaude(number);
    askedFiles = true;
    named = files.map((f) => f.path);
    if (await askClaude(number, files)) return true;
    say(msg("setup", "noCommandFilesAdded"));
    return undefined;
  };
  const answers = answersAt >= 0 ? readAnswers(args[answersAt + 1]) : undefined;
  if (claude === undefined) claude = answers?.claudeCode;
  // Every file this run may write over or take hooks out of is read before anything changes.
  if (answers || args.includes("--reconfigure")) readObject(configPath());
  const change = changeOf(record.claudeCode);
  if (change) checkClaudeSettings(change.path, record);
  if (claude === true || (claude === undefined && change)) checkClaudeSettings(claudeSettingsPath(), record);
  if (answers) saveBackend(backendFromStart(answers), record);
  else if (!existsSync(configPath()) || args.includes("--reconfigure")) {
    if (process.stdin.isTTY) {
      const reask = args.includes("--reconfigure") && claude === undefined && claudePresent();
      const both = claudeOpen() || reask || newFiles().length > 0;
      saveBackend(backendFromStart(await ask(both ? 2 : 1)), record);
      if (reask && !newFiles().length) claude = await askClaude(2);
      else if (both) claude = await askOpen(2);
    }
    // Without a terminal nobody can answer, so a setting already saved stays.
    else if (existsSync(configPath())) say(msg("setup", "savedSettingStays", { where: whereTo(loadConfig().backend) }));
    // Without a terminal and without a setting, the default applies; it needs no settings file.
    else say(msg("setup", "defaultApplies"));
  }
  const canAskClaude = process.stdin.isTTY && !args.includes("--answers");
  if (claudeOpen()) {
    if (canAskClaude) {
      introduce(1);
      claude = await askClaude(1);
    } else say(args.includes("--answers") ? msg("setup", "noPermission") : msg("setup", "claudeLeftAlone"));
  } else if (newFiles().length && !askedFiles) {
    if (canAskClaude) {
      introduce(1);
      claude = await askOpen(1);
    } else {
      say(args.includes("--answers") ? msg("setup", "filesNotApproved") : msg("setup", "filesNoTerminal"));
      for (const f of newFiles()) say(`  ${f.path}`);
      say(msg("setup", "addThem"));
    }
  }
  // Every path that changes Claude Code's settings fails the run when it left something it recorded.
  let claudeOk = true;
  const revertsNow = claude === false && Boolean(record.claudeCode);
  if (claude === true || (claude === undefined && record.claudeCode))
    claudeOk = installClaude(record, claude === true ? named : []);
  else if (claude === false) {
    if (record.claudeCode) claudeOk = revertClaude(record);
    else record.claudeDeclined = true;
  }
  // A person who said no, here or earlier, is told Claude Code was not touched and how to add it later.
  if (claude !== true && record.claudeDeclined && !record.claudeCode && !revertsNow)
    say(msg("setup", "claudeUnchanged"));
  if (piInstalled()) {
    // A checkout that moved: the package installed from its old place, which is gone, comes out of Pi first.
    if (record.pi && record.pi !== repo && !existsSync(record.pi)) {
      const removed = run("pi", ["remove", record.pi]);
      // Pi lists a package whose folder is gone only by a relative path, so a failed removal cannot be looked up.
      if (!removed.ok) say(oldPackageLeft(record.pi, removed.err));
      delete record.pi;
      writeRecord(record);
    }
    const listed = piListed();
    if (listed === null) throw new Stop(msg("setup", "notInstalledUnknown", { unread: unreadable() }));
    if (!listed) {
      const installed = run("pi", ["install", repo]);
      if (!installed.ok) throw new Stop(msg("setup", "installFailed", { error: installed.err }));
      record.pi = repo;
      writeRecord(record);
    }
  } else {
    say(msg("setup", "piNotInstalled"));
  }
  linkCommand(record);
  writeRecord(record);
  const { found, config } = problems();
  for (const line of found) say(msg("setup", "missing", { what: line }));
  say(savedWhere(config));
  say(found.length ? msg("setup", "finishedWithMissing") : msg("setup", "installed"));
  return claudeOk ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(msg("setup", "stop", { error: error instanceof Error ? error.message : error }));
    process.exit(1);
  },
);
