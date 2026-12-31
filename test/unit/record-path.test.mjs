// A record's file name is built only from safe parts, and the folder backend writes only inside its folder. Values
// that reach the name from a transcript, a tool call or a session entry (the answer's timestamp, the title or question,
// and the decision id) can never add a path component.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { FilingError, payload, writeFolder } from "../../lib/backend.mjs";
import { main } from "../../lib/cli.mjs";
import { fileName, readFront, recordDate, renderRecord } from "../../lib/record.mjs";
import { tempDir } from "../helpers/fixtures.mjs";

const SAFE = /^(\d{4}-\d{2}-\d{2}|undated)-[a-z0-9-]+-dec-[0-9a-f]{12}\.md$/;

/** Files a typed transcript message whose timestamp is the given value; returns the work folder and exit code. */
async function fileWithTimestamp(/** @type {any} */ timestamp) {
  const root = tempDir();
  const work = join(root, "a", "b", "work");
  mkdirSync(work, { recursive: true });
  const path = join(root, "session.jsonl");
  const line = {
    type: "user",
    uuid: "u-1",
    sessionId: "s-1",
    timestamp,
    origin: { kind: "human" },
    message: { role: "user", content: "ship today" },
  };
  writeFileSync(path, `${JSON.stringify(line)}\n`);
  const cwd = process.cwd();
  process.chdir(work);
  try {
    const code = await main(
      ["file-transcript", "--transcript", path, "--message", "u-1"],
      { ...process.env, PI_DECISIONS_CONFIG: join(root, "none.json") },
      () => {},
      () => {},
    );
    return { root, work, code };
  } finally {
    process.chdir(cwd);
  }
}

for (const timestamp of ["../escaped", "../../../../tmp/x", "/etc/x", "2026-11-09/../../x", "..", "", 12, null]) {
  test(`a transcript timestamp of ${JSON.stringify(timestamp)} cannot move the record out of the records folder`, async () => {
    const { root, work, code } = await fileWithTimestamp(timestamp);
    assert.equal(code, 0);
    const files = readdirSync(join(work, "decisions")).filter((n) => n.endsWith(".md"));
    assert.equal(files.length, 1);
    assert.match(files[0], SAFE);
    assert.deepEqual(readdirSync(work).sort(), ["decisions"]);
    assert.deepEqual(readdirSync(join(root, "a", "b")), ["work"]);
    assert.deepEqual(readdirSync(join(root, "a")), ["b"]);
  });
}

test("a valid timestamp still names the record by its date", () => {
  inZone("UTC", () => {
    const name = fileName({ id: "dec-abcdefabcdef", answeredAt: "2026-11-09T15:00:00Z", title: "Ship it" });
    assert.equal(name, "2026-11-09-ship-it-dec-abcdefabcdef.md");
  });
});

test("a title or question with path characters becomes a plain slug", () => {
  for (const title of ["../../etc/passwd", "a/b\\c", "..", "/"]) {
    assert.match(fileName({ id: "dec-abcdefabcdef", answeredAt: "2026-11-09T15:00:00Z", title }), SAFE, title);
  }
});

test("a decision id that is not one this package makes is refused", () => {
  for (const id of ["../dec-abcdefabcdef", "dec-abcdefabcdef/..", "dec-ABCDEF", "x", ""]) {
    assert.throws(() => fileName({ id, answeredAt: "2026-11-09T15:00:00Z", title: "t" }), /decision id/, id);
  }
});

test("the folder backend refuses a file name or id that would leave its folder, and writes nothing", () => {
  const root = tempDir();
  const folder = join(root, "records");
  const markdown = "---\n---\n\n# t\n";
  for (const [record, expected] of [
    [{ id: "dec-abcdefabcdef", fileName: "../2026-11-09-t-dec-abcdefabcdef.md" }, /would leave the records folder/],
    [{ id: "dec-abcdefabcdef", fileName: "sub/2026-11-09-t-dec-abcdefabcdef.md" }, /would leave the records folder/],
    [{ id: "../../dec-abcdefabcdef", fileName: "2026-11-09-t-dec-abcdefabcdef.md" }, /not a decision id/],
  ]) {
    assert.throws(
      () => writeFolder(folder, payload("write", { .../** @type {any} */ (record), markdown, front: {} })),
      (/** @type {any} */ error) =>
        error instanceof FilingError && /** @type {RegExp} */ (expected).test(error.message),
    );
  }
  assert.deepEqual(readdirSync(root), []);
  assert.equal(existsSync(join(root, "2026-11-09-t-dec-abcdefabcdef.md")), false);
});

test("only a real calendar date names a record; an impossible one gives undated", () => {
  for (const at of [
    "2026-02-30T00:00:00Z",
    "2026-02-31T00:00:00Z",
    "2026-13-01T00:00:00Z",
    "2026-00-10T00:00:00Z",
    "2026-04-00T00:00:00Z",
    "2026-04-31T00:00:00Z",
    "2025-02-29T00:00:00Z",
    "1900-02-29",
  ]) {
    assert.equal(recordDate(at), null, at);
    assert.match(
      fileName({ id: "dec-abcdefabcdef", answeredAt: at, title: "t" }),
      /^undated-t-dec-abcdefabcdef\.md$/,
      at,
    );
  }
  inZone("UTC", () => {
    for (const at of ["2024-02-29T10:00:00Z", "2000-02-29", "2026-12-31T23:59:59.999Z", "2026-01-01"])
      assert.equal(recordDate(at), at.slice(0, 10), at);
  });
});

/** Runs `check` as on a computer in this time zone. @param {string} zone @param {() => void} check */
function inZone(zone, check) {
  const { TZ } = process.env;
  process.env.TZ = zone;
  try {
    check();
  } finally {
    if (TZ === undefined) delete process.env.TZ;
    else process.env.TZ = TZ;
  }
}

test("a decision is dated by the day it was for the person, and keeps its exact time", () => {
  // 20:25 on December 30 in New York. World time says that December 31 has begun.
  const at = "2026-12-31T01:25:46.592Z";
  const decision = {
    id: "dec-abcdefabcdef",
    kind: "typed",
    answer: "Not yet",
    note: "",
    answeredAt: at,
    title: "Ship it",
    capturedBy: "pi-decisions",
  };
  inZone("America/New_York", () => {
    assert.equal(fileName(decision), "2026-12-30-ship-it-dec-abcdefabcdef.md");
    const front = readFront(renderRecord(/** @type {any} */ (decision)));
    assert.equal(front.date, "2026-12-30");
    assert.equal(front.answered_at, at);
  });
  inZone("Asia/Tokyo", () => assert.equal(recordDate(at), "2026-12-31"));
  inZone("Asia/Tokyo", () => assert.equal(recordDate("2026-12-30T15:25:00Z"), "2026-12-31"));
  inZone("America/New_York", () => assert.equal(recordDate("2026-12-30T20:25:00-05:00"), "2026-12-30"));
});

test("a time without a zone, and a year that a file name cannot hold, keep the date as it is written", () => {
  inZone("America/New_York", () => assert.equal(recordDate("2026-12-31T01:25:00"), "2026-12-31"));
  inZone("America/New_York", () => assert.equal(recordDate("2026-12-31"), "2026-12-31"));
  inZone("Asia/Tokyo", () => assert.equal(recordDate("9999-12-31T23:00:00Z"), "9999-12-31"));
});
