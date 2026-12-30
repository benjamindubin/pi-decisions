// Each queued save writes the revision that asked for it: an interpretation added while an earlier save waits never
// changes what that earlier save sends.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Desk, FILED_ENTRY } from "../../lib/desk.mjs";
import { addInterpretation } from "../../lib/record.mjs";
import { form, tempDir } from "../helpers/fixtures.mjs";

/**
 * A desk whose backend script keeps what each save sent. `failures` saves fail first.
 * @param {import("node:test").TestContext} t
 * @param {{ failures?: number, onRetry?: () => void }} [how]
 */
function desk(t, { failures = 0, onRetry } = {}) {
  const dir = tempDir("pi-decisions-revisions-", t);
  const script = join(dir, "backend.mjs");
  const calls = join(dir, "calls");
  writeFileSync(calls, "");
  writeFileSync(
    script,
    `import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
let input = ""; for await (const c of process.stdin) input += c;
const p = JSON.parse(input);
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ op: p.op, markdown: p.markdown }) + "\\n");
if (readFileSync(${JSON.stringify(calls)}, "utf8").trim().split("\\n").length <= ${failures}) process.exit(1);
console.log(JSON.stringify({ schema: "pi-decisions.receipt.v1", id: p.id, location: "/kept/" + p.id, bytes: Buffer.byteLength(p.markdown), sha256: createHash("sha256").update(p.markdown).digest("hex") }));
`,
  );
  const d = new Desk({
    version: "1.0.0",
    append: (type, data) => {
      if (type === FILED_ENTRY && /** @type {any} */ (data).retrying) onRetry?.();
    },
    backend: () => ({ kind: "script", command: [process.execPath, script] }),
    cwd: () => dir,
    source: () => ({ harness: "pi" }),
    retryDelaysMs: [1],
    show: () => new Promise(() => {}),
  });
  const sent = () =>
    readFileSync(calls, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  return { d, sent };
}

/** @param {Desk} d */
function answer(d) {
  const f = form();
  const item = d.submit(f, {
    kind: "submitted",
    answers: [{ questionId: f.questions[0].id, kind: "option", answer: "Disk", note: "" }],
  });
  const { id, record } = item.decisions[0];
  return { item, id, original: record.markdown };
}

const read = (/** @type {string} */ markdown, /** @type {string} */ text) =>
  addInterpretation(markdown, { text, by: "a model", at: "2026-11-09T10:00:00Z" });

test("an interpretation added before the first save starts leaves that save as the answer alone", async (t) => {
  const { d, sent } = desk(t);
  const { item, id, original } = answer(d);
  const revised = read(original, "A reading.");
  await d.interpret(id, revised);
  await item.filed;
  assert.deepEqual(sent(), [
    { op: "write", markdown: original },
    { op: "interpret", markdown: revised },
  ]);
});

test("a retry sends the bytes of the save it retries, not an interpretation added while it waited", async (t) => {
  let id = "";
  let revised = "";
  /** @type {Promise<unknown> | undefined} */
  let interpreting;
  const { d, sent } = desk(t, {
    failures: 1,
    onRetry: () => {
      interpreting = d.interpret(id, revised);
    },
  });
  const given = answer(d);
  id = given.id;
  revised = read(given.original, "A reading.");
  await given.item.filed;
  await interpreting;
  assert.deepEqual(sent(), [
    { op: "write", markdown: given.original },
    { op: "write", markdown: given.original },
    { op: "interpret", markdown: revised },
  ]);
});

test("two interpretations waiting on one save are each saved as they were made", async (t) => {
  const { d, sent } = desk(t);
  const { item, id, original } = answer(d);
  const first = read(original, "A reading.");
  const second = read(first, "Another reading.");
  await Promise.all([d.interpret(id, first), d.interpret(id, second)]);
  await item.filed;
  assert.deepEqual(
    sent().map((call) => call.markdown),
    [original, first, second],
  );
});

test("after a first save that never succeeded, the next interpretation is added to the one just written", async (t) => {
  const { d, sent } = desk(t, { failures: 2 });
  const { item, id, original } = answer(d);
  const first = read(original, "A reading.");
  const second = read(first, "Another reading.");
  await Promise.all([d.interpret(id, first), d.interpret(id, second)]);
  await item.filed;
  assert.deepEqual(sent().slice(2), [
    { op: "write", markdown: first },
    { op: "interpret", markdown: second },
  ]);
});
