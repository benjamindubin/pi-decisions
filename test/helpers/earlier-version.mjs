// What version 1.0.0 left behind, for the tests of what still works after an update. The files in test/fixtures/1.0.0
// were written by that version, run with a stand-in decision model, and hold only made-up words:
//   pi-session.json    a Pi session's entries: messages judged yes, no and unreachable, one still pending, a judged
//                      record moved aside, one whose save failed, and a /decide
//   claude-code.json   the records folder and the hook's state folder of a Claude Code session with the same
//   setup.json         the files in a home after `script/setup --claude-code`
// "@CWD@", "@DIR@", "@ROOT@" and "@REPO@" stand for the folders the files were written in.
// "@DECISIONS@" is the decisions folder in "@CWD@".
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** @param {string} name @param {Record<string, string>} places  the folder each mark stands for now */
function read(name, places) {
  let text = readFileSync(new URL(`../fixtures/1.0.0/${name}`, import.meta.url), "utf8");
  text = text.replaceAll("@DECISIONS@", "@CWD@/decisions");
  for (const [mark, folder] of Object.entries(places)) text = text.replaceAll(mark, folder);
  return JSON.parse(text);
}

/** @param {string} folder @param {Record<string, string>} files  each file's text, by its path in the folder */
function writeAll(folder, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
}

/**
 * The entries of the Pi session, with each record it saved written where its receipt says.
 * @param {string} cwd
 * @returns {any[]}
 */
export function earlierPiSession(cwd) {
  /** @type {any[]} */
  const entries = read("pi-session.json", { "@CWD@": cwd });
  const of = (/** @type {string} */ type) => entries.filter((e) => e.customType === type).map((e) => e.data);
  const records = new Map(
    of("pi-decisions-answer").flatMap((d) => d.decisions.map((/** @type {any} */ r) => [r.id, r])),
  );
  const moved = new Map(of("pi-decisions-removed").map((d) => [d.id, d.location]));
  for (const receipt of of("pi-decisions-filed").filter((d) => d.ok)) {
    const path = moved.get(receipt.id) ?? receipt.location;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, records.get(receipt.id).record.markdown);
  }
  return entries;
}

/** Writes the records and the state of the Claude Code session "s-1" into a folder. @param {string} dir */
export const earlierClaudeState = (dir) => writeAll(dir, read("claude-code.json", { "@DIR@": dir }));

/**
 * Writes what setup left in a home, `root`/home, and returns the files as they were written.
 * @param {string} root
 * @param {string} repo  the checkout that is installed now
 * @returns {Record<string, string>}
 */
export function earlierSetup(root, repo) {
  const files = read("setup.json", { "@ROOT@": root, "@REPO@": repo });
  writeAll(join(root, "home"), files);
  return files;
}
