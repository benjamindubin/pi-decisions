// /decisions retry repeats what failed: a failed interpretation is retried as an interpretation, not as a new write
// that the backend would refuse for holding different bytes under the same id.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Desk } from "../../lib/desk.mjs";
import { checkForm } from "../../lib/question.mjs";
import { addInterpretation } from "../../lib/record.mjs";
import { tempDir } from "../helpers/fixtures.mjs";

test("a failed interpretation is retried as an interpretation and saved", async () => {
  const dir = tempDir();
  const folder = join(dir, "records");
  const broken = join(dir, "broken.sh");
  writeFileSync(broken, "#!/bin/sh\necho offline >&2\nexit 1\n", { mode: 0o755 });
  /** @type {any} */
  let backend = { kind: "folder", path: folder };
  const d = new Desk({
    version: "1.0.0",
    append: () => {},
    backend: () => backend,
    cwd: () => dir,
    source: () => ({ harness: "pi" }),
    retryDelaysMs: [],
    show: () => new Promise(() => {}),
  });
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
  await item.filed;
  const id = item.decisions[0].id;
  backend = { kind: "script", command: [broken] };
  const markdown = addInterpretation(/** @type {any} */ (d.byDecision.get(id)).record.markdown, {
    text: "A reading.",
    by: "a model",
    at: "2026-11-09T10:00:00Z",
  });
  const failed = await d.interpret(id, markdown);
  assert.equal(failed.ok, false);
  assert.match(failed.error, /exited 1: offline/);
  backend = { kind: "folder", path: folder };
  const [result] = await d.retryFailed();
  assert.equal(result.filing.ok, true, `the retry saved it: ${result.filing.error ?? ""}`);
  const text = readFileSync(join(folder, readdirSync(folder).filter((n) => n.endsWith(".md"))[0]), "utf8");
  assert.match(text, /A reading\./);
});
