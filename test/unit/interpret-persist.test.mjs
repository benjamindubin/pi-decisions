// An interpretation is kept in the session, not only in memory: after a reload a new interpretation adds to the
// earlier one instead of replacing it, and an interpretation that was not saved is saved by the next instance.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Desk } from "../../lib/desk.mjs";
import { checkForm } from "../../lib/question.mjs";
import { addInterpretation } from "../../lib/record.mjs";
import { tempDir } from "../helpers/fixtures.mjs";

/**
 * A desk on a shared session (entries) and a backend that the test can switch.
 * @param {any[]} entries
 * @param {any} backend
 */
function desk(entries, backend) {
  return new Desk({
    version: "1.0.0",
    append: (customType, data) => entries.push({ type: "custom", customType, data: structuredClone(data) }),
    backend: () => backend.current,
    cwd: () => backend.dir,
    source: () => ({ harness: "pi" }),
    retryDelaysMs: [],
    show: () => new Promise(() => {}),
  });
}

/**
 * @param {any} d
 */
async function answered(d) {
  const checked = checkForm({
    question: "Which?",
    options: [{ label: "A" }, { label: "B" }],
    recommended: "A",
    callId: "c-1",
  });
  if (!checked.ok) throw new Error(checked.reason);
  const f = checked.form;
  const item = d.submit(f, {
    kind: "submitted",
    answers: [{ questionId: f.questions[0].id, kind: "option", answer: "B", note: "" }],
  });
  const [filing] = await item.filed;
  assert.equal(filing.ok, true);
  return item.decisions[0].id;
}

const reading = (/** @type {any} */ d, /** @type {string} */ id, /** @type {string} */ text) =>
  addInterpretation(d.byDecision.get(id).record.markdown, { text, by: "a model", at: "2026-11-09T10:00:00Z" });
const saved = (/** @type {string} */ folder) =>
  readFileSync(join(folder, readdirSync(folder).filter((f) => f.endsWith(".md"))[0]), "utf8");

test("after a reload, a second interpretation keeps the first", async () => {
  const dir = tempDir();
  const folder = join(dir, "records");
  const backend = { dir, current: { kind: "folder", path: folder } };
  /** @type {any[]} */
  const entries = [];
  const one = desk(entries, backend);
  const id = await answered(one);
  assert.equal((await one.interpret(id, reading(one, id, "First reading."))).ok, true);
  const two = desk(entries, backend);
  await Promise.all(two.recover(entries).map(() => undefined));
  assert.equal((await two.interpret(id, reading(two, id, "Second reading."))).ok, true);
  const text = saved(folder);
  assert.match(text, /First reading\./, "the earlier interpretation is still in the record");
  assert.match(text, /Second reading\./);
});

test("an interpretation that was not saved is saved by the next instance", async () => {
  const dir = tempDir();
  const folder = join(dir, "records");
  const broken = join(dir, "broken.sh");
  writeFileSync(broken, "#!/bin/sh\necho offline >&2\nexit 1\n", { mode: 0o755 });
  /** @type {{ dir: string, current: any }} */
  const backend = { dir, current: { kind: "folder", path: folder } };
  /** @type {any[]} */
  const entries = [];
  const one = desk(entries, backend);
  const id = await answered(one);
  backend.current = { kind: "script", command: [broken] };
  const unsaved = await one.interpret(id, reading(one, id, "Unsaved reading."));
  assert.equal(unsaved.ok, false);
  assert.match(unsaved.error, /exited 1: offline/);
  backend.current = { kind: "folder", path: folder };
  const two = desk(entries, backend);
  const retried = two.recover(entries);
  assert.equal(retried.length, 1, "the unsaved interpretation is filed again");
  await new Promise((r) => setTimeout(r, 100));
  assert.match(saved(folder), /Unsaved reading\./);
  rmSync(broken, { force: true });
});
