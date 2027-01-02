#!/usr/bin/env node
// The Claude Code end of pi-decisions: the commands /decide, /answer and /decisions, run by code on the prompt the person
// submits. script/setup registers it in Claude Code's user settings for two events:
//
//   node lib/claude-hook.mjs user-prompt-submit   UserPromptSubmit: reads the event as JSON on stdin
//   node lib/claude-hook.mjs stop                 Stop: shows the notices waiting for the person
//
// What it does with a submitted prompt:
//   /decide TEXT     files TEXT verbatim as a decision that answers no question. The prompt is blocked, so it never
//                    reaches the agent, and Claude Code shows the one-line reason: where the record went. The agent is
//                    told with the person's next prompt (additionalContext), in the words Pi uses.
//   /answer TEXT     the same, with the assistant's last message in the transcript recorded as the question it answers.
//   /decisions       lists the records filed in this session, then those kept after a failed save as not filed;
//                    /decisions retry files each kept record again. Both are blocked prompts whose reason is the reply.
//   The interactive screen rejects a command it does not know before any hook runs, so these three need the command
//   files setup adds (lib/claude-commands.mjs); the hook then receives the prompt as typed and blocks it before the
//   file's text is sent. `claude -p` passes the prompt here either way.
//   anything else    passes through unchanged.
//
// A failed save keeps the record, as sent, in the session's state folder (`keepUnfiled`), so /decisions retry files it
// under the same id with the same bytes. /decide and /answer try once, since Claude Code holds the prompt while they
// run. A retry claims each kept file by renaming it (`claim`), so two processes retrying at once file a record once.
//
// Queue entries are published whole (written to a temporary file, then renamed), claimed by a rename (`claimFile`) and
// removed only after the response that carries them is written; an error before that puts them back.
//
// Notices for the person (a record git could stage, a setting nothing reads any more) wait in this session's state
// folder and show as a systemMessage at the next Stop or prompt, which Claude Code shows to the person and does not
// give the agent.
//
// Failure rule: an error in this hook lets the prompt through unchanged and prints nothing, except for the three
// commands above, which never reach the agent: a failure there blocks the prompt with the reason.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { agentText, answerCommandText, decideText } from "./agent-text.mjs";
import { checkReceipt, file, listedWhere, payload, savedState, stageableText } from "./backend.mjs";
import { CLAUDE_COMMANDS, commandParts, registeredName, withoutFinalBreaks, wordsOf } from "./commands.mjs";
import { loadConfig } from "./config.mjs";
import { appendLine, readLines } from "./lines.mjs";
import { msg } from "./messages.mjs";
import { privateFolder, writePrivate } from "./private.mjs";
import { fileName, newDecisionId, readFront, renderRecord, sha256 } from "./record.mjs";
import {
  listLine,
  listNotUpdated,
  NOTHING_TO_RETRY,
  notJudged,
  RETRY_HINT,
  retriedFiled,
  stillNotFiled,
  unreadableLines,
} from "./replies.mjs";
import { readTranscript } from "./transcript.mjs";
import { VERSION } from "./version.mjs";

const SELF = fileURLToPath(import.meta.url);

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
      const text = readFileSync(claimed, "utf8");
      texts.push(queue === "notices" ? asEarlier(text) : text);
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
 * A notice as it is shown. One about version 1.0.0's decision model says that it is an earlier one, and leaves out
 * /decisions remove, which is gone.
 * @param {string} text
 */
function asEarlier(text) {
  const own = "pi-decisions: ";
  if (!text.startsWith(`${own}the decision model `)) return text;
  const said = text.slice(own.length).replace(/ \/decisions remove N .*$/, "");
  return msg("claude", "earlierNotice", { text: said });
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

/** This session's list of the records it filed, one line each, and the list version 1.0.0 kept of those it moved aside. */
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
 * @param {{ text: string, asked: string | null, kind: "typed" | "volunteered", source: Record<string, string | null>,
 *   at: string }} o
 */
function renderMessage({ text, asked, kind, source, at }) {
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
 * A record kept after a failed save: what was sent, the folder it was made in, the command that made it with the
 * person's words, the last error and when it was kept. `command` is null in a record version 1.0.0's decision model
 * judged a decision; the agent is told nothing of that one.
 * @typedef {{ sent: ReturnType<typeof payload>, cwd: string, command: "/decide" | "/answer" | null, words: string,
 *   error: string, keptAt: string }} Kept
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
 * the rename fails, the next retry takes over the claim once this process has ended; when no copy is left, the reply
 * says why.
 * @param {string} folder
 * @param {{ id: string, name: string, state: "failed" | "pending" }} entry
 * @param {import("./config.mjs").Config} config
 * @returns {Promise<string[] | null>}  what to say, or null when another process has the record
 */
async function fileKept(folder, entry, config) {
  const claimed = claim(folder, entry);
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
    return [stillNotFiled(entry.id, errorText(error))];
  }
  /** @type {{ id: string, location: string, sha256: string }} */
  let receipt;
  try {
    receipt = await saveRendered(kept.sent, config, kept.cwd, folder);
  } catch (error) {
    const message = errorText(error);
    const said = [stillNotFiled(entry.id, message)];
    try {
      publish(claimed, JSON.stringify({ ...kept, error: message }));
    } catch {
      // the copy is whole all the same, with the earlier error
    }
    try {
      renameSync(claimed, join(dir, `${entry.id}.json`));
    } catch (keepError) {
      if (!existsSync(claimed)) said.push(msg("claude", "notKeptEither", { error: errorText(keepError) }));
    }
    return said;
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
  return said;
}

/**
 * The bookkeeping after a record is saved: this session's list, then for /decide and /answer the note for the agent.
 * Each step has its own failure handler and its own sentence; the record stays saved whatever happens here.
 * @param {string} folder
 * @param {{ id: string, location: string, sha256: string, notice?: string }} receipt  kept whole in the list, so
 *   `savedState` can check it. Its notice is told to the person and to the agent.
 * @param {import("./config.mjs").Config} config
 * @param {{ command: "/decide" | "/answer" | null, words: string }} made
 */
function bookkeep(folder, receipt, config, { command, words }) {
  /** @type {string[]} */
  const said = receipt.notice ? [receipt.notice] : [];
  let failed = false;
  try {
    privateFolder(folder);
    appendLine(join(folder, FILED), {
      id: receipt.id,
      location: receipt.location,
      sha256: receipt.sha256,
      backend: config.backend.kind,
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
        [
          (command === "/decide" ? decideText : answerCommandText)(words, receipt.id, config.linkCommand),
          receipt.notice ? agentText("backendSays", { list: `${receipt.id}: ${receipt.notice}` }) : "",
        ].join(""),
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
    return RETRY_HINT;
  } catch (error) {
    return msg("claude", "notKept", { why: errorText(error) });
  }
}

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
 * @param {{ env?: Record<string, string | undefined> }} [o]
 * @returns {Promise<{ out: any, held: Held }>}
 */
export async function answerPrompt(event, { env = process.env } = {}) {
  const prompt = typeof event?.prompt === "string" ? event.prompt : "";
  const folder = stateFolder(event?.session_id ?? "unknown", env);
  const command = commandOf(prompt);
  if (command) return { out: block(await runCommand(command, event, folder, env)), held: NOTHING_HELD };
  const { leftover } = loadConfig(env);
  if (leftover) leaveOnce(folder, "not-judged", notJudged(leftover));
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
 * @param {{ env?: Record<string, string | undefined> }} [o]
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
    const kept = keepAndSay(folder, {
      sent,
      cwd,
      command: name,
      words,
      error: message,
      keptAt: new Date().toISOString(),
    });
    return msg("claude", "notFiledNothingSent", { error: message, kept });
  }
  // The record is saved, with its checked receipt. Each step of bookkeeping after it has its own outcome and its own
  // sentence, so the reply never blames a step that worked.
  const done = bookkeep(folder, receipt, config, { command: name, words });
  const said = [msg("claude", "filedAs", { id: receipt.id, location: receipt.location }), ...done.said];
  if (done.failed) said.push(msg("claude", "alreadySaved"));
  return said.join(" ");
}

/**
 * /decisions and /decisions retry. The list shows the records filed in this session, then the ones kept after a failed
 * save, as not filed.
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
  return [said ? msg("claude", "decisionsUsage") : list(folder, filed), ...told].join("\n");
}

/**
 * The /decisions list, from the records filed in this session and the ones it keeps.
 * @param {string} folder
 * @param {any[]} filed
 */
function list(folder, filed) {
  const lines = [
    // The one check Pi makes too: a folder record is saved only while its bytes match the receipt. The backend that
    // saved it decides, kept in its line.
    ...filed.map((r) => listLine(r.id, listedWhere(savedState({ ok: true, ...r }, r.backend)))),
    ...keptInSession(folder).map((k) =>
      listLine(
        k.id,
        listedWhere(
          k.state === "pending"
            ? { state: "pending" }
            : { state: "failed", error: k.kept?.error ?? msg("claude", "keptCopyUnreadable") },
        ),
      ),
    ),
  ];
  return lines.length ? lines.join("\n") : msg("claude", "noneYet");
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
    const said = await fileKept(folder, entry, config);
    if (said) lines.push(said.join(" "));
  }
  return lines.length ? lines.join("\n") : NOTHING_TO_RETRY;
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
    event = JSON.parse(readFileSync(0, "utf8"));
  } catch {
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
