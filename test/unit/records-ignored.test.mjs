// A decision record never reaches a git repository by accident. Inside a git working tree, a records folder with no
// ".gitignore" gets one holding "*", and the default folder gets one when the package creates it anywhere. After each
// save into a working tree, git is asked whether it ignores the record and which records in the folder it already
// tracks. The person is warned, with one sentence and remedy for each, when the person's own ignore file lets the
// record through or when git tracks records there, and nothing of theirs changes. Outside a working tree git is never
// run, and without git installed nothing is asked.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { file, payload, stageableText } from "../../lib/backend.mjs";
import { addInterpretation, fileName, newDecisionId, readFront, renderRecord } from "../../lib/record.mjs";
import { tempDir, until } from "../helpers/fixtures.mjs";
import { instance, records, session } from "../helpers/pi-session.mjs";

/** A record ready to file. */
function record() {
  const decision = {
    id: newDecisionId(),
    question: null,
    title: "keep the cache",
    kind: /** @type {const} */ ("volunteered"),
    answer: "keep the cache",
    note: "",
    answeredAt: "2026-11-09T15:00:00Z",
    source: { harness: "pi" },
    capturedBy: "pi-decisions test",
  };
  const markdown = renderRecord(decision);
  return payload("write", { id: decision.id, fileName: fileName(decision), markdown, front: readFront(markdown) });
}

/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });

/** A throwaway repository with one commit and an ignore file of the person's own. @param {import("node:test").TestContext} t */
function repository(t) {
  const dir = tempDir("pi-decisions-repo-", t);
  git(dir, "init", "-q");
  writeFileSync(join(dir, ".gitignore"), "node_modules\n");
  writeFileSync(join(dir, "README.md"), "hi\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

test("a record filed to the default folder in a repository leaves git with nothing to list or stage", async (t) => {
  const dir = repository(t);
  await file(record(), { kind: "cwd" }, dir);
  assert.equal(readFileSync(join(dir, "decisions", ".gitignore"), "utf8"), "*\n");
  assert.equal(git(dir, "status", "--porcelain"), "");
  git(dir, "add", "-A");
  assert.equal(git(dir, "diff", "--cached", "--name-only"), "", "git add -A stages nothing");
  assert.equal(
    readFileSync(join(dir, ".gitignore"), "utf8"),
    "node_modules\n",
    "the person's ignore file is untouched",
  );
});

test("a folder backend inside a repository gets the ignore file when it has none, and keeps one it has", async (t) => {
  const dir = repository(t);
  const folder = join(dir, "notes", "decisions");
  mkdirSync(folder, { recursive: true });
  await file(record(), { kind: "folder", path: folder }, dir);
  assert.equal(readFileSync(join(folder, ".gitignore"), "utf8"), "*\n");
  assert.equal(git(dir, "status", "--porcelain"), "");
  writeFileSync(join(folder, ".gitignore"), "# mine\n*\n");
  await file(record(), { kind: "folder", path: folder }, dir);
  assert.equal(readFileSync(join(folder, ".gitignore"), "utf8"), "# mine\n*\n");
});

test("a folder backend outside any repository gets no ignore file", async (t) => {
  const folder = join(tempDir("pi-decisions-plain-", t), "records");
  await file(record(), { kind: "folder", path: folder }, folder);
  assert.equal(existsSync(join(folder, ".gitignore")), false);
});

/**
 * Files a record and returns what the warning callback heard.
 * @param {any} backend
 * @param {string} cwd
 */
async function fileHeard(backend, cwd) {
  /** @type {string[]} */
  const heard = [];
  /** @type {any[]} */
  const why = [];
  const receipt = await file(record(), backend, cwd, {
    onStageable: (folder, _location, reasons) => {
      heard.push(folder);
      why.push(reasons);
    },
  });
  return { receipt, heard, why };
}

/**
 * Runs `body` with PATH set to one folder, restored after.
 * @param {string} path
 * @param {() => Promise<void>} body
 */
async function withPath(path, body) {
  const saved = process.env.PATH;
  process.env.PATH = path;
  try {
    await body();
  } finally {
    process.env.PATH = saved;
  }
}

test("an existing default folder without an ignore file, made by an earlier version, gets one at the next save", async (t) => {
  const dir = repository(t);
  mkdirSync(join(dir, "decisions"));
  writeFileSync(join(dir, "decisions", "2026-01-01-old-dec-000000000000.md"), "an earlier record\n");
  const { heard } = await fileHeard({ kind: "cwd" }, dir);
  assert.equal(readFileSync(join(dir, "decisions", ".gitignore"), "utf8"), "*\n");
  assert.deepEqual(heard, []);
  git(dir, "add", "-A");
  assert.equal(git(dir, "diff", "--cached", "--name-only"), "", "neither the old record nor the new one is staged");
});

test("a named folder whose own ignore file lets the record through is warned about, and the file stays as it is", async (t) => {
  const dir = repository(t);
  const folder = join(dir, "notes");
  mkdirSync(folder);
  writeFileSync(join(folder, ".gitignore"), "!keep-me\n");
  const { receipt, heard, why } = await fileHeard({ kind: "folder", path: folder }, dir);
  assert.deepEqual(heard, [folder]);
  assert.deepEqual(why, [{ notIgnored: true, tracked: [] }]);
  const text = stageableText(folder, why[0]);
  assert.match(text, /git does not ignore the decision records in/);
  assert.doesNotMatch(text, /already tracks/);
  assert.equal(readFileSync(join(folder, ".gitignore"), "utf8"), "!keep-me\n", "the person's ignore file is untouched");
  assert.ok(existsSync(receipt.location), "the record is saved all the same");
});

test("a folder outside any repository gets no ignore file and git is never run", async (t) => {
  const folder = join(tempDir("pi-decisions-plain-", t), "records");
  const bin = tempDir("pi-decisions-fake-git-", t);
  const ran = join(bin, "ran");
  writeFileSync(join(bin, "git"), `#!/bin/sh\ntouch '${ran}'\nexit 1\n`);
  chmodSync(join(bin, "git"), 0o755);
  await withPath(bin, async () => {
    const { heard } = await fileHeard({ kind: "folder", path: folder }, folder);
    assert.deepEqual(heard, []);
  });
  assert.equal(existsSync(join(folder, ".gitignore")), false);
  assert.equal(existsSync(ran), false, "git was not run");
});

test("without git installed, a folder in a working tree still gets its ignore file and nothing is asked", async (t) => {
  const dir = repository(t);
  const folder = join(dir, "notes");
  mkdirSync(folder);
  const empty = tempDir("pi-decisions-no-git-", t);
  await withPath(empty, async () => {
    const { receipt, heard } = await fileHeard({ kind: "folder", path: folder }, dir);
    assert.deepEqual(heard, []);
    assert.ok(existsSync(receipt.location));
  });
  assert.equal(readFileSync(join(folder, ".gitignore"), "utf8"), "*\n");
});

test("in Pi, a record git could stage is a warning to the person once per session, across a reload, never to the model", async () => {
  const s = session();
  git(s.cwd, "init", "-q");
  mkdirSync(join(s.cwd, "decisions"));
  writeFileSync(join(s.cwd, "decisions", ".gitignore"), "!keep-me\n");
  const warned = (/** @type {string[]} */ notes) => notes.filter((n) => /git does not ignore/.test(n)).length;
  const f = instance(s);
  await f.run("decide", "keep the cache");
  await until(() => warned(f.notes) === 1, "the warning");
  await f.run("decide", "drop the logs");
  await until(() => records(s).length === 2, "the second record");
  f.stop();
  const g = instance(s, { reason: "reload" });
  await g.run("decide", "ship it");
  await until(() => records(s).length === 3, "the third record");
  assert.equal(warned([...f.notes, ...g.notes]), 1, "once per session");
  assert.ok(
    [...f.messages, ...g.messages].every((m) => !/git/.test(JSON.stringify(m))),
    "the model hears nothing of it",
  );
  assert.equal(readFileSync(join(s.cwd, "decisions", ".gitignore"), "utf8"), "!keep-me\n");
});

test("a named folder reached through a symbolic link into a repository is kept out of git", async (t) => {
  const dir = repository(t);
  const real = join(dir, "private", "records");
  mkdirSync(real, { recursive: true });
  const outside = tempDir("pi-decisions-outside-", t);
  const link = join(outside, "records");
  symlinkSync(real, link);
  const { heard } = await fileHeard({ kind: "folder", path: link }, outside);
  assert.equal(readFileSync(join(real, ".gitignore"), "utf8"), "*\n");
  assert.deepEqual(heard, []);
  assert.equal(git(dir, "status", "--porcelain"), "", "git lists nothing");
  // The person's own ignore file there lets records through: the warning names the folder as given.
  writeFileSync(join(real, ".gitignore"), "!keep-me\n");
  const again = await fileHeard({ kind: "folder", path: link }, outside);
  assert.deepEqual(again.heard, [link]);
});

test("a folder not made yet, below a symbolic link into a repository, is kept out of git", async (t) => {
  const dir = repository(t);
  mkdirSync(join(dir, "private"));
  const outside = tempDir("pi-decisions-outside-", t);
  symlinkSync(join(dir, "private"), join(outside, "linked"));
  const folder = join(outside, "linked", "new", "records");
  const { heard } = await fileHeard({ kind: "folder", path: folder }, outside);
  assert.equal(readFileSync(join(dir, "private", "new", "records", ".gitignore"), "utf8"), "*\n");
  assert.deepEqual(heard, []);
  assert.equal(git(dir, "status", "--porcelain"), "", "git lists nothing");
});

test("records git already tracks, committed before the ignore file existed, are warned about as tracked", async (t) => {
  const dir = repository(t);
  mkdirSync(join(dir, "decisions"));
  const old = "2026-01-01-old-dec-000000000000.md";
  writeFileSync(join(dir, "decisions", old), "an earlier record\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "records by mistake");
  const { heard, why } = await fileHeard({ kind: "cwd" }, dir);
  assert.equal(readFileSync(join(dir, "decisions", ".gitignore"), "utf8"), "*\n");
  assert.deepEqual(heard, [join(dir, "decisions")]);
  assert.deepEqual(why, [{ notIgnored: false, tracked: [old] }]);
  const text = stageableText(join(dir, "decisions"), why[0]);
  assert.match(
    text,
    /git already tracks 1 decision record in .*, so an ignore file cannot keep its changes out of a commit/,
  );
  assert.match(text, /git rm --cached/);
  assert.doesNotMatch(text, /does not ignore/);
});

test("an interpretation saved to a record git tracks, under an ignore file holding *, is warned about as tracked only", async (t) => {
  const dir = repository(t);
  const folder = join(dir, "decisions");
  mkdirSync(folder);
  writeFileSync(join(folder, ".gitignore"), "*\n");
  const sent = record();
  const name = String(sent.fileName);
  await file(sent, { kind: "cwd" }, dir);
  // Committed by force, past the ignore file.
  git(dir, "add", "-f", join("decisions", name));
  git(dir, "commit", "-q", "-m", "a record by mistake");
  const markdown = addInterpretation(sent.markdown, { text: "the cache stays", by: "an agent", at: "2026-11-10" });
  /** @type {any[]} */
  const why = [];
  await file(
    payload("interpret", { id: sent.id, fileName: name, markdown, front: readFront(markdown) }),
    { kind: "cwd" },
    dir,
    { onStageable: (_folder, _location, reasons) => why.push(reasons) },
  );
  assert.deepEqual(why, [{ notIgnored: false, tracked: [name] }]);
  const text = stageableText(folder, why[0]);
  assert.match(text, /git already tracks 1 decision record/);
  assert.doesNotMatch(text, /does not ignore/);
});
