// Saves a record and proves it was saved. The default backend writes it to ./decisions under the current working
// directory; setup can name a folder instead, or a script that saves it anywhere. Every save ends in a receipt: where
// the record went, its size and its SHA-256, read back after the write. A receipt that does not match the bytes sent
// is a failure, never a success.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { after } from "./long-timer.mjs";
import { msg } from "./messages.mjs";
import { findProgram, programEnv } from "./programs.mjs";
import { answerSection, DECISION_ID, onlyAddsInterpretation, sha256 } from "./record.mjs";

export const RECEIPT_SCHEMA = "pi-decisions.receipt.v1";
export const FILING_SCHEMA = "pi-decisions.filing.v1";
export const DEFAULT_FOLDER = "decisions";

export class FilingError extends Error {}

/**
 * The payload every backend gets.
 * @param {"write" | "interpret"} op
 * @param {{ id: string, fileName: string, markdown: string, front: Record<string, unknown> }} record
 */
export function payload(op, record) {
  return {
    schema: FILING_SCHEMA,
    op,
    id: record.id,
    fileName: record.fileName,
    markdown: record.markdown,
    bytes: Buffer.byteLength(record.markdown, "utf8"),
    sha256: sha256(record.markdown),
    front: record.front,
  };
}

/**
 * Saves the record through the configured backend and returns the checked receipt. A record saved to a folder is then
 * kept out of git by `keepOutOfGit`; `onStageable` hears of a record git could still stage. Nothing after the save
 * changes its outcome: the receipt stands.
 * @param {ReturnType<typeof payload>} sent
 * @param {Backend} backend
 * @param {string} cwd
 * @param {{ onStageable?: (folder: string, location: string, reasons: Stageable) => void }} [o]
 */
export async function file(sent, backend, cwd, { onStageable } = {}) {
  if (backend.kind === "script")
    return checkReceipt(await runScript(backend.command, sent, backend.timeoutMs ?? 30_000, cwd), sent);
  const folder = folderFor(backend, cwd);
  const inGit = keepOutOfGit(folder, backend.kind === "cwd");
  const receipt = checkReceipt(writeFolder(folder, sent), sent);
  // Git is asked from the folder's real place, so a symbolic link cannot hide the repository it leads into.
  if (inGit) {
    const real = physical(folder);
    const [ignored, tracked] = await Promise.all([gitIgnores(real, receipt.location), gitTracked(real)]);
    if (!ignored || tracked.length) {
      try {
        onStageable?.(folder, receipt.location, { notIgnored: !ignored, tracked });
      } catch {
        // the warning could not be given; the record is saved all the same
      }
    }
  }
  return receipt;
}

/**
 * Why git could still take records from a folder: the record just saved is not ignored, or git already tracks
 * records there (committed before an ignore file covered them), which no ignore file can undo.
 * @typedef {{ notIgnored: boolean, tracked: string[] }} Stageable
 */

/**
 * The warning for records git could take, the same in Pi, Claude Code and the command line: one sentence and one
 * remedy for each reason.
 * @param {string} folder
 * @param {Stageable} reasons
 */
export function stageableText(folder, reasons) {
  const said = [];
  if (reasons.notIgnored) said.push(msg("backend", "notIgnored", { folder, ignoreFile: join(folder, ".gitignore") }));
  const n = reasons.tracked.length;
  if (n)
    said.push(
      n === 1
        ? msg("backend", "trackedOne", { count: n, folder })
        : msg("backend", "trackedMany", { count: n, folder }),
    );
  return msg("backend", "stageable", { said: said.join(" ") });
}

/**
 * The folder a folder or working-directory backend writes to.
 * @param {any} backend
 * @param {string} cwd
 */
export function folderFor(backend, cwd) {
  if (backend.kind === "folder") return isAbsolute(backend.path) ? backend.path : resolve(cwd, backend.path);
  return join(cwd, DEFAULT_FOLDER);
}

/**
 * Prepares a records folder so git ignores what is saved in it, and returns whether the folder is inside a git working
 * tree. Inside one, a folder with no ".gitignore" gets one holding "*". The default folder also gets one when this
 * package creates it, wherever it is. An ignore file already there is the person's and is never changed.
 * @param {string} folder
 * @param {boolean} isDefault  the "decisions" folder in the working folder
 */
export function keepOutOfGit(folder, isDefault) {
  const inGit = insideGit(folder);
  const created = !existsSync(folder);
  if ((inGit || (isDefault && created)) && !existsSync(join(folder, ".gitignore"))) {
    try {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, ".gitignore"), "*\n", { flag: "wx" });
    } catch {
      // one appeared meanwhile, or the folder cannot take it: the check after the save tells
    }
  }
  return inGit;
}

/**
 * Whether a folder is inside a git working tree: it or a folder above its real place (`physical`) holds ".git". This
 * looks only at the file system, so a save outside any repository never runs git.
 * @param {string} folder
 */
function insideGit(folder) {
  for (let dir = physical(folder); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return true;
    if (dirname(dir) === dir) return false;
  }
}

/**
 * A folder's real place: the nearest folder of it that exists, with every symbolic link resolved, followed by the
 * parts not made yet.
 * @param {string} folder
 */
export function physical(folder) {
  /** @type {string[]} */
  const rest = [];
  for (let dir = resolve(folder); ; dir = dirname(dir)) {
    try {
      return join(realpathSync(dir), ...rest);
    } catch {
      if (dirname(dir) === dir) return resolve(folder);
      rest.unshift(basename(dir));
    }
  }
}

/**
 * Settings that keep git from starting a program the opened folder's own .git/config names. The folder can come from an
 * archive or a shared drive. The options and variables here win over every config file. The monitor is set to nothing,
 * not to false, because git before 2.36 starts a program named false for that.
 */
const GIT_OPTIONS = ["-c", "core.fsmonitor=", "-c", "core.hooksPath=/dev/null"];
const GIT_ENV = {
  GIT_OPTIONAL_LOCKS: "0",
  // A missing object is never fetched: a remote can name a program too. Older git knows only the protocol list. The one
  // name on it is made anew in each process: for an address `none::x`, git would start the helper `remote-none`, and the
  // folder's settings can define that as an alias for any program.
  GIT_NO_LAZY_FETCH: "1",
  GIT_ALLOW_PROTOCOL: randomBytes(16).toString("hex"),
  GIT_TERMINAL_PROMPT: "0",
};

/**
 * Runs git in a folder, the one way this package does. Git is found by `findProgram` and started by its full path, so a
 * file named git in the folder is never run. `error` is set when git is not installed or did not exit 0.
 * @param {string} folder
 * @param {string[]} args
 * @returns {Promise<{ error: import("node:child_process").ExecFileException | Error | null, out: string }>}
 */
function runGit(folder, args) {
  const git = findProgram("git");
  if (!git) return Promise.resolve({ error: new Error(msg("backend", "noGit")), out: "" });
  return new Promise((resolvePromise) => {
    execFile(git, [...GIT_OPTIONS, ...args], { cwd: folder, env: { ...programEnv(), ...GIT_ENV } }, (error, out) =>
      resolvePromise({ error, out: String(out) }),
    );
  });
}

/**
 * The decision records under a folder that git already tracks, by `git ls-files` run from the folder. None when git is
 * not installed or cannot read the repository.
 * @param {string} folder
 * @returns {Promise<string[]>}
 */
export async function gitTracked(folder) {
  const { error, out } = await runGit(folder, ["ls-files", "-z", "--", "."]);
  return error ? [] : out.split("\0").filter((name) => name.endsWith(".md"));
}

/**
 * Whether git's ignore rules match a saved record, by `git check-ignore --no-index` run from its folder. `--no-index`
 * asks about the rules alone, so a record git tracks is not reported as "not ignored"; `gitTracked` reports tracking.
 * Only git's "not ignored" answer (exit 1) counts as false. When git is not installed or cannot read the repository, git
 * cannot stage the record either, so the answer is true.
 * @param {string} folder
 * @param {string} location
 * @returns {Promise<boolean>}
 */
export async function gitIgnores(folder, location) {
  const { error } = await runGit(folder, ["check-ignore", "-q", "--no-index", "--", basename(location)]);
  return !(error && /** @type {any} */ (error).code === 1);
}

/**
 * Whether a record is saved now, decided from the saved record and never from the memory of an attempt: the one check
 * Pi's Desk and the Claude Code hook make before they call a record saved. A failed last save is "failed".
 * For a folder backend, or one the receipt does not name, the record is read back from disk and must match the
 * receipt's SHA-256, or it is "missing". A script backend's receipt is that backend's own read-back after its write, the only proof available from here.
 * @param {{ ok?: boolean, location?: string, sha256?: string, error?: string }} filing  the receipt kept, or the failure
 * @param {"cwd" | "folder" | "script" | undefined} savedWith  the kind of backend that saved it, kept with the receipt
 * @returns {{ state: "saved" | "failed" | "missing", location?: string, error?: string }}
 */
export function savedState(filing, savedWith) {
  if (filing.ok === false) return { state: "failed", error: filing.error };
  if (savedWith === "script") return { state: "saved", location: filing.location };
  try {
    if (filing.location && sha256(readFileSync(filing.location, "utf8")) === filing.sha256)
      return { state: "saved", location: filing.location };
  } catch {
    // unreadable: the record is not there as saved
  }
  return { state: "missing", location: filing.location };
}

/**
 * Where a record is, in the words `/decisions` lists it with in Pi and in Claude Code.
 * @param {{ state: "saved" | "pending" | "failed" | "missing", location?: string, error?: string }} saved
 */
export function listedWhere(saved) {
  return {
    saved: String(saved.location),
    pending: msg("backend", "listedPending"),
    failed: msg("backend", "listedFailed", { error: String(saved.error) }),
    missing: msg("backend", "listedMissing", { location: String(saved.location) }),
  }[saved.state];
}

/**
 * Refuses a receipt that is missing a field, empty, or for other bytes than the ones sent.
 * @param {any} receipt
 * @param {any} sent
 */
export function checkReceipt(receipt, sent) {
  if (!receipt || typeof receipt !== "object") throw new FilingError(msg("backend", "noReceipt"));
  if (receipt.schema !== RECEIPT_SCHEMA)
    throw new FilingError(msg("backend", "receiptSchema", { schema: RECEIPT_SCHEMA }));
  if (receipt.id !== sent.id)
    throw new FilingError(msg("backend", "receiptId", { id: String(receipt.id), sent: sent.id }));
  if (typeof receipt.location !== "string" || !receipt.location)
    throw new FilingError(msg("backend", "receiptLocation"));
  if (receipt.bytes === 0) throw new FilingError(msg("backend", "savedEmpty"));
  if (receipt.bytes !== sent.bytes)
    throw new FilingError(msg("backend", "savedBytes", { saved: String(receipt.bytes), sent: sent.bytes }));
  if (receipt.sha256 !== sent.sha256) throw new FilingError(msg("backend", "savedHash"));
  return {
    schema: RECEIPT_SCHEMA,
    id: receipt.id,
    location: receipt.location,
    bytes: receipt.bytes,
    sha256: receipt.sha256,
    ...(typeof receipt.notice === "string" && receipt.notice.trim() ? { notice: receipt.notice.trim() } : {}),
  };
}

/**
 * Writes every byte of the buffer, calling write again after a short write. A write that makes no progress throws.
 * @param {number} fd
 * @param {Buffer} buffer
 * @param {(fd: number, buffer: Buffer, offset: number, length: number) => number} [write]
 */
export function writeAll(fd, buffer, write = writeSync) {
  let offset = 0;
  while (offset < buffer.length) {
    const written = write(fd, buffer, offset, buffer.length - offset);
    if (!(written > 0))
      throw new FilingError(msg("backend", "writeStopped", { written: offset, total: buffer.length }));
    offset += written;
  }
}

/**
 * Writes the record into the folder atomically: a temporary file holding every byte, flushed to disk, then renamed.
 * A write or a rename that fails removes the temporary file and leaves the target as it was. Writing the same id with the
 * same bytes again changes nothing. An interpretation replaces the record only if the answer is unchanged.
 * @param {string} folder
 * @param {ReturnType<typeof payload>} sent
 * @param {{ write?: (fd: number, buffer: Buffer, offset: number, length: number) => number }} [io]  for tests
 */
export function writeFolder(folder, sent, io = {}) {
  insideFolder(folder, sent);
  mkdirSync(folder, { recursive: true });
  const existing = findById(folder, sent.id);
  const target = existing ?? join(folder, sent.fileName);
  if (existing) {
    const old = readFileSync(existing, "utf8");
    if (old === sent.markdown) return readBack(target, sent.id);
    if (sent.op !== "interpret") throw new FilingError(msg("backend", "differentRecord", { path: existing }));
    if (answerSection(old) === null) throw new FilingError(msg("backend", "answerUnclear", { path: existing }));
    if (!onlyAddsInterpretation(old, sent.markdown)) throw new FilingError(msg("backend", "onlyInterpretation"));
  } else if (sent.op === "interpret") {
    throw new FilingError(msg("backend", "noRecordToInterpret", { path: sent.id }));
  }
  const temporary = join(dirname(target), `.${sent.id}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
  const fd = openSync(temporary, "wx", 0o644);
  try {
    try {
      writeAll(fd, Buffer.from(sent.markdown, "utf8"), io.write);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, target);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // the first error is the one to report
    }
    throw error;
  }
  syncFolder(dirname(target));
  return readBack(target, sent.id);
}

/**
 * Refuses a record whose id or file name could put a file anywhere but directly inside the folder.
 * @param {string} folder
 * @param {{ id: unknown, fileName: unknown }} sent
 */
function insideFolder(folder, sent) {
  if (typeof sent.id !== "string" || !DECISION_ID.test(sent.id))
    throw new FilingError(msg("backend", "badId", { id: String(JSON.stringify(sent.id)) }));
  const name = typeof sent.fileName === "string" ? sent.fileName : "";
  if (!name.endsWith(`-${sent.id}.md`) || basename(name) !== name || dirname(resolve(folder, name)) !== resolve(folder))
    throw new FilingError(msg("backend", "leavesFolder", { name: String(JSON.stringify(sent.fileName)) }));
}

/**
 * @param {string} folder
 */
function syncFolder(folder) {
  try {
    const fd = openSync(folder, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Some file systems do not let a folder be flushed; the file itself already was.
  }
}

/**
 * @param {string} folder
 * @param {string} id
 */
function findById(folder, id) {
  const match = readdirSync(folder).find((name) => name.endsWith(`-${id}.md`));
  return match ? join(folder, match) : null;
}

/**
 * @param {string} path
 * @param {string} id
 */
function readBack(path, id) {
  const text = readFileSync(path, "utf8");
  return { schema: RECEIPT_SCHEMA, id, location: path, bytes: Buffer.byteLength(text, "utf8"), sha256: sha256(text) };
}

/**
 * Runs the backend script with the payload as JSON on standard input. The script prints its receipt as JSON on the
 * last line of standard output and exits 0. Anything else is a failure. A program named without a folder is looked up by
 * `findProgram`, never in the opened folder; one named with a folder is started as the person's setting names it.
 * @param {string[]} command
 * @param {any} sent
 * @param {number} timeoutMs
 * @param {string} cwd
 */
export function runScript(command, sent, timeoutMs, cwd) {
  return new Promise((resolvePromise, reject) => {
    if (!Array.isArray(command) || command.length === 0) {
      reject(new FilingError(msg("backend", "emptyCommand")));
      return;
    }
    const program = command[0].includes("/") ? command[0] : findProgram(command[0]);
    if (!program) {
      reject(new FilingError(msg("backend", "scriptNotFound", { program: command[0] })));
      return;
    }
    const env = programEnv();
    // The record keeps its source session across retries, even if a different session is now open.
    const session = sent.front?.source_harness === "pi" ? sent.front.source_session : null;
    if (typeof session === "string" && session) env.PI_SESSION_ID = session;
    else delete env.PI_SESSION_ID;
    const child = spawn(program, command.slice(1), { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const callOff = after(() => {
      child.kill("SIGKILL");
      reject(new FilingError(msg("backend", "scriptTimeout", { ms: timeoutMs })));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    child.on("error", (error) => {
      callOff();
      reject(new FilingError(msg("backend", "scriptNotStarted", { error: error.message })));
    });
    child.on("close", (code) => {
      callOff();
      if (code !== 0) {
        reject(new FilingError(msg("backend", "scriptExited", { code: String(code), error: err.trim().slice(-300) })));
        return;
      }
      const last = out.trim().split("\n").pop() ?? "";
      try {
        resolvePromise(JSON.parse(last));
      } catch {
        reject(new FilingError(msg("backend", "noJson")));
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(sent));
  });
}

/**
 * @typedef {{ kind: "cwd" } | { kind: "folder", path: string } | { kind: "script", command: string[], timeoutMs?: number }} Backend
 */
