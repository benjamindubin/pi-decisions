// A write that stops short never replaces a record: the temporary file must hold every byte before the rename, so an
// interpretation interrupted mid-write leaves the complete earlier record in place. The settings are written by the same rule.

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { payload, writeFolder } from "../../lib/backend.mjs";
import { saveConfig } from "../../lib/config.mjs";
import { addInterpretation, renderRecord } from "../../lib/record.mjs";
import { tempDir } from "../helpers/fixtures.mjs";

const require = createRequire(import.meta.url);

// A real record, as the writer makes it, so the interpretation passes every check and reaches the write itself.
const MD = renderRecord({
  id: "dec-abcdefabcdef",
  question: null,
  title: "Q",
  kind: "typed",
  answer: "Disk",
  note: "",
  answeredAt: "2026-11-09T15:04:05.123Z",
  source: { harness: "pi" },
  capturedBy: "pi-decisions 1.0.0",
});
const record = (/** @type {string} */ markdown) => ({
  id: "dec-abcdefabcdef",
  fileName: "2026-11-09-q-dec-abcdefabcdef.md",
  markdown,
  front: {},
});

test("a writer that stops short leaves the earlier record whole and reports the failure", () => {
  const folder = tempDir();
  writeFolder(folder, payload("write", record(MD)));
  const longer = addInterpretation(MD, {
    text: "An agent's reading. ".repeat(50),
    by: "a model",
    at: "2026-11-09T10:00:00Z",
  });
  // Writes a quarter of what it is given, then nothing: a disk that fills up mid-write.
  let calls = 0;
  const short = (/** @type {number} */ fd, /** @type {any} */ data) => {
    calls += 1;
    if (calls > 1) return 0;
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
    return /** @type {any} */ (require("node:fs")).writeSync(fd, buffer.subarray(0, Math.floor(buffer.length / 4)));
  };
  assert.throws(
    () => writeFolder(folder, payload("interpret", record(longer)), { write: short }),
    /the write stopped after \d+ of \d+ bytes/,
  );
  assert.equal(calls, 2, "the short writer was used: one short write, then one that wrote nothing");
  const files = readdirSync(folder).filter((f) => f.endsWith(".md"));
  assert.equal(files.length, 1);
  assert.equal(readFileSync(join(folder, files[0]), "utf8"), MD, "the complete earlier record is untouched");
  assert.deepEqual(
    readdirSync(folder).filter((f) => f.endsWith(".tmp")),
    [],
    "no temporary file is left behind",
  );
});

test("a writer that writes a few bytes at a time still saves every byte", () => {
  const folder = tempDir();
  const fs = /** @type {any} */ (require("node:fs"));
  const trickle = (/** @type {number} */ fd, /** @type {any} */ data, /** @type {number} */ offset = 0) => {
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
    return fs.writeSync(fd, buffer, offset, Math.min(7, buffer.length - offset));
  };
  const receipt = writeFolder(folder, payload("write", record(MD)), { write: trickle });
  const files = readdirSync(folder).filter((f) => f.endsWith(".md"));
  assert.equal(readFileSync(join(folder, files[0]), "utf8"), MD);
  assert.equal(receipt.bytes, Buffer.byteLength(MD));
});

/** The writer `writeFolder` uses by default, after `first`. @param {() => void} first */
const writeAfter =
  (first) =>
  (
    /** @type {number} */ fd,
    /** @type {Buffer} */ buffer,
    /** @type {number} */ offset,
    /** @type {number} */ length,
  ) => {
    first();
    return writeSync(fd, buffer, offset, length);
  };

test("a record that cannot be renamed into place leaves no temporary file and reports why", (t) => {
  const folder = tempDir(undefined, t);
  const sent = payload("write", record(MD));
  // A folder takes the record's name while it is written, so the rename fails.
  const write = writeAfter(() => mkdirSync(join(folder, sent.fileName)));
  assert.throws(() => writeFolder(folder, sent, { write }), /rename/);
  assert.deepEqual(readdirSync(folder), [sent.fileName]);
});

test("the first error is reported when the temporary file cannot be removed either", (t) => {
  const folder = tempDir(undefined, t);
  const write = () => {
    chmodSync(folder, 0o500);
    throw new Error("ENOSPC: no space left on device");
  };
  try {
    assert.throws(() => writeFolder(folder, payload("write", record(MD)), { write }), /ENOSPC/);
  } finally {
    chmodSync(folder, 0o700);
  }
});

test("two writes of the same record in the same millisecond both succeed", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const folder = tempDir(undefined, t);
  const sent = payload("write", record(MD));
  /** @type {any} */
  let first;
  /** @type {any} */
  let second;
  // The second write starts while the first is still writing its temporary file.
  const write = writeAfter(() => {
    second = writeFolder(folder, sent);
  });
  assert.doesNotThrow(() => {
    first = writeFolder(folder, sent, { write });
  });
  assert.deepEqual(first, second);
  assert.deepEqual(readdirSync(folder), [sent.fileName]);
  assert.equal(readFileSync(first.location, "utf8"), MD);
});

test("settings that cannot be renamed into place leave no temporary file", (t) => {
  const dir = tempDir(undefined, t);
  const path = join(dir, "config.json");
  mkdirSync(path); // a folder stands where the file goes, so the rename fails
  assert.throws(() => saveConfig({ backend: { kind: "cwd" } }, { PI_DECISIONS_CONFIG: path }), /rename/);
  assert.deepEqual(readdirSync(dir), ["config.json"]);
});

/** Runs `run` with every flush to disk failing as on a full disk, after `first`. @param {() => void} first @param {() => void} run */
function onFullDisk(first, run) {
  const fs = require("node:fs");
  const real = fs.fsyncSync;
  fs.fsyncSync = () => {
    first();
    throw new Error("ENOSPC: no space left on device");
  };
  syncBuiltinESMExports();
  try {
    run();
  } finally {
    fs.fsyncSync = real;
    syncBuiltinESMExports();
  }
}

test("settings that cannot be written keep the old file, leave no temporary file, and report the first error", (t) => {
  const dir = tempDir(undefined, t);
  const env = { PI_DECISIONS_CONFIG: join(dir, "config.json") };
  saveConfig({ backend: { kind: "cwd" } }, env);
  const before = readFileSync(env.PI_DECISIONS_CONFIG, "utf8");
  const save = () => saveConfig({ backend: { kind: "folder", path: "/x" } }, env);
  onFullDisk(
    () => {},
    () => assert.throws(save, /ENOSPC/),
  );
  assert.deepEqual(readdirSync(dir), ["config.json"]);
  assert.equal(readFileSync(env.PI_DECISIONS_CONFIG, "utf8"), before);
  // The folder is shut before the write fails, so the temporary file cannot be removed either.
  try {
    onFullDisk(
      () => chmodSync(dir, 0o500),
      () => assert.throws(save, /ENOSPC/),
    );
  } finally {
    chmodSync(dir, 0o700);
  }
});
