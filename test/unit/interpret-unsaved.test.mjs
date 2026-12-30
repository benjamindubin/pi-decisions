// An interpretation of a record that was never saved is filed as the record itself, by the retry command and by the
// next instance, since there is no saved record to add it to.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Desk } from "../../lib/desk.mjs";
import { checkForm } from "../../lib/question.mjs";
import { addInterpretation } from "../../lib/record.mjs";
import { tempDir } from "../helpers/fixtures.mjs";

function setup() {
  const dir = tempDir();
  const folder = join(dir, "records");
  const broken = join(dir, "broken.sh");
  writeFileSync(broken, "#!/bin/sh\necho offline >&2\nexit 1\n", { mode: 0o755 });
  /** @type {{ current: any }} */
  const backend = { current: { kind: "script", command: [broken] } };
  /** @type {any[]} */
  const entries = [];
  const make = () =>
    new Desk({
      version: "1.0.0",
      append: (customType, data) => entries.push({ type: "custom", customType, data: structuredClone(data) }),
      backend: () => backend.current,
      cwd: () => dir,
      source: () => ({ harness: "pi" }),
      retryDelaysMs: [],
      show: () => new Promise(() => {}),
    });
  return { dir, folder, backend, entries, make };
}

/**
 * @param {any} d
 */
async function unsavedWithReading(d) {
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
  const [first] = await item.filed;
  assert.equal(first.ok, false, "the record was not saved");
  assert.match(first.error, /exited 1: offline/);
  const id = item.decisions[0].id;
  const md = addInterpretation(/** @type {any} */ (d.byDecision.get(id)).record.markdown, {
    text: "A reading.",
    by: "a model",
    at: "2026-11-09T10:00:00Z",
  });
  const reading = await d.interpret(id, md);
  assert.equal(reading.ok, false);
  assert.match(reading.error, /exited 1: offline/);
  return id;
}

const saved = (/** @type {string} */ folder) =>
  readFileSync(join(folder, readdirSync(folder).filter((n) => n.endsWith(".md"))[0]), "utf8");

test("/decisions retry files an unsaved record with its interpretation as a new record", async () => {
  const s = setup();
  const d = s.make();
  await unsavedWithReading(d);
  s.backend.current = { kind: "folder", path: s.folder };
  const results = await d.retryFailed();
  assert.ok(
    results.every((r) => r.filing.ok),
    JSON.stringify(results.map((r) => r.filing.error)),
  );
  assert.match(saved(s.folder), /A reading\./);
  assert.match(saved(s.folder), /> B\n/);
});

test("the next instance files an unsaved record with its interpretation as a new record", async () => {
  const s = setup();
  await unsavedWithReading(s.make());
  s.backend.current = { kind: "folder", path: s.folder };
  const next = s.make();
  next.recover(s.entries);
  await new Promise((r) => setTimeout(r, 200));
  assert.match(saved(s.folder), /A reading\./);
});
