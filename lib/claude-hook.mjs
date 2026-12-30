#!/usr/bin/env node
// The Claude Code end of pi-decisions: the commands /decide, /answer and /decisions, run by code on the prompt the person
// submits, and the decision model judging each other message in the background. script/setup registers it in Claude
// Code's user settings for two events:
//
//   node lib/claude-hook.mjs user-prompt-submit   UserPromptSubmit: reads the event as JSON on stdin
//   node lib/claude-hook.mjs stop                 Stop: shows the notices waiting for the person
//   node lib/claude-hook.mjs judge                started by user-prompt-submit, detached; never registered
//
// What it does with a submitted prompt:
//   /decide TEXT     files TEXT verbatim as a decision that answers no question. The prompt is blocked, so it never
//                    reaches the agent, and Claude Code shows the one-line reason: where the record went. The agent is
//                    told with the person's next prompt (additionalContext), in the words Pi uses.
//   /answer TEXT     the same, with the assistant's last message in the transcript recorded as the question it answers.
//   /decisions       lists the records filed in this session, then those kept after a failed save as not filed;
//                    /decisions retry files each kept record again; /decisions remove N moves record N that the
//                    decision model filed into a "removed" folder beside it. All are blocked prompts whose reason is the
//                    reply.
//   The interactive screen rejects a command it does not know before any hook runs, so these three need the command
//   files setup adds (lib/claude-commands.mjs); the hook then receives the prompt as typed and blocks it before the
//   file's text is sent. `claude -p` passes the prompt here either way.
//   anything else    passes through unchanged. When a decision model endpoint is configured and the prompt is not a
//                    command, a detached process judges it (lib/judge.mjs) after the prompt has gone on; see `judge`.
//
// A failed save keeps the record, as sent, in the session's state folder (`keepUnfiled`), so /decisions retry files it
// under the same id with the same bytes. /decide and /answer try once, since Claude Code holds the prompt while they
// run; the detached judge retries after the Desk's retry delays (`retryDelaysFrom`), holding nothing. A retry claims each
// kept file by renaming it (`claim`), so two processes retrying at once file a record once.
//
// The hook hands the judge a file: the event is published whole (written to a temporary file, then renamed) in the
// session's state folder, and the judge gets its path. Queue entries are published the same way, claimed by a rename
// (`claimFile`) and removed only after the response that carries them is written; an error before that puts them back.
//
// Notices for the person (a record the decision model filed, a model that cannot be reached) wait in this session's
// state folder and show as a systemMessage at the next Stop or prompt, which Claude Code shows to the person and does
// not give the agent.
//
// Failure rule: an error in this hook lets the prompt through unchanged and prints nothing, except for the three
// commands above, which never reach the agent: a failure there blocks the prompt with the reason.
//
// Not covered: a prompt typed while the agent works may reach Claude Code as a queued message that this event does not
// show; the decision model is not asked about it. A decision model given as a Pi model cannot be called from here.
import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { answerCommandText, decideText } from "./agent-text.mjs";
import { checkReceipt, file, listedWhere, payload, savedState, stageableText } from "./backend.mjs";
import { CLAUDE_COMMANDS, commandParts, registeredName, withoutFinalBreaks, wordsOf } from "./commands.mjs";
import { loadConfig, secretsPath } from "./config.mjs";
import { retryDelaysFrom } from "./desk.mjs";
import { classifierFor, judge, judgeable } from "./judge.mjs";
import { appendLine, readLines } from "./lines.mjs";
import { msg } from "./messages.mjs";
import { privateFolder, writePrivate } from "./private.mjs";
import { fileName, newDecisionId, readFront, renderRecord, sha256 } from "./record.mjs";
import { moveAside } from "./remove.mjs";
import {
  listLine,
  listNotUpdated,
  moved,
  NO_PROMPT_ID,
  NOTHING_TO_RETRY,
  noJudgedRecord,
  noneJudged,
  notMoved,
  notSavedNotMoved,
  REMOVE_HINT,
  RETRY_HINT,
  retriedFiled,
  savedByScript,
  stillNotFiled,
  unreachable,
  unreadableLines,
} from "./replies.mjs";
import { readTranscript, typedAt } from "./transcript.mjs";
import { VERSION } from "./version.mjs";

const SELF = fileURLToPath(import.meta.url);
/** How often the background judge reads the transcript while it waits for the prompt's entry. */
const TRANSCRIPT_POLL_MS = 100;

/**
 * This session's state folder: notices for the person, notes for the agent, and the records filed.
 * @param {string} sessionId
 * @param {Record<string, string | undefined>} env
 */
export function stateFolder(sessionId, env = process.env) {
  const base =
    env.XDG_STATE_HOME && isAbsolute(env.XDG_STATE_HOME)
      ? env.XDG_STATE_HOME
      : join(env.HOME || homedir(), ".local", "state");
  return join(base, "pi-decisions", "claude-code", String(sessionId).replace(/[^A-Za-z0-9_-]/g, "_") || "unknown");
}

/**
 * Writes a file whole, flushed to disk, then makes it visible under its name: a reader sees the whole file or none of
 * it. A failure leaves nothing of the text behind.
 * @param {string} path
 * @param {string} text
 */
export function publish(path, text) {
  const temporary = `${path}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    writePrivate(temporary, text);
    renameSync(temporary, path);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // the first error is the one to report
    }
    throw error;
  }
}

/**
 * Leaves one message in a queue folder of the session: "notices" for the person, "agent" for the agent. The message is
 * published whole (`publish`), so a hook taking messages at the same time never reads part of one.
 * @param {string} folder
 * @param {"notices" | "agent"} queue
 * @param {string} text
 */
export function leave(folder, queue, text) {
  const dir = join(folder, queue);
  privateFolder(dir);
  const name = `${Date.now().toString().padStart(15, "0")}-${process.pid}-${Math.random().toString(16).slice(2, 8)}.txt`;
  publish(join(dir, name), text);
}

/** A file claimed by a process: `<name>.<pid>.claim`. */
const CLAIMED = /^(.+)\.([0-9]+)\.claim$/;

/**
 * Whether a process is running. A process of another user that cannot be signalled is running.
 * @param {number} pid
 */
function running(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {any} */ (error)?.code === "EPERM";
  }
}

/**
 * The name a file has when nobody claims it, and whether a running process holds a claim on it.
 * @param {string} name
 */
export function claimOf(name) {
  const m = CLAIMED.exec(name);
  return m ? { base: m[1], held: running(Number(m[2])) } : { base: name, held: false };
}

/**
 * Claims a file for this process by renaming it to `<name>.<pid>.claim`. A rename is atomic, so of two processes
 * claiming at once exactly one gets the file. A claim left by a process that is gone is claimed again the same way. The
 * one rule for queue messages and for kept records.
 * @param {string} dir
 * @param {string} name  the file's name now, claimed or not
 * @returns {string | null}  the claimed file, or null when a running process has it or it is gone
 */
export function claimFile(dir, name) {
  const { base, held } = claimOf(name);
  if (held) return null;
  const claimed = join(dir, `${base}.${process.pid}.claim`);
  try {
    renameSync(join(dir, name), claimed);
  } catch {
    return null;
  }
  return claimed;
}

/**
 * Messages claimed from the queues and read, with the two ways to end the claim: `done` removes them once the response
 * that carries them is written; `release` puts each back under its name, for the next hook to take.
 * @typedef {{ texts: string[], done: () => void, release: () => void }} Held
 */

/** @type {Held} */
const NOTHING_HELD = { texts: [], done: () => {}, release: () => {} };

/**
 * Claims every message waiting in a queue folder, oldest first, and reads it (`claimFile`); a message still being
 * written has no ".txt" name yet and waits for the next take. Nothing is removed here. A failure while claiming or
 * reading puts back every message claimed so far, then throws, so no message is lost.
 * @param {string} folder
 * @param {"notices" | "agent"} queue
 * @returns {Held}
 */
export function hold(folder, queue) {
  const dir = join(folder, queue);
  if (!existsSync(dir)) return NOTHING_HELD;
  /** @type {{ claimed: string, name: string }[]} */
  const files = [];
  /** @type {string[]} */
  const texts = [];
  const release = () => {
    for (const f of files) {
      try {
        renameSync(f.claimed, join(dir, f.name));
      } catch {
        // it stays claimed; once this process ends, the next hook claims it again
      }
    }
  };
  try {
    const names = readdirSync(dir)
      .map((name) => ({ name, base: claimOf(name).base }))
      .filter(({ base }) => base.endsWith(".txt"))
      .sort((a, b) => a.base.localeCompare(b.base));
    for (const { name, base } of names) {
      const claimed = claimFile(dir, name);
      if (!claimed) continue; // another hook has it
      files.push({ claimed, name: base });
      texts.push(readFileSync(claimed, "utf8"));
    }
  } catch (error) {
    release();
    throw error;
  }
  return {
    texts,
    done: () => {
      for (const f of files) rmSync(f.claimed, { force: true });
    },
    release,
  };
}

/**
 * Several holds as one.
 * @param {Held[]} holds
 * @returns {Held}
 */
function holdAll(holds) {
  return {
    texts: holds.flatMap((h) => h.texts),
    done: () => {
      for (const h of holds) h.done();
    },
    release: () => {
      for (const h of holds) h.release();
    },
  };
}

/**
 * Takes every message waiting in a queue folder, oldest first: `hold`, then `done` at once. For a caller that has
 * already delivered what it takes.
 * @param {string} folder
 * @param {"notices" | "agent"} queue
 */
export function take(folder, queue) {
  const held = hold(folder, queue);
  held.done();
  return held.texts;
}

/**
 * Leaves a notice only once per session, by its kind: the first caller makes the marker file.
 * @param {string} folder
 * @param {string} kind
 * @param {string} text
 */
function leaveOnce(folder, kind, text) {
  if (firstTime(folder, kind)) leave(folder, "notices", text);
}

/**
 * Whether this is the first time this session something of this kind is told: the first caller makes the marker file.
 * @param {string} folder
 * @param {string} kind
 */
function firstTime(folder, kind) {
  privateFolder(folder);
  try {
    closeSync(openSync(join(folder, `told-${kind}`), "wx", 0o600));
    return true;
  } catch {
    return false;
  }
}

/** This session's list of the records it filed, one line each, and its list of the records moved aside since. */
const FILED = "filed.jsonl";
const REMOVED = "removed.jsonl";

/**
 * The records filed in this session, oldest first, without the ones moved aside, and for each list the lines that
 * could not be read (`readLines`). A missing list has no lines.
 * @param {string} folder
 * @returns {{ records: any[], unreadable: { path: string, count: number }[] }}
 */
export function filedInSession(folder) {
  /** @type {{ path: string, count: number }[]} */
  const unreadable = [];
  /** @param {string} name */
  const lines = (name) => {
    const path = join(folder, name);
    try {
      const read = readLines(path, (entry) => typeof entry?.id === "string");
      if (read.unreadable) unreadable.push({ path, count: read.unreadable });
      return read.entries.map((e) => e.entry);
    } catch {
      return [];
    }
  };
  const filed = lines(FILED);
  const removed = new Set(lines(REMOVED).map((r) => r.id));
  const records = filed.filter((r) => !removed.has(r.id));
  return { records, unreadable };
}

/**
 * Builds the record of one message the person typed and returns what is sent to the backend. Building is apart from
 * saving, so a record kept after a failed save is filed again later under the same id, with the same bytes.
 * @param {{ text: string, asked: string | null, kind: "typed" | "volunteered", judged?: { model: string, probability: number },
 *   source: Record<string, string | null>, at: string }} o
 */
function renderMessage({ text, asked, kind, judged, source, at }) {
  const title = text.split(/\r?\n/).find((line) => line.trim()) ?? text;
  const decision = {
    id: newDecisionId(),
    question: null,
    asked,
    title,
    project: null,
    vault: null,
    work: null,
    kind,
    answer: text,
    note: "",
    answeredAt: at,
    source: { harness: "claude-code", ...source },
    capturedBy: `pi-decisions ${VERSION}`,
    judged,
  };
  const markdown = renderRecord(decision);
  return payload("write", {
    id: decision.id,
    fileName: fileName(decision),
    markdown,
    front: readFront(markdown),
  });
}

/**
 * Saves a record built by `renderMessage` through the backend set now and returns the checked receipt.
 * @param {ReturnType<typeof payload>} sent
 * @param {import("./config.mjs").Config} config
 * @param {string} cwd
 * @param {string} folder  this session's state folder, where a warning about git waits for the person
 */
async function saveRendered(sent, config, cwd, folder) {
  // A record git could stage is told to the person once per session for each records folder.
  const onStageable = (
    /** @type {string} */ where,
    /** @type {string} */ _location,
    /** @type {import("./backend.mjs").Stageable} */ reasons,
  ) =>
    leaveOnce(
      folder,
      `stageable-${sha256(`${reasons.notIgnored}:${reasons.tracked.length > 0}:${where}`).slice(0, 16)}`,
      stageableText(where, reasons),
    );
  return checkReceipt(await file(sent, config.backend, cwd, { onStageable }), sent);
}

/** The folder of this session's state that keeps the records whose save failed, one file each, until they are filed. */
const UNFILED = "unfiled";

/**
 * A record kept after a failed save: what was sent, the folder it was made in, the command that made it (null for the
 * decision model) with the person's words, the decision model's probability, the last error and when it was kept.
 * @typedef {{ sent: ReturnType<typeof payload>, cwd: string, command: "/decide" | "/answer" | null, words: string,
 *   probability?: number, error: string, keptAt: string }} Kept
 */

/**
 * Keeps a record whose save failed, private to the user, as `unfiled/<id>.json` in the session's state folder,
 * published whole. Throws when the state folder cannot take it.
 * @param {string} folder
 * @param {Kept} kept
 */
export function keepUnfiled(folder, kept) {
  const dir = join(folder, UNFILED);
  privateFolder(dir);
  publish(join(dir, `${kept.sent.id}.json`), JSON.stringify(kept));
}

/**
 * The records this session keeps, oldest first. A record a running retry has claimed is "filing"; one claimed by a
 * process that is gone waits to be filed again, as an unclaimed one does. A record is listed once, whatever copies of it
 * a stopped process left: the unclaimed copy comes first, since it holds the newest error. A record whose file goes
 * while this reads it is in another process's hands, and is left out.
 * @param {string} folder
 * @returns {{ id: string, name: string, kept: Kept | null, state: "failed" | "pending" }[]}
 */
export function keptInSession(folder) {
  const dir = join(folder, UNFILED);
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  /** @type {Map<string, { id: string, name: string, kept: Kept | null, state: "failed" | "pending" }>} */
  const out = new Map();
  /** @type {Set<string>} */
  const taken = new Set();
  // A record's unclaimed name is the start of its claimed ones, so it sorts first.
  for (const name of names.sort()) {
    const { base, held } = claimOf(name);
    const m = /^(dec-[0-9a-f]{12})\.json$/.exec(base);
    if (!m) continue;
    /** @type {Kept | null} */
    let kept = null;
    try {
      kept = JSON.parse(readFileSync(join(dir, name), "utf8"));
    } catch (error) {
      if (/** @type {any} */ (error)?.code === "ENOENT") taken.add(m[1]);
      // otherwise unreadable
    }
    const first = out.get(m[1]);
    if (!first) out.set(m[1], { id: m[1], name, kept, state: held ? "pending" : "failed" });
    else if (held) first.state = "pending";
  }
  return [...out.values()]
    .filter((entry) => !taken.has(entry.id))
    .sort(
      (a, b) => String(a.kept?.keptAt ?? "").localeCompare(String(b.kept?.keptAt ?? "")) || a.id.localeCompare(b.id),
    );
}

/**
 * Removes every kept copy of a record that is saved, except one another running process holds.
 * @param {string} folder
 * @param {string} id
 * @param {string} claimed  this process's own claim
 */
function dropKept(folder, id, claimed) {
  const dir = join(folder, UNFILED);
  for (const name of readdirSync(dir)) {
    const { base, held } = claimOf(name);
    if (base === `${id}.json` && (!held || name === basename(claimed))) rmSync(join(dir, name), { force: true });
  }
}

/**
 * Claims a kept record for one retry (`claimFile`): of two processes retrying at once, exactly one gets each record and
 * the other skips it.
 * @param {string} folder
 * @param {{ name: string, state: "failed" | "pending" }} entry
 * @returns {string | null}  the claimed file, or null when another process has it
 */
function claim(folder, entry) {
  if (entry.state === "pending") return null;
  return claimFile(join(folder, UNFILED), entry.name);
}

/**
 * Files one kept record again, under its own id with its own bytes. On success the kept file is dropped and the
 * session's bookkeeping follows (`bookkeep`), each step with its own sentence. On failure the claimed copy takes the new
 * error, when that can be written, and gets its own name back in one rename, so there is one copy at every step. When
 * the rename fails, `held` is the claim this process still has; when no copy is left, `lost` says why.
 * @param {string} folder
 * @param {{ id: string, name: string, state: "failed" | "pending" }} entry
 * @param {import("./config.mjs").Config} config
 * @param {string} [held]  the claim an earlier try of this process still has
 * @returns {Promise<null | { id: string, kept: Kept | null, receipt?: { id: string, location: string, sha256: string }, error?: string,
 *   said: string[], held?: string, lost?: string }>}  null when another process has the record
 */
async function fileKept(folder, entry, config, held) {
  const claimed = held ?? claim(folder, entry);
  if (!claimed) return null;
  const dir = join(folder, UNFILED);
  /** @type {Kept} */
  let kept;
  try {
    kept = JSON.parse(readFileSync(claimed, "utf8"));
    if (kept?.sent?.id !== entry.id) throw new Error(msg("claude", "keptFileWrong", { id: entry.id }));
  } catch (error) {
    // Nothing can be filed from it; it is put back under its own name for the person to see.
    try {
      renameSync(claimed, join(dir, `${entry.id}.json`));
    } catch {
      // it stays claimed; a later retry claims it again
    }
    const message = `${errorText(error)}`;
    return { id: entry.id, kept: null, error: message, said: [stillNotFiled(entry.id, message)] };
  }
  /** @type {{ id: string, location: string, sha256: string }} */
  let receipt;
  try {
    receipt = await saveRendered(kept.sent, config, kept.cwd, folder);
  } catch (error) {
    const message = errorText(error);
    const failure = { id: entry.id, kept, error: message, said: [stillNotFiled(entry.id, message)] };
    try {
      publish(claimed, JSON.stringify({ ...kept, error: message }));
    } catch {
      // the copy is whole all the same, with the earlier error
    }
    try {
      renameSync(claimed, join(dir, `${entry.id}.json`));
    } catch (keepError) {
      // Once this process ends, the next retry takes over a claim it still has.
      if (existsSync(claimed)) return { ...failure, held: claimed };
      const lost = errorText(keepError);
      failure.said.push(msg("claude", "notKeptEither", { error: lost }));
      return { ...failure, lost };
    }
    return failure;
  }
  // The record is saved, with its checked receipt. Each step of bookkeeping after it has its own sentence.
  const said = [`${retriedFiled(entry.id, receipt.location)}.`];
  let failed = false;
  try {
    dropKept(folder, entry.id, claimed);
  } catch (error) {
    failed = true;
    said.push(msg("claude", "keptCopyStays", { error: errorText(error) }));
  }
  const done = bookkeep(folder, receipt, config, kept);
  said.push(...done.said);
  if (failed || done.failed) said.push(msg("claude", "alreadySaved"));
  return { id: entry.id, kept, receipt, said };
}

/**
 * The bookkeeping after a record is saved: this session's list, then for /decide and /answer the note for the agent.
 * Each step has its own failure handler and its own sentence; the record stays saved whatever happens here.
 * @param {string} folder
 * @param {{ id: string, location: string, sha256: string }} receipt  kept whole in the list, so `savedState` can check it
 * @param {import("./config.mjs").Config} config
 * @param {{ command: "/decide" | "/answer" | null, words: string, probability?: number }} made
 */
function bookkeep(folder, receipt, config, { command, words, probability }) {
  /** @type {string[]} */
  const said = [];
  let failed = false;
  try {
    privateFolder(folder);
    appendLine(join(folder, FILED), {
      id: receipt.id,
      location: receipt.location,
      sha256: receipt.sha256,
      backend: config.backend.kind,
      ...(command ? {} : { judged: true, probability }),
    });
  } catch (error) {
    failed = true;
    said.push(msg("claude", "notShown", { listNotUpdated: listNotUpdated(error) }));
  }
  if (command) {
    try {
      leave(
        folder,
        "agent",
        command === "/decide" ? decideText(words, receipt.id) : answerCommandText(words, receipt.id),
      );
      said.push(msg("claude", "agentToldNext"));
    } catch (error) {
      failed = true;
      said.push(msg("claude", "agentNotTold", { error: errorText(error) }));
    }
  }
  return { said, failed };
}

/** @param {unknown} error */
const errorText = (error) => (error instanceof Error ? error.message : String(error));

/**
 * Keeps a record whose save failed and returns the sentence that says so: how to file it again, or that it was not
 * kept and why.
 * @param {string} folder
 * @param {Kept} kept
 */
function keepAndSay(folder, kept) {
  try {
    keepUnfiled(folder, kept);
    return { kept: true, said: RETRY_HINT };
  } catch (error) {
    return notKept(errorText(error));
  }
}

/** A record that could not be kept, in the shape of `keepAndSay`. @param {string} why */
const notKept = (why) => ({
  kept: false,
  said: msg("claude", "notKept", { why }),
});

/**
 * The assistant's last text in the transcript, or null.
 * @param {string} transcriptPath
 */
function lastAssistantText(transcriptPath) {
  let entries;
  try {
    entries = readTranscript(transcriptPath);
  } catch {
    return null;
  }
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const e = entries[i].entry;
    if (e?.isSidechain || e?.type !== "assistant") continue;
    const blocks = Array.isArray(e.message?.content) ? e.message.content : [];
    const text = blocks
      .filter((/** @type {any} */ b) => b?.type === "text" && typeof b.text === "string")
      .map((/** @type {any} */ b) => b.text)
      .join("\n")
      .trim();
    if (text) return text;
  }
  return null;
}

/** The commands the hook handles. */
const OWN_COMMANDS = new Set(CLAUDE_COMMANDS.map(registeredName));

/**
 * The command a prompt holds, if it is one of this package's: its name and the text after it, split by `commandParts`
 * exactly as Pi splits it, without the line breaks a terminal adds at the end.
 * @param {string} prompt
 */
export function commandOf(prompt) {
  const parts = commandParts(withoutFinalBreaks(prompt));
  if (!parts || !OWN_COMMANDS.has(parts.name)) return null;
  return { name: parts.name, words: parts.args };
}

/**
 * Handles one UserPromptSubmit event and returns what to print, or null for nothing, with the queued messages it
 * carries still held (`hold`): the caller ends the hold with `done` once the response is written, or `release`.
 * @param {any} event
 * @param {{ env?: Record<string, string | undefined>, spawnJudge?: (event: any) => void }} [o]
 * @returns {Promise<{ out: any, held: Held }>}
 */
export async function answerPrompt(
  event,
  { env = process.env, spawnJudge = (/** @type {any} */ e) => startJudge(e, env) } = {},
) {
  const prompt = typeof event?.prompt === "string" ? event.prompt : "";
  const folder = stateFolder(event?.session_id ?? "unknown", env);
  const command = commandOf(prompt);
  if (command) return { out: block(await runCommand(command, event, folder, env)), held: NOTHING_HELD };
  const config = loadConfig(env);
  if (config.judgeProblem && judgeable(prompt)) leaveOnce(folder, "classifier", noneJudged(config.judgeProblem));
  else if (!config.problem && config.classifier && judgeable(prompt)) {
    const chosen = classifierFor(config, { env, secretsPath: secretsPath(env) });
    // The judge files only the message it finds in the transcript by its prompt id; without one, it judges nothing.
    if (chosen.classify && promptIdOf(event)) spawnJudge(event);
    else if (chosen.classify) leaveOnce(folder, "no-prompt-id", NO_PROMPT_ID);
    else if (chosen.problem) leaveOnce(folder, "classifier", noneJudged(chosen.problem));
  }
  const notices = hold(folder, "notices");
  let forAgent;
  try {
    forAgent = hold(folder, "agent");
  } catch (error) {
    notices.release();
    throw error;
  }
  const held = holdAll([notices, forAgent]);
  if (!held.texts.length) return { out: null, held };
  return {
    out: {
      ...(notices.texts.length ? { systemMessage: notices.texts.join("\n") } : {}),
      ...(forAgent.texts.length
        ? {
            hookSpecificOutput: {
              hookEventName: "UserPromptSubmit",
              additionalContext: forAgent.texts.join("\n\n"),
            },
          }
        : {}),
    },
    held,
  };
}

/**
 * `answerPrompt` for a caller that delivers the response itself: the messages it carries are removed at once.
 * @param {any} event
 * @param {{ env?: Record<string, string | undefined>, spawnJudge?: (event: any) => void }} [o]
 */
export async function onPrompt(event, o) {
  const { out, held } = await answerPrompt(event, o);
  held.done();
  return out;
}

/**
 * A blocked prompt whose reason is the reply. The prompt's words are left out of Claude Code's block message, since the
 * reply already says what happened to them.
 * @param {string} reason
 */
function block(reason) {
  return {
    decision: "block",
    reason,
    hookSpecificOutput: { hookEventName: "UserPromptSubmit", suppressOriginalPrompt: true },
  };
}

/**
 * @param {{ name: string, words: string }} command
 * @param {any} event
 * @param {string} folder
 * @param {Record<string, string | undefined>} env
 */
async function runCommand(command, event, folder, env) {
  const config = loadConfig(env);
  if (command.name === "decisions") return decisions(command.words.trim(), folder, config);
  const words = wordsOf(command.words);
  if (!words) return msg("claude", "needsWords", { name: command.name });
  if (config.problem) return msg("claude", "notFiled", { problem: config.problem });
  const asked = command.name === "answer" ? lastAssistantText(String(event.transcript_path ?? "")) : null;
  const cwd = typeof event.cwd === "string" && event.cwd ? event.cwd : process.cwd();
  const name = command.name === "decide" ? "/decide" : "/answer";
  const sent = renderMessage({
    text: words,
    asked,
    kind: command.name === "decide" ? "volunteered" : "typed",
    source: {
      session: event.session_id ?? null,
      transcript: event.transcript_path ?? null,
      prompt_id: event.prompt_id ?? null,
      command: name,
    },
    at: new Date().toISOString(),
  });
  let receipt;
  try {
    // Tried once: this runs while Claude Code holds the prompt, so a retry here would hold it longer.
    receipt = await saveRendered(sent, config, cwd, folder);
  } catch (error) {
    const message = errorText(error);
    const keeping = keepAndSay(folder, {
      sent,
      cwd,
      command: name,
      words,
      error: message,
      keptAt: new Date().toISOString(),
    });
    return msg("claude", "notFiledNothingSent", { error: message, kept: keeping.said });
  }
  // The record is saved, with its checked receipt. Each step of bookkeeping after it has its own outcome and its own
  // sentence, so the reply never blames a step that worked.
  const done = bookkeep(folder, receipt, config, { command: name, words });
  const said = [msg("claude", "filedAs", { id: receipt.id, location: receipt.location }), ...done.said];
  if (done.failed) said.push(msg("claude", "alreadySaved"));
  return said.join(" ");
}

/**
 * /decisions, /decisions retry and /decisions remove N. The list shows the records filed in this session, then the ones
 * kept after a failed save, as not filed; the decision model's are numbered across both, as in Pi.
 * @param {string} said
 * @param {string} folder
 * @param {import("./config.mjs").Config} config
 */
async function decisions(said, folder, config) {
  if (said === "retry") return retry(folder, config);
  const { records: filed, unreadable } = filedInSession(folder);
  // Lines of a list that could not be read are told once per session for each list, after the reply.
  const told = unreadable
    .filter((u) => firstTime(folder, `unreadable-${basename(u.path)}`))
    .map((u) => unreadableLines(u.count, u.path));
  const reply = await listOrRemove(said, folder, filed);
  return [reply, ...told].join("\n");
}

/**
 * /decisions and /decisions remove N, from the records filed in this session.
 * @param {string} said
 * @param {string} folder
 * @param {any[]} filed
 */
async function listOrRemove(said, folder, filed) {
  const kept = keptInSession(folder);
  /** @type {{ id: string, judged: boolean, probability?: number, where: string, line?: any, state: string }[]} */
  const listed = [
    ...filed.map((r) => {
      // The one check Pi makes too: a folder record is saved only while its bytes match the receipt. The backend that
      // saved it decides, kept in its line.
      const saved = savedState({ ok: true, ...r }, r.backend);
      return {
        id: r.id,
        judged: Boolean(r.judged),
        probability: r.probability,
        where: listedWhere(saved),
        line: r,
        state: saved.state,
      };
    }),
    ...kept.map((k) => ({
      id: k.id,
      judged: k.kept ? k.kept.command === null : false,
      probability: k.kept?.probability,
      where: listedWhere(
        k.state === "pending"
          ? { state: "pending" }
          : { state: "failed", error: k.kept?.error ?? msg("claude", "keptCopyUnreadable") },
      ),
      state: k.state,
    })),
  ];
  const judged = listed.filter((r) => r.judged);
  const remove = /^remove\s+([0-9]+)$/.exec(said);
  if (remove) {
    const n = Number(remove[1]);
    const entry = judged[n - 1];
    if (!entry) return noJudgedRecord(n);
    // A record kept after a failed save, or one deleted or changed since it was saved, is not moved, in Pi's words.
    if (!entry.line || entry.state !== "saved") return notSavedNotMoved(entry.id, entry.state);
    const record = entry.line;
    // The backend that saved the record decides, kept in its line.
    if (record.backend === "script") return savedByScript(record.id, record.location);
    let to;
    try {
      to = moveAside(record.location);
    } catch (error) {
      return notMoved(error);
    }
    // The record is moved: whatever happens to this session's list now, the reply says where it went.
    try {
      privateFolder(folder);
      appendLine(join(folder, REMOVED), { id: record.id, location: to });
    } catch (error) {
      return moved(record.id, to, error);
    }
    return moved(record.id, to);
  }
  if (said) return msg("claude", "decisionsUsage");
  if (!listed.length) return msg("claude", "noneYet");
  return listed
    .map((r) =>
      listLine(r.id, r.where, r.judged ? { n: judged.indexOf(r) + 1, probability: Number(r.probability) } : undefined),
    )
    .concat(judged.length ? [REMOVE_HINT] : [])
    .join("\n");
}

/**
 * /decisions retry: files each kept record again, under its own id, one at a time, in Pi's words for each outcome.
 * @param {string} folder
 * @param {import("./config.mjs").Config} config
 */
async function retry(folder, config) {
  if (config.problem) return msg("claude", "notFiled", { problem: config.problem });
  /** @type {string[]} */
  const lines = [];
  for (const entry of keptInSession(folder)) {
    const result = await fileKept(folder, entry, config);
    if (result) lines.push(result.said.join(" "));
  }
  return lines.length ? lines.join("\n") : NOTHING_TO_RETRY;
}

/**
 * The prompt id Claude Code gave the event, the one thing that finds the prompt's own entry in the transcript, or null.
 * @param {any} event
 * @returns {string | null}
 */
export function promptIdOf(event) {
  const id = event?.prompt_id;
  return typeof id === "string" && id ? id : null;
}

/**
 * Publishes the prompt's event whole, private to the user, in the session's judge folder, and returns its path. Throws
 * for an event with no prompt id, which is never judged.
 * @param {any} event
 * @param {Record<string, string | undefined>} [env]
 */
export function keepForJudge(event, env = process.env) {
  const id = promptIdOf(event);
  if (!id) throw new Error("the prompt has no prompt id");
  const dir = join(stateFolder(event?.session_id ?? "unknown", env), "judge");
  privateFolder(dir);
  const path = join(dir, `${id.replace(/[^A-Za-z0-9_-]/g, "_")}.json`);
  publish(path, JSON.stringify(event));
  return path;
}

/**
 * Starts the background judge, detached. The event is published whole as a file in the session's state folder first
 * (`publish`), and the judge gets its path: nothing depends on a pipe's capacity or on this hook staying alive. The judge
 * removes the file once read; when no judge starts, it is removed here.
 * @param {any} event
 * @param {Record<string, string | undefined>} [env]
 */
export function startJudge(event, env = process.env) {
  const path = keepForJudge(event, env);
  let child;
  try {
    child = spawn(process.execPath, [SELF, "judge", path], {
      detached: true,
      stdio: "ignore",
      cwd: typeof event.cwd === "string" && existsSync(event.cwd) ? event.cwd : process.cwd(),
      env,
    });
    child.on("error", () => {});
    child.unref();
  } finally {
    // Some failures throw; for the others the pid is missing at once, and the "error" event may come after this hook ends.
    if (child?.pid === undefined) rmSync(path, { force: true });
  }
}

/**
 * The background judgment of one prompt. It waits for the prompt's entry in the transcript (the entry whose promptId is
 * the event's prompt_id; an event without one is "unidentified" and judged by no other means), applies file-transcript's rule for a message the person typed (lib/transcript.mjs), asks the
 * decision model, and files the message when the answer is yes at or above the cut-off. The whole judgment, the wait
 * included, ends at the classifier time limit. While it waits it reads the transcript again only when its size or
 * modification time changed; without a transcript path it does not wait.
 * @param {any} event
 * @param {{ env?: Record<string, string | undefined> }} [o]
 * @returns {Promise<"filed" | "skipped" | "not typed" | "unreachable" | "not found" | "failed" | "retried elsewhere" | "off"
 *   | "unidentified">}
 */
export async function judgeInBackground(event, { env = process.env } = {}) {
  const config = loadConfig(env);
  const folder = stateFolder(event?.session_id ?? "unknown", env);
  const chosen = classifierFor(config, { env, secretsPath: secretsPath(env) });
  if (config.problem || config.judgeProblem || !chosen.classify) return "off";
  const promptId = promptIdOf(event);
  if (!promptId) return "unidentified";
  /** A judgment that did not end in time: the model did not answer, told once per session. */
  const notAnswered = (/** @type {string} */ reason) => leaveOnce(folder, "unreachable", unreachable(reason));
  const deadline = Date.now() + config.classifierTimeoutMs;
  const transcript = String(event.transcript_path ?? "");
  if (!transcript) {
    notAnswered(msg("claude", "noTranscriptPath"));
    return "not found";
  }
  let found = null;
  let lastRead = "";
  while (!found) {
    try {
      const { size, mtimeMs } = statSync(transcript);
      if (lastRead !== `${size} ${mtimeMs}`) {
        const entries = readTranscript(transcript);
        const index = entries.findIndex(({ entry }) => entry?.type === "user" && entry.promptId === promptId);
        if (index >= 0) found = { entries, index };
        lastRead = `${size} ${mtimeMs}`;
      }
    } catch {
      // not written yet
    }
    if (found) break;
    if (Date.now() >= deadline) {
      notAnswered(msg("judge", "noAnswerWithin", { ms: config.classifierTimeoutMs }));
      return "not found";
    }
    await new Promise((r) => setTimeout(r, TRANSCRIPT_POLL_MS));
  }
  const typed = typedAt(found.entries, found.index);
  if (!typed.ok) return "not typed";
  // The rest of the time limit, as the classifier's own: running out is the model not answering.
  const rest = classifierFor(
    { ...config, classifierTimeoutMs: Math.max(1, deadline - Date.now()) },
    { env, secretsPath: secretsPath(env) },
  );
  const verdict = await judge({
    message: typed.text,
    assistantBefore: typed.asked,
    classify: rest.classify ?? chosen.classify,
    cutoff: config.decisionCutoff,
  });
  if (verdict.outcome === "unreachable" || verdict.outcome === "aborted") {
    const reason = verdict.outcome === "unreachable" ? verdict.error : msg("claude", "judgeTooSlow");
    leaveOnce(folder, "unreachable", unreachable(reason));
    return "unreachable";
  }
  if (verdict.outcome !== "file") return "skipped";
  const cwd = typeof event.cwd === "string" && event.cwd ? resolve(event.cwd) : process.cwd();
  const probability = verdict.probability;
  const sent = renderMessage({
    text: typed.text,
    asked: typed.asked,
    kind: "typed",
    judged: { model: chosen.label ?? "a decision model", probability },
    source: { session: typed.session, transcript, message: found.entries[found.index].entry.uuid ?? null },
    at: typed.at ?? new Date().toISOString(),
  });
  const filed = (/** @type {string} */ location) =>
    msg("claude", "judgedFiled", { probability: probability.toFixed(2), location });
  /** The record is saved, with its checked receipt: a failure to update this session's list is told as that alone. */
  const tellFiled = (/** @type {string} */ location, /** @type {string[]} */ bookkeeping) =>
    leaveIfCan(
      folder,
      `${filed(location)} ${bookkeeping.length ? bookkeeping.join(" ") : msg("claude", "removeAside")}`,
    );
  const made = { command: null, words: typed.text, probability };
  let lastError;
  try {
    const receipt = await saveRendered(sent, config, cwd, folder);
    tellFiled(receipt.location, bookkeep(folder, receipt, config, made).said);
    return "filed";
  } catch (error) {
    lastError = errorText(error);
  }
  // The save failed. The record is kept at once, so /decisions shows it and retries it, and then tried again after each
  // of the retry delays. This process runs detached, so the person's prompt waits for none of it.
  let keeping = keepAndSay(folder, { sent, cwd, ...made, error: lastError, keptAt: new Date().toISOString() });
  /** @type {string | undefined} */
  let held;
  for (const delay of retryDelaysFrom(env)) {
    await new Promise((r) => setTimeout(r, delay));
    if (keeping.kept) {
      const entry = held
        ? { id: sent.id, name: basename(held), state: /** @type {const} */ ("failed") }
        : keptInSession(folder).find((k) => k.id === sent.id);
      // Gone, or claimed by /decisions retry: that retry files it and says so.
      const result = entry ? await fileKept(folder, entry, config, held) : null;
      if (!result) return "retried elsewhere";
      if (result.receipt) {
        tellFiled(result.receipt.location, result.said.slice(1));
        return "filed";
      }
      lastError = result.error;
      held = result.held;
      if (result.lost) keeping = notKept(result.lost);
    } else {
      try {
        const receipt = await saveRendered(sent, config, cwd, folder);
        tellFiled(receipt.location, bookkeep(folder, receipt, config, made).said);
        return "filed";
      } catch (error) {
        lastError = errorText(error);
      }
    }
  }
  leaveIfCan(folder, msg("claude", "judgedNotFiled", { error: String(lastError), kept: keeping.said }));
  return "failed";
}

/**
 * Leaves a notice for the person when the state folder takes it; a record already saved stays filed either way.
 * @param {string} folder
 * @param {string} text
 */
function leaveIfCan(folder, text) {
  try {
    leave(folder, "notices", text);
  } catch {
    // nowhere to leave it; the record is saved all the same
  }
}

/**
 * The Stop event: the notices waiting for the person, still held (`hold`) until the response is written.
 * @param {any} event
 * @param {{ env?: Record<string, string | undefined> }} [o]
 * @returns {{ out: any, held: Held }}
 */
export function answerStop(event, { env = process.env } = {}) {
  const held = hold(stateFolder(event?.session_id ?? "unknown", env), "notices");
  return { out: held.texts.length ? { systemMessage: held.texts.join("\n") } : null, held };
}

/**
 * Writes the response to standard output and resolves once it is handed to the operating system.
 * @param {string} text
 * @returns {Promise<void>}
 */
const respond = (text) =>
  new Promise((resolvePromise, reject) =>
    process.stdout.write(text, (error) => (error ? reject(error) : resolvePromise())),
  );

/** @param {string[]} argv */
async function main(argv) {
  const action = argv[0];
  let event;
  try {
    // The judge reads the event from the file the hook published; the hooks read it from Claude Code on stdin.
    event = JSON.parse(readFileSync(action === "judge" ? argv[1] : 0, "utf8"));
  } catch {
    return;
  } finally {
    // The judge's copy of the prompt goes once read, readable or not.
    if (action === "judge" && argv[1]) rmSync(argv[1], { force: true });
  }
  if (action === "judge") {
    await judgeInBackground(event).catch(() => {});
    return;
  }
  /** @type {{ out: any, held: Held }} */
  let reply = { out: null, held: NOTHING_HELD };
  try {
    if (action === "user-prompt-submit") reply = await answerPrompt(event);
    else if (action === "stop" && !event?.stop_hook_active) reply = answerStop(event);
  } catch {
    // Every message held was put back where it was before the error reached here.
    reply = {
      out: commandOf(String(event?.prompt ?? "")) ? block(msg("claude", "couldNotRun")) : null,
      held: NOTHING_HELD,
    };
  }
  await deliver(reply);
}

/**
 * Writes a response and ends the hold on the queued messages it carries: a message is removed only after the response
 * is written, and a write that fails puts every one back where it was.
 * @param {{ out: any, held: Held }} reply
 * @param {(text: string) => Promise<void>} [write]  writes the response; standard output unless a test replaces it
 */
export async function deliver(reply, write = respond) {
  if (!reply.out) return;
  try {
    await write(JSON.stringify(reply.out));
  } catch {
    reply.held.release();
    return;
  }
  try {
    reply.held.done();
  } catch {
    // a message not removed is shown again with the next response
  }
}

/**
 * Whether Node was started with this file, also through a symbolic link. `import.meta.main` says the same, but Node 23
 * and 24.0 and 24.1, which package.json allows, do not have it, and there the hook would do nothing.
 */
function startedDirectly() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(SELF);
  } catch {
    return false; // no script, or an argument that names no file
  }
}

if (startedDirectly()) main(process.argv.slice(2)).then(() => process.exit(0));
