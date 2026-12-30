// A retry checks that this instance is still current after its delay: an instance shut down while it waited makes
// no further save attempt, and the next instance files the answer from the session instead.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Desk } from "../../lib/desk.mjs";
import { checkForm } from "../../lib/question.mjs";
import { tempDir } from "../helpers/fixtures.mjs";

test("no save attempt starts after the instance shut down during the retry delay", async () => {
  const dir = tempDir();
  const log = join(dir, "attempts");
  const script = join(dir, "backend.sh");
  writeFileSync(script, `#!/bin/sh\nprintf x >> "${log}"\ncat > /dev/null\nexit 1\n`, { mode: 0o755 });
  let alive = true;
  let waiting = false;
  const d = new Desk({
    version: "1.0.0",
    // The entry for a failed attempt that will be retried: the delay starts now.
    append: (_type, data) => {
      if (/** @type {any} */ (data)?.retrying) waiting = true;
    },
    backend: () => ({ kind: "script", command: [script] }),
    cwd: () => dir,
    source: () => ({ harness: "pi" }),
    retryDelaysMs: [400, 400],
    alive: () => alive,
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
  const end = Date.now() + 5000;
  while (!waiting && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
  assert.ok(waiting, "the first attempt failed and a retry is waiting");
  alive = false;
  const [filing] = await item.filed;
  assert.equal(readFileSync(log, "utf8").length, 1, "only the attempt made before the shutdown");
  assert.equal(filing.ok, false);
  assert.match(filing.error, /the backend script exited 1/);
});
