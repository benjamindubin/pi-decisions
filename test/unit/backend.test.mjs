// Saving a record ends in a checked receipt: the default folder writes atomically and reads back, and a script must
// return a receipt for exactly the bytes it was sent.
import assert from "node:assert/strict";
import { chmodSync, existsSync, fstatSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { checkReceipt, file, folderFor, payload, runScript, writeFolder } from "../../lib/backend.mjs";
import { addInterpretation, renderRecord } from "../../lib/record.mjs";
import { question, SCRIPT_OK, tempDir } from "../helpers/fixtures.mjs";

const record = (answer = "Memory") => {
  const markdown = renderRecord({
    id: "dec-abcdefabcdef",
    question: question(),
    kind: "option",
    answer,
    note: "",
    answeredAt: "2026-11-09T15:04:05.123Z",
    source: { harness: "pi" },
    capturedBy: "pi-decisions 1.0.0",
  });
  return { id: "dec-abcdefabcdef", fileName: "2026-11-09-cache-dec-abcdefabcdef.md", markdown, front: {} };
};

test("by default the record goes to ./decisions in the working folder, with a read-back receipt", async () => {
  const cwd = tempDir();
  const sent = payload("write", record());
  const receipt = await file(sent, { kind: "cwd" }, cwd);
  assert.equal(receipt.location, join(cwd, "decisions", "2026-11-09-cache-dec-abcdefabcdef.md"));
  assert.equal(readFileSync(receipt.location, "utf8"), sent.markdown);
  assert.equal(receipt.bytes, sent.bytes);
  assert.equal(receipt.sha256, sent.sha256);
  assert.deepEqual(
    readdirSync(join(cwd, "decisions")).filter((n) => n.endsWith(".md")),
    ["2026-11-09-cache-dec-abcdefabcdef.md"],
    "no temporary file is left",
  );
});

/**
 * What `run` flushes to disk, in order: Node's fsyncSync is replaced, for the call only, by one that calls `look` with
 * the descriptor it is given, keeps what `look` returns, and then flushes.
 * @template T
 * @param {() => unknown} run
 * @param {(fd: number) => T} look
 */
function flushesDuring(run, look) {
  const fs = createRequire(import.meta.url)("node:fs");
  const real = fs.fsyncSync;
  /** @type {T[]} */
  const flushes = [];
  fs.fsyncSync = (/** @type {number} */ fd) => {
    flushes.push(look(fd));
    real(fd);
  };
  syncBuiltinESMExports();
  try {
    run();
  } finally {
    fs.fsyncSync = real;
    syncBuiltinESMExports();
  }
  return flushes;
}

test("a save flushes the record and then its folder to disk", (t) => {
  const dir = tempDir("pi-decisions-flush-", t);
  const target = join(dir, record().fileName);
  // Each flush is known by the file or folder its descriptor holds, and by whether the record had its name yet.
  const flushes = flushesDuring(
    () => writeFolder(dir, payload("write", record())),
    (fd) => {
      const flushed = fstatSync(fd);
      return { dev: flushed.dev, ino: flushed.ino, folder: flushed.isDirectory(), named: existsSync(target) };
    },
  );
  assert.equal(flushes.length, 2);
  // The record's file keeps its inode when it is renamed into place, so the first flush held the temporary file.
  const saved = statSync(target);
  const folder = statSync(dir);
  assert.deepEqual(flushes, [
    { dev: saved.dev, ino: saved.ino, folder: false, named: false },
    { dev: folder.dev, ino: folder.ino, folder: true, named: true },
  ]);
});

test("a named folder, relative or absolute, is used instead of the working folder", () => {
  assert.equal(folderFor({ kind: "folder", path: "/x/y" }, "/w"), "/x/y");
  assert.equal(folderFor({ kind: "folder", path: "rec" }, "/w"), "/w/rec");
  assert.equal(folderFor({ kind: "cwd" }, "/w"), "/w/decisions");
});

test("saving the same id with the same bytes again changes nothing; different bytes under the same id are refused", () => {
  const dir = tempDir();
  const first = writeFolder(dir, payload("write", record()));
  const again = writeFolder(dir, payload("write", record()));
  assert.deepEqual(again, first);
  assert.throws(() => writeFolder(dir, payload("write", record("Disk"))), /different record with this id/);
});

test("an interpretation may replace the record only when the answer section is unchanged", () => {
  const dir = tempDir();
  const r = record();
  writeFolder(dir, payload("write", r));
  const added = addInterpretation(r.markdown, { text: "speed", by: "m", at: "t" });
  const receipt = writeFolder(dir, payload("interpret", { ...r, markdown: added }));
  assert.equal(readFileSync(receipt.location, "utf8"), added);
  const forged = addInterpretation(record("Disk").markdown, { text: "x", by: "m", at: "t" });
  assert.throws(
    () => writeFolder(dir, payload("interpret", { ...r, markdown: forged })),
    /may not change the owner's answer/,
  );
});

test("a script backend saves the record and its read-back receipt is accepted", async () => {
  const dir = tempDir();
  const script = join(dir, "save.cjs");
  writeFileSync(script, SCRIPT_OK);
  chmodSync(script, 0o755);
  process.env.TARGET = join(dir, "out");
  const sent = payload("write", record());
  const receipt = await file(sent, { kind: "script", command: [process.execPath, script] }, dir);
  assert.equal(readFileSync(receipt.location, "utf8"), sent.markdown);
});

test("an empty save, a size or SHA-256 that differs, a wrong id or a missing field is not a success", () => {
  const sent = payload("write", record());
  const good = {
    schema: "pi-decisions.receipt.v1",
    id: sent.id,
    location: "/x",
    bytes: sent.bytes,
    sha256: sent.sha256,
  };
  assert.deepEqual(checkReceipt(good, sent), good);
  const noticed = { ...good, notice: "It has no project yet." };
  assert.deepEqual(checkReceipt({ ...noticed, notice: " It has no project yet.\n" }, sent), noticed);
  for (const notice of ["", "  ", 7, null]) assert.deepEqual(checkReceipt({ ...good, notice }, sent), good);
  assert.throws(() => checkReceipt({ ...good, bytes: 0 }, sent), /empty record/);
  assert.throws(() => checkReceipt({ ...good, bytes: sent.bytes - 1 }, sent), /bytes, but/);
  assert.throws(() => checkReceipt({ ...good, sha256: "0".repeat(64) }, sent), /SHA-256 differs/);
  assert.throws(() => checkReceipt({ ...good, id: "dec-fedcbafedcba" }, sent), /receipt is for/);
  assert.throws(() => checkReceipt({ ...good, location: "" }, sent), /no location/);
  assert.throws(() => checkReceipt({ ...good, schema: "other" }, sent), /schema/);
  assert.throws(() => checkReceipt(null, sent), /returned no receipt/);
});

test("a script that fails, prints no receipt, cannot start or runs too long is not a success", async () => {
  const dir = tempDir();
  const sent = payload("write", record());
  const make = (/** @type {string} */ name, /** @type {any} */ body) => {
    const path = join(dir, name);
    writeFileSync(path, body);
    return [process.execPath, path];
  };
  await assert.rejects(file(sent, { kind: "script", command: make("fail.cjs", "process.exit(3)") }, dir), /exited 3/);
  await assert.rejects(
    file(
      sent,
      {
        kind: "script",
        command: make("quiet.cjs", "process.stdin.resume(); process.stdin.on('end',()=>console.log('done'))"),
      },
      dir,
    ),
    /no JSON receipt/,
  );
  await assert.rejects(file(sent, { kind: "script", command: [join(dir, "missing")] }, dir), /could not start/);
  await assert.rejects(
    file(sent, { kind: "script", command: make("slow.cjs", "setTimeout(()=>{}, 10000)"), timeoutMs: 200 }, dir),
    /did not finish within 200 ms/,
  );
});

// A script that answers with its receipt after a moment, and one that answers only once `release` is there.
const MOMENT = `let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => setTimeout(() => {
  const sent = JSON.parse(input);
  const { id, bytes, sha256 } = sent;
  console.log(JSON.stringify({ schema: "pi-decisions.receipt.v1", id, location: "/kept", bytes, sha256 }));
}, 200));`;
const HANGS = `const fs = require("node:fs");
setInterval(() => fs.existsSync(__filename) || process.exit(1), 50);`;
const LONGEST_TIMER = 2 ** 31 - 1;

test("a script's time limit above Node's longest timer is honored", async (t) => {
  const dir = tempDir(undefined, t);
  const script = join(dir, "moment.cjs");
  writeFileSync(script, MOMENT);
  const sent = payload("write", record());
  const backend = { kind: /** @type {const} */ ("script"), command: [process.execPath, script] };
  const saved = await file(sent, { ...backend, timeoutMs: LONGEST_TIMER + 1 }, dir).then(
    (receipt) => receipt.location,
    (error) => error.message,
  );
  assert.equal(saved, "/kept");
});

test("a script that outlasts such a limit is stopped when the whole limit has passed, not before", async (t) => {
  const dir = tempDir(undefined, t);
  const script = join(dir, "hangs.cjs");
  writeFileSync(script, HANGS);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let failed = "";
  const running = runScript([process.execPath, script], {}, LONGEST_TIMER + 1_000, dir).catch((error) => {
    failed = error.message;
  });
  t.mock.timers.tick(LONGEST_TIMER);
  t.mock.timers.tick(999);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(failed, "");
  t.mock.timers.tick(1);
  await running;
  assert.equal(failed, `the backend script did not finish within ${LONGEST_TIMER + 1_000} ms`);
});
