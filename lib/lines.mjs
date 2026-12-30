// Files of one JSON entry per line: Claude Code's transcript, and the session's lists the Claude Code hook keeps. A
// process cut off part way through a write leaves a line without its end. Such a line is skipped and counted, and every
// line that can be read is kept. An append always starts its entry on a line of its own, so it never joins a broken
// last line.
import { closeSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { appendPrivate } from "./private.mjs";

/**
 * The file's entries with their line numbers, and how many lines could not be read. A blank line is no entry. A line
 * that is not JSON, or that `accept` refuses, is skipped and counted. Throws when the file itself cannot be read.
 * @param {string} path
 * @param {(entry: any) => boolean} [accept]
 * @returns {{ entries: { line: number, entry: any }[], unreadable: number }}
 */
export function readLines(path, accept = () => true) {
  /** @type {{ line: number, entry: any }[]} */
  const entries = [];
  let unreadable = 0;
  readFileSync(path, "utf8")
    .split("\n")
    .forEach((line, i) => {
      if (!line.trim()) return;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        unreadable += 1;
        return;
      }
      if (accept(entry)) entries.push({ line: i + 1, entry });
      else unreadable += 1;
    });
  return { entries, unreadable };
}

/**
 * Whether the next byte written to the end of the file starts a line: the file is missing, empty, or ends in a line
 * break.
 * @param {string} path
 */
export function atLineStart(path) {
  let fd;
  try {
    fd = openSync(path, "r");
  } catch (error) {
    if (/** @type {any} */ (error)?.code === "ENOENT") return true;
    throw error;
  }
  try {
    const size = fstatSync(fd).size;
    if (size === 0) return true;
    const last = Buffer.alloc(1);
    readSync(fd, last, 0, 1, size - 1);
    return last[0] === 0x0a;
  } finally {
    closeSync(fd);
  }
}

/**
 * Appends one entry as a line of its own, private to the user (`appendPrivate`). After a broken last line, the entry
 * starts on the next line.
 * @param {string} path
 * @param {unknown} entry
 */
export function appendLine(path, entry) {
  appendPrivate(path, `${atLineStart(path) ? "" : "\n"}${JSON.stringify(entry)}\n`);
}
