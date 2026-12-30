// Writes a file whole or not at all, and through a symbolic link when the path is one, so the person's link stays. Setup
// writes Claude Code's files with it, and `saveConfig` writes the settings.
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { msg } from "./messages.mjs";

/** @param {string} path */
export const isLink = (path) => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};

/**
 * Where a write to `path` lands: the file a symbolic link leads to, whether or not that file is there yet.
 * @param {string} path
 */
export function landing(path) {
  const seen = new Set();
  let at = path;
  while (isLink(at)) {
    if (seen.has(at)) throw new Error(msg("files", "linkLoop", { path }));
    seen.add(at);
    at = resolve(realpathSync(dirname(at)), readlinkSync(at));
  }
  return at;
}

/**
 * Writes a file atomically, through a symbolic link when the path is one. A file already there keeps its permissions; a
 * new one gets `mode`. The mode is set on the open file, so the umask cannot widen or narrow it. A write that fails
 * leaves the file as it was and no temporary file beside it.
 * @param {string} path
 * @param {string | Buffer} data
 * @param {number} mode  for a new file
 */
export function writeFileAtomic(path, data, mode) {
  const target = landing(path);
  mkdirSync(dirname(target), { recursive: true });
  const kept = existsSync(target) ? statSync(target).mode & 0o777 : mode;
  const temporary = `${target}.pi-decisions.${randomBytes(6).toString("hex")}.tmp`;
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try {
      fchmodSync(fd, kept);
      const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
      let offset = 0;
      while (offset < bytes.length) {
        const written = writeSync(fd, bytes, offset, bytes.length - offset);
        if (!written)
          throw new Error(msg("files", "writeStopped", { written: offset, total: bytes.length, path: target }));
        offset += written;
      }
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
}
