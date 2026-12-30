// Files that can hold the person's words outside their records folder are private to the user: folders 0700, files
// 0600. The modes are set explicitly, so no umask decides them, and a folder or file an earlier version left wider is
// tightened the next time the package writes there, before anything is written to it. A symbolic link is followed.
import {
  chmodSync,
  closeSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname } from "node:path";

/** The name of the package's own state folder, the highest folder `privateFolder` tightens. */
const OWN = "pi-decisions";

/**
 * Makes a folder, with any folder above it that is missing, and makes it and each folder above it up to the package's
 * own state folder (the nearest one named "pi-decisions") private. Above that, nothing is touched.
 * @param {string} folder
 */
export function privateFolder(folder) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  /** @type {string[]} */
  const chain = [];
  for (let dir = folder; ; dir = dirname(dir)) {
    chain.push(dir);
    if (basename(dir) === OWN) break;
    if (dirname(dir) === dir) {
      chain.splice(1);
      break;
    }
  }
  for (const dir of chain) tighten(dir, 0o700);
}

/**
 * Sets a mode when the current one gives anyone but the user more.
 * @param {string} path
 * @param {number} mode
 */
export function tighten(path, mode) {
  if ((statSync(path).mode & 0o777) !== mode) chmodSync(path, mode);
}

/**
 * Opens a file, makes it private to the user, and only then writes to it.
 * @param {string} path
 * @param {"w" | "a"} flag
 * @param {(fd: number) => void} write
 */
function whilePrivate(path, flag, write) {
  const fd = openSync(path, flag, 0o600);
  try {
    if ((fstatSync(fd).mode & 0o777) !== 0o600) fchmodSync(fd, 0o600);
    write(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Writes a file private to the user and flushes it to disk.
 * @param {string} path
 * @param {string} text
 */
export function writePrivate(path, text) {
  whilePrivate(path, "w", (fd) => {
    writeFileSync(fd, text);
    fsyncSync(fd);
  });
}

/**
 * Appends to a file, keeping it private to the user.
 * @param {string} path
 * @param {string} text
 */
export function appendPrivate(path, text) {
  whilePrivate(path, "a", (fd) => writeFileSync(fd, text));
}
