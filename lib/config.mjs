// The settings setup writes: where records are saved. Without a settings file, records go to ./decisions under the
// current working directory.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { writeFileAtomic } from "./atomic.mjs";
import { msg } from "./messages.mjs";

/** The settings file: $PI_DECISIONS_CONFIG, else $XDG_CONFIG_HOME/pi-decisions/config.json, else ~/.config/... */
export function configPath(env = process.env) {
  if (env.PI_DECISIONS_CONFIG) return env.PI_DECISIONS_CONFIG;
  const base =
    env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME)
      ? env.XDG_CONFIG_HOME
      : join(env.HOME || homedir(), ".config");
  return join(base, "pi-decisions", "config.json");
}

/** The owner-only file beside the settings that holds the decision model endpoint's token. */
export function secretsPath(env = process.env) {
  return join(dirname(configPath(env)), "secrets.json");
}

/** The judge's settings when the file names none: no decision model, so nothing is judged. */
export const JUDGE_DEFAULTS = Object.freeze({
  classifier: null,
  decisionCutoff: 0.5,
  classifierTimeoutMs: 30_000,
});

/** How a quit waits when the file does not say. */
export const QUIT_DEFAULTS = Object.freeze({
  quitWaitMs: 3_000,
});

/** The panel's settings when the file names none. */
export const PANEL_DEFAULTS = Object.freeze({
  maxQuestionLength: 500,
});

/**
 * @typedef {{ backend: import("./backend.mjs").Backend, classifier: any, decisionCutoff: number,
 *   classifierTimeoutMs: number, quitWaitMs: number, maxQuestionLength: number, problem?: string,
 *   judgeProblem?: string, quitProblem?: string, panelProblem?: string, leftover?: string }} Config
 * `problem` is a backend setting that cannot be used: nothing can be filed. `judgeProblem` is a decision model setting
 * that cannot be used: the decision model is off, and commands and answers still file through the backend.
 * `quitProblem` is a `quitWaitMs` that cannot be used: its default stays in force.
 * `panelProblem` is a panel setting that cannot be used: its default stays in force, and asking and filing go on.
 * `leftover` is this file's path while it still sets `classifier`, version 1.0.0's decision model, which nothing reads.
 */

/** The settings, with defaults for anything missing. A file that cannot be read is reported, not ignored. */
export function loadConfig(env = process.env) {
  const path = configPath(env);
  /** @type {Config} */
  const config = { backend: { kind: "cwd" }, ...JUDGE_DEFAULTS, ...QUIT_DEFAULTS, ...PANEL_DEFAULTS };
  if (!existsSync(path)) return config;
  try {
    const data = JSON.parse(readFileSync(path, "utf8"));
    if ((data.classifier ?? null) !== null) config.leftover = path;
    const problem = checkBackend(data.backend);
    if (problem) return { ...config, problem: `${path}: ${problem}` };
    config.backend = data.backend;
    // A wrong judge setting turns the judge off and is reported; records still go to the backend.
    const judgeProblem = checkJudgeSettings(data);
    if (judgeProblem) config.judgeProblem = `${path}: ${judgeProblem}`;
    else {
      for (const key of /** @type {(keyof typeof JUDGE_DEFAULTS)[]} */ (Object.keys(JUDGE_DEFAULTS)))
        if (data[key] !== undefined) /** @type {any} */ (config)[key] = data[key];
    }
    // A wrong quit setting keeps its default and is reported.
    const quitProblem = checkQuitSettings(data);
    if (quitProblem) config.quitProblem = `${path}: ${quitProblem}`;
    else if (data.quitWaitMs !== undefined) config.quitWaitMs = data.quitWaitMs;
    // A wrong panel setting keeps its default and is reported; asking and filing go on.
    const panelProblem = checkPanelSettings(data);
    if (panelProblem) config.panelProblem = `${path}: ${panelProblem}`;
    else if (data.maxQuestionLength !== undefined) config.maxQuestionLength = data.maxQuestionLength;
    return config;
  } catch (error) {
    return {
      ...config,
      problem: msg("config", "unread", { path, error: error instanceof Error ? error.message : error }),
    };
  }
}

/**
 * Why a backend setting is not usable, or undefined when it is.
 * @param {any} backend
 */
export function checkBackend(backend) {
  if (!backend || typeof backend !== "object") return msg("config", "backendMissing");
  if (backend.kind === "cwd") return undefined;
  if (backend.kind === "folder")
    return typeof backend.path === "string" && backend.path ? undefined : msg("config", "emptyPath");
  if (backend.kind === "script") {
    if (!Array.isArray(backend.command) || backend.command.length === 0) return msg("config", "commandNotList");
    if (!backend.command.every((/** @type {any} */ part) => typeof part === "string" && part))
      return msg("config", "commandEmptyPart");
    const ms = backend.timeoutMs;
    if (ms !== undefined && ms !== null && !(typeof ms === "number" && Number.isFinite(ms) && ms > 0))
      return msg("config", "badTimeout");
    return undefined;
  }
  return msg("config", "badKind", { kind: String(backend.kind) });
}

/**
 * Why a judge setting is not usable, or undefined when every one is.
 * @param {any} data  the whole settings file
 */
export function checkJudgeSettings(data) {
  const c = data?.classifier;
  if (c !== undefined && c !== null) {
    if (typeof c !== "object" || Array.isArray(c)) return msg("config", "classifierType");
    if (c.url !== undefined) {
      if (typeof c.url !== "string" || !/^https?:\/\//.test(c.url) || !URL.canParse(c.url))
        return msg("config", "classifierUrl");
      if (typeof c.model !== "string" || !c.model) return msg("config", "classifierNoModel");
    } else if (typeof c.model !== "string" || !/^[^/]+\/.+/.test(c.model)) return msg("config", "classifierModel");
  }
  const cutoff = data?.decisionCutoff;
  if (cutoff !== undefined && !(typeof cutoff === "number" && cutoff >= 0 && cutoff <= 1))
    return msg("config", "cutoff");
  return isMs(data?.classifierTimeoutMs) ? undefined : msg("config", "badMs", { key: "classifierTimeoutMs" });
}

/** Whether a setting is missing or a number of milliseconds, 0 or more. @param {unknown} ms */
const isMs = (ms) => ms === undefined || (typeof ms === "number" && Number.isFinite(ms) && ms >= 0);

/**
 * Why the quit setting is not usable, or undefined when it is.
 * @param {any} data  the whole settings file
 */
export function checkQuitSettings(data) {
  return isMs(data?.quitWaitMs) ? undefined : msg("config", "badMs", { key: "quitWaitMs" });
}

/**
 * Why a panel setting is not usable, or undefined when every one is.
 * @param {any} data  the whole settings file
 */
export function checkPanelSettings(data) {
  const len = data?.maxQuestionLength;
  if (len !== undefined && !(typeof len === "number" && Number.isInteger(len) && len >= 1))
    return msg("config", "badLength");
  return undefined;
}

/**
 * Writes the settings atomically, through a symbolic link when the settings file is one (lib/atomic.mjs). A write that
 * fails leaves the settings as they were and no temporary file beside them.
 * @param {any} config
 */
export function saveConfig(config, env = process.env) {
  const path = configPath(env);
  writeFileAtomic(path, `${JSON.stringify(config, null, 2)}\n`, 0o600);
  return path;
}

export function removeConfig(env = process.env) {
  rmSync(configPath(env), { force: true });
}

/**
 * Turns the answer to the question into a backend setting, or explains what is wrong with it.
 * @param {any} answer
 */
export function backendFrom(answer, home = homedir()) {
  const choice = String(answer.choice ?? "1").trim() || "1";
  if (choice === "1" || choice === "cwd") return { kind: "cwd" };
  if (choice === "2" || choice === "folder") {
    const path = String(answer.path ?? "").trim();
    if (!path) throw new Error(msg("config", "needsFolder"));
    return { kind: "folder", path: path === "~" || path.startsWith("~/") ? join(home, path.slice(1)) : resolve(path) };
  }
  if (choice === "3" || choice === "script") {
    const command = Array.isArray(answer.command)
      ? answer.command
      : String(answer.command ?? "")
          .trim()
          .split(/\s+/)
          .filter(Boolean);
    const backend = { kind: "script", command };
    const problem = checkBackend(backend);
    if (problem) throw new Error(problem);
    return backend;
  }
  throw new Error(msg("config", "badChoice", { choice }));
}
