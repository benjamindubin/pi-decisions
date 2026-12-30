// The answer is returned before any disk work starts: the folder backend's write, flush and read-back happen after
// submit has returned, so a slow disk never delays the answer. That disk work is still synchronous once it runs.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Desk } from "../../lib/desk.mjs";
import { checkForm } from "../../lib/question.mjs";
import { tempDir } from "../helpers/fixtures.mjs";

test("submit returns before the folder backend touches the disk; the record is saved afterwards", async () => {
  const dir = tempDir();
  const folder = join(dir, "records");
  const d = new Desk({
    version: "1.0.0",
    append: () => {},
    backend: () => ({ kind: "folder", path: folder }),
    cwd: () => dir,
    source: () => ({ harness: "pi" }),
    show: () => new Promise(() => {}),
  });
  const checked = checkForm({
    question: "Which?",
    options: [{ label: "A" }, { label: "B" }],
    recommended: "A",
    callId: "c-1",
  });
  if (!checked.ok) throw new Error(checked.reason);
  const form = checked.form;
  const item = d.submit(form, {
    kind: "submitted",
    answers: [{ questionId: form.questions[0].id, kind: "option", answer: "B", note: "" }],
  });
  assert.equal(
    existsSync(folder) && readdirSync(folder).length > 0,
    false,
    "nothing is on disk yet when the answer is returned",
  );
  const [filing] = await item.filed;
  assert.equal(filing.ok, true);
  assert.equal(readdirSync(folder).length, 1, "the record is saved after the answer was returned");
});
