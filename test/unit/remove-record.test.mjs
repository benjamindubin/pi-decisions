// /decisions remove N moves a record the decision model filed into a "removed" folder beside it, never deleting it, and
// says where it went. A record already there, or one that is gone, is refused with the reason.
import assert from "node:assert/strict";
import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { moveAside, REMOVED_FOLDER } from "../../lib/remove.mjs";
import { tempDir } from "../helpers/fixtures.mjs";

test("a record moves into the removed folder beside it, byte for byte", (t) => {
  const dir = tempDir("pi-decisions-", t);
  const record = join(dir, "2026-11-09-ship-it-dec-abcdefabcdef.md");
  writeFileSync(record, "the record\n");
  const moved = moveAside(record);
  assert.equal(moved, join(dir, REMOVED_FOLDER, "2026-11-09-ship-it-dec-abcdefabcdef.md"));
  assert.equal(existsSync(record), false);
  assert.equal(readFileSync(moved, "utf8"), "the record\n");
});

test("a record whose name is already taken in the removed folder, or that is gone, is refused", (t) => {
  const dir = tempDir("pi-decisions-", t);
  const record = join(dir, "a-dec-abcdefabcdef.md");
  writeFileSync(record, "new\n");
  mkdirSync(join(dir, REMOVED_FOLDER));
  writeFileSync(join(dir, REMOVED_FOLDER, "a-dec-abcdefabcdef.md"), "old\n");
  assert.throws(() => moveAside(record), /already holds/);
  assert.equal(readFileSync(record, "utf8"), "new\n");
  assert.throws(() => moveAside(join(dir, "gone-dec-ffffffffffff.md")), /no record/);
});

test("a record whose folder cannot lose it stays where it was, nothing is left in the removed folder, and it moves once repaired", (t) => {
  const dir = tempDir("pi-decisions-", t);
  const record = join(dir, "a-dec-abcdefabcdef.md");
  writeFileSync(record, "the record\n");
  const removed = join(dir, REMOVED_FOLDER);
  mkdirSync(removed);
  // The removed folder takes a link, but the record's own folder cannot let the record go.
  chmodSync(dir, 0o555);
  try {
    assert.throws(() => moveAside(record), /could not be removed from .*, so it stays there/);
  } finally {
    chmodSync(dir, 0o755);
  }
  assert.equal(readFileSync(record, "utf8"), "the record\n");
  assert.deepEqual(readdirSync(removed), [], "nothing is left in the removed folder");
  const moved = moveAside(record);
  assert.equal(existsSync(record), false);
  assert.equal(readFileSync(moved, "utf8"), "the record\n");
});

test("a move whose copy cannot be taken back says the record is in both places and which one to delete", (t) => {
  const dir = tempDir("pi-decisions-", t);
  const record = join(dir, "a-dec-abcdefabcdef.md");
  writeFileSync(record, "the record\n");
  const target = join(dir, REMOVED_FOLDER, "a-dec-abcdefabcdef.md");
  const fail = (/** @type {string} */ what) => () => {
    throw new Error(what);
  };
  assert.throws(
    () =>
      moveAside(record, {
        link: linkSync,
        unlink: (/** @type {string} */ path) => fail(path === record ? "busy" : "locked")(),
      }),
    (/** @type {Error} */ error) =>
      error.message.includes(record) && error.message.includes(target) && /both places/.test(error.message),
  );
  assert.equal(readFileSync(record, "utf8"), "the record\n");
  assert.equal(readFileSync(target, "utf8"), "the record\n");
});
